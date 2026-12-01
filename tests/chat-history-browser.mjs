import { createServer } from 'node:http';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const bundle = readFileSync('dist/web.js');
const requests = [];
const streaming = process.env.FLOWISE_TEST_STREAMING !== 'false';
const agentflow = process.env.FLOWISE_TEST_AGENTFLOW === 'true';
const server = createServer(async (req, res) => {
  if (req.url === '/web.js') {
    res.writeHead(200, { 'Content-Type': 'text/javascript' });
    return res.end(bundle);
  }
  if (req.url.startsWith('/api/')) {
    let body = '';
    for await (const chunk of req) body += chunk;
    if (req.url.includes('prediction')) {
      const data = JSON.parse(body);
      requests.push(data);
      if (data.streaming) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
        const event = (event, data) => res.write('data: ' + JSON.stringify({ event, data }) + '\n\n');
        if (agentflow) {
          event('agentFlowEvent', 'INPROGRESS');
          event('agentFlowExecutedData', [{ nodeId: 'llm', nodeLabel: 'LLM', previousNodeIds: [], status: 'INPROGRESS', data: { input: data.question } }]);
          event('thinking', 'Interpreting the question');
          event('token', 'ANSWER ');
          event('token', data.question);
          event('agentFlowExecutedData', [{ nodeId: 'llm', nodeLabel: 'LLM', previousNodeIds: [], status: 'FINISHED', data: { output: 'ANSWER ' + data.question } }]);
          event('agentFlowEvent', 'FINISHED');
        } else {
          event('start', '');
          event('token', 'ANSWER ' + data.question);
        }
        event('metadata', { chatId: data.chatId, chatMessageId: 'id-' + requests.length });
        event('end', '');
        // Leave the stream open briefly and send a late message after navigation is enabled.
        setTimeout(() => {
          event('token', ' LATE');
          res.end();
        }, 200);
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ chatId: data.chatId, text: 'ANSWER ' + data.question, chatMessageId: 'id-' + requests.length }));
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify(req.url.includes('chatflows-streaming') ? { isStreaming: streaming } : {}));
  }
  res.writeHead(200, { 'Content-Type': 'text/html' });
  res.end(
    '<body><script type="module">import Chatbot from "/web.js"; Chatbot.initFull({chatflowid:"logos",apiHost:location.origin,theme:{chatWindow:{welcomeMessage:"Welcome"}}});</script></body>',
  );
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = 'http://127.0.0.1:' + server.address().port;
const profile = mkdtempSync(join(tmpdir(), 'flowise-smoke-'));
const port = process.env.CHROMIUM_DEBUG_PORT || '9227';
const chrome = spawn(
  process.env.CHROMIUM_BIN || 'chromium',
  [
    '--headless',
    '--no-sandbox',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--user-data-dir=' + profile,
    '--remote-debugging-port=' + port,
    'about:blank',
  ],
  { stdio: ['ignore', 'ignore', 'inherit'] },
);
let ws;
try {
  let targets;
  for (let i = 0; i < 100; i++) {
    try {
      targets = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
      break;
    } catch {
      await sleep(100);
    }
  }
  assert.ok(targets, 'Chromium debugging endpoint unavailable');
  ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = rej;
  });
  let id = 0;
  const pending = new Map();
  ws.onmessage = (e) => {
    const v = JSON.parse(e.data);
    if (v.id) {
      const f = pending.get(v.id);
      pending.delete(v.id);
      v.error ? f.reject(v.error) : f.resolve(v.result);
    }
  };
  const call = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const n = ++id;
      pending.set(n, { resolve, reject });
      ws.send(JSON.stringify({ id: n, method, params }));
    });
  const evaluate = async (expression) => {
    const r = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || JSON.stringify(r.exceptionDetails));
    return r.result.value;
  };
  const wait = async (expression) => {
    for (let i = 0; i < 200; i++) {
      if (await evaluate(expression)) return;
      await sleep(25);
    }
    throw new Error('Timeout: ' + expression);
  };
  await call('Page.enable');
  await call('Page.navigate', { url: origin });
  await wait('!!document.querySelector("flowise-fullchatbot")?.shadowRoot?.querySelector(".flowise-history-toolbar")');
  const key = 'logos_EXTERNAL_THREADS_V1',
    main = {
      id: 'main',
      chatId: 'main',
      title: 'Old main',
      messages: [
        { type: 'userMessage', message: 'IMPORTANT ORIGINAL' },
        { type: 'apiMessage', message: 'ORIGINAL ANSWER' },
      ],
      updatedAt: 1,
    };
  await evaluate(
    `localStorage.setItem('logos_EXTERNAL', JSON.stringify({chatId:'main',chatHistory:${JSON.stringify(main.messages)}}));location.reload();true`,
  );
  await wait('!!document.querySelector("flowise-fullchatbot")?.shadowRoot?.querySelector(".flowise-history-toolbar")');
  const q = 'document.querySelector("flowise-fullchatbot").shadowRoot';
  const click = (selector) => evaluate(`${q}.querySelector(${JSON.stringify(selector)}).click();true`);
  const open = async (title) => {
    await click('[aria-label="Alle Chats anzeigen"]');
    await wait(`${q}.querySelector('.flowise-history-list')!==null`);
    await click('.flowise-history-item-open[title="' + title + '"]');
  };
  const send = async (text) => {
    await wait(`${q}.querySelector('textarea')&&! ${q}.querySelector('textarea').disabled`);
    await evaluate(
      `(()=>{const t=${q}.querySelector('textarea');t.value=${JSON.stringify(
        text,
      )};t.dispatchEvent(new Event('input',{bubbles:true,composed:true}));t.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,composed:true}));return true;})()`,
    );
    await wait(`${q}.textContent.includes(${JSON.stringify('ANSWER ' + text)})`);
    await wait(`!${q}.querySelector('[aria-label="Neuen Chat starten"]').disabled`);
  };
  await wait(`${q}.textContent.includes('IMPORTANT ORIGINAL')`);
  for (let i = 1; i <= 3; i++) {
    await click('[aria-label="Neuen Chat starten"]');
    await send('Test ' + i);
    assert.equal(await evaluate(`${q}.querySelector('.flowise-history-storage-warning')===null`), true, 'unexpected storage conflict');
  }
  const before = await evaluate(`JSON.parse(localStorage.getItem('${key}'))`);
  assert.equal(before.length, 4);
  for (let rep = 0; rep < 4; rep++)
    for (const title of ['Test 1', 'Test 3', 'IMPORTANT ORIGINAL', 'Test 2']) {
      await open(title);
      await wait(`${q}.textContent.includes(${JSON.stringify(title)})`);
      const visible = await evaluate(`${q}.querySelector('.flowise-history-bot').textContent`);
      for (const other of ['Test 1', 'Test 2', 'Test 3', 'IMPORTANT ORIGINAL']) assert.equal(visible.includes(other), other === title);
    }
  await open('IMPORTANT ORIGINAL');
  assert.equal(await evaluate(`JSON.parse(localStorage.getItem('${key}')).find(t=>t.id==='main').messages[0].message`), 'IMPORTANT ORIGINAL');
  // Fail all history writes while sending an additional message; the UI must keep the same active chat.
  await evaluate(
    `window.originalSetItem=Storage.prototype.setItem;Storage.prototype.setItem=function(k,v){if(k==='${key}')throw new DOMException('full','QuotaExceededError');return window.originalSetItem.call(this,k,v)};true`,
  );
  await send('Unsaved');
  await wait(`!!${q}.querySelector('[role="alert"]')`);
  await click('[aria-label="Neuen Chat starten"]');
  assert.equal(await evaluate(`${q}.querySelector('.flowise-history-bot').textContent.includes('IMPORTANT ORIGINAL')`), true);
  await evaluate('Storage.prototype.setItem=window.originalSetItem;true');
  await click('.flowise-history-storage-warning button');
  await wait(`!${q}.querySelector('[role="alert"]')`);
  await click('[aria-label="Neuen Chat starten"]');
  await wait(`!${q}.querySelector('.flowise-history-bot').textContent.includes('IMPORTANT ORIGINAL')`);
  const after = await evaluate(`JSON.parse(localStorage.getItem('${key}'))`);
  assert.equal(after.length, 4);
  assert.equal(after.find((t) => t.id === 'main').messages[0].message, 'IMPORTANT ORIGINAL');
  assert.ok(after.find((t) => t.id === 'main').messages.some((m) => m.message === 'Unsaved'));
  assert.equal(new Set(requests.map((r) => r.chatId)).size, 4);
  assert.ok(after.every((thread) => thread.messages.every((message) => !message.message.includes(' LATE'))));
  const timeOrigin = await evaluate('performance.timeOrigin');
  await call('Page.reload');
  await wait(
    `performance.timeOrigin!==${timeOrigin} && !!document.querySelector("flowise-fullchatbot")?.shadowRoot?.querySelector(".flowise-history-toolbar")`,
  );
  await open('IMPORTANT ORIGINAL');
  await wait(`${q}.textContent.includes('IMPORTANT ORIGINAL') && ${q}.textContent.includes('Unsaved')`);
  await open('Test 2');
  await wait(`${q}.querySelector('.flowise-history-bot').textContent.includes('ANSWER Test 2')`);
  console.log(
    'PASS: Chromium smoke test (migration, three new chats, 16 switches, matching API IDs, quota warning/retry/blocking, legacy history preserved).',
  );
} finally {
  ws?.close();
  chrome.kill();
  server.close();
  await sleep(200);
  rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
}
