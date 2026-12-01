import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changeThread, historyKey, initializeHistory, legacyKey, readThreads, selectionKey, threadRevision, copyMessages } from '../src/utils/chatHistory.ts';

class MemoryStorage {
  data = new Map();
  limit = Infinity;
  getItem(key) {
    return this.data.get(key) ?? null;
  }
  setItem(key, value) {
    const next = new Map(this.data);
    next.set(key, value);
    if ([...next].reduce((n, [k, v]) => n + k.length + v.length, 0) > this.limit) throw new Error('QuotaExceededError');
    this.data = next;
  }
}
const flow = 'logos';
const makeThread = (id, text) => ({ id, chatId: id, title: id, messages: [{ type: 'userMessage', message: text }], updatedAt: 1 });

test('switches among four chats without copying the long main chat into the legacy slot', () => {
  const storage = new MemoryStorage();
  const main = makeThread('main', 'Old history '.repeat(20000));
  const threads = [main, ...[1, 2, 3].map((n) => makeThread('test' + n, 'test ' + n))];
  storage.setItem(historyKey(flow), JSON.stringify(threads));
  storage.setItem(legacyKey(flow), JSON.stringify({ chatId: 'test3', chatHistory: threads[3].messages }));
  storage.limit = [...storage.data].reduce((n, [k, v]) => n + k.length + v.length, 0) + 100;
  for (const thread of [...threads, ...threads.reverse(), main]) {
    storage.setItem(selectionKey(flow), thread.id);
    const { selected } = initializeHistory(storage, flow, () => 'new');
    assert.equal(selected.id, thread.id);
    assert.equal(selected.chatId, thread.chatId);
    assert.deepEqual(selected.messages, thread.messages);
  }
  assert.deepEqual(
    readThreads(storage, flow).find((t) => t.id === 'main'),
    main,
  );
});

test('quota error preserves old archive, retried write succeeds', () => {
  const storage = new MemoryStorage();
  const main = makeThread('main', 'important');
  changeThread(storage, flow, main.id, undefined, main);
  const original = storage.getItem(historyKey(flow));
  storage.limit = original.length + historyKey(flow).length;
  const next = { ...main, messages: [...main.messages, { type: 'apiMessage', message: 'more'.repeat(100) }], updatedAt: 2 };
  assert.throws(() => changeThread(storage, flow, main.id, threadRevision(main), next), /QuotaExceededError/);
  assert.equal(storage.getItem(historyKey(flow)), original);
  storage.limit = Infinity;
  changeThread(storage, flow, main.id, threadRevision(main), next);
  assert.deepEqual(readThreads(storage, flow), [next]);
});

test('legacy migration preserves history and lead; failed migration retains original', () => {
  const storage = new MemoryStorage();
  const old = { chatId: 'main', chatHistory: makeThread('main', 'valuable').messages, lead: { email: 'example@example.test' } };
  storage.setItem(legacyKey(flow), JSON.stringify(old));
  storage.limit = legacyKey(flow).length + JSON.stringify(old).length;
  const failed = initializeHistory(storage, flow, () => 'new');
  assert.ok(failed.error);
  assert.deepEqual(failed.selected.messages, old.chatHistory);
  assert.equal(storage.getItem(legacyKey(flow)), JSON.stringify(old));
  storage.limit = Infinity;
  const migrated = initializeHistory(storage, flow, () => 'new');
  assert.deepEqual(migrated.selected.messages, old.chatHistory);
  assert.deepEqual(JSON.parse(storage.getItem(legacyKey(flow))), { chatId: 'main', lead: old.lead });
});

test('a differing legacy copy is not overwritten or deleted', () => {
  const storage = new MemoryStorage();
  const main = makeThread('main', 'archive');
  changeThread(storage, flow, main.id, undefined, main);
  const old = JSON.stringify({ chatId: main.id, chatHistory: [{ type: 'userMessage', message: 'possible recovered data' }] });
  storage.setItem(legacyKey(flow), old);
  assert.deepEqual(initializeHistory(storage, flow, () => 'new').selected.messages, main.messages);
  assert.equal(storage.getItem(legacyKey(flow)), old);
});

test('merges different-tab changes and rejects stale, deleted and misassigned sessions', () => {
  const storage = new MemoryStorage();
  const main = makeThread('main', 'old');
  const other = makeThread('test', 'test');
  changeThread(storage, flow, main.id, undefined, main);
  changeThread(storage, flow, other.id, undefined, other);
  assert.throws(() => changeThread(storage, flow, main.id, threadRevision(main), { ...main, chatId: other.chatId }), /belongs to another/);
  const updated = { ...main, title: 'renamed', updatedAt: 2 };
  changeThread(storage, flow, main.id, threadRevision(main), updated);
  assert.throws(() => changeThread(storage, flow, main.id, threadRevision(main), { ...main, title: 'stale' }), /another tab/);
  changeThread(storage, flow, other.id, threadRevision(other), undefined);
  assert.throws(() => changeThread(storage, flow, other.id, threadRevision(other), other), /another tab/);
  assert.deepEqual(readThreads(storage, flow), [updated]);
});

test('malformed archive is never treated as empty', () => {
  const storage = new MemoryStorage();
  storage.setItem(historyKey(flow), '{broken');
  assert.throws(() => changeThread(storage, flow, 'main', undefined, makeThread('main', 'test')));
  assert.equal(storage.getItem(historyKey(flow)), '{broken');
});

test('streaming metadata changes in the live object do not invalidate the persisted revision', () => {
  const storage = new MemoryStorage();
  const live = {
    ...makeThread('main', 'first'),
    messages: [
      { type: 'userMessage', message: 'first' },
      { type: 'apiMessage', message: 'answer', agentFlowExecutedData: [{ nodeId: 'llm', data: { status: 'INPROGRESS' } }] },
    ],
  };
  const saved = changeThread(storage, flow, live.id, undefined, live);
  const revision = threadRevision(saved[0]);
  // Stream/renderer mutates nested metadata after localStorage has serialized it.
  live.messages[1].agentFlowExecutedData[0].data.status = 'FINISHED';
  assert.equal(saved[0].messages[1].agentFlowExecutedData[0].data.status, 'INPROGRESS');
  assert.equal(readThreads(storage, flow)[0].messages[1].agentFlowExecutedData[0].data.status, 'INPROGRESS');
  const next = { ...live, updatedAt: 2 };
  changeThread(storage, flow, live.id, revision, next);
  assert.equal(readThreads(storage, flow)[0].messages[1].agentFlowExecutedData[0].data.status, 'FINISHED');
  // A genuinely stale revision must still fail; no old conversation is replaced.
  assert.throws(() => changeThread(storage, flow, live.id, revision, { ...next, title: 'stale' }), /another tab/);
  assert.equal(readThreads(storage, flow)[0].title, 'main');
});

test('hydrated session messages are independent of the saved archive', () => {
  const thread = { ...makeThread('main', 'original'), messages: [{ type: 'userMessage', message: 'original', metadata: { tags: ['old'] } }] };
  const session = copyMessages(thread.messages);
  session[0].metadata.tags.push('new');
  assert.deepEqual(thread.messages[0].metadata.tags, ['old']);
});
