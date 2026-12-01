import type { MessageType } from '@/components/Bot';

export type ChatThread = {
  id: string;
  chatId: string;
  title: string;
  messages: MessageType[];
  updatedAt: number;
};

export const historyKey = (flowId: string) => flowId + '_EXTERNAL_THREADS_V1';
export const legacyKey = (flowId: string) => flowId + '_EXTERNAL';
export const selectionKey = (flowId: string) => flowId + '_EXTERNAL_ACTIVE_THREAD';
export const containsUserMessage = (messages: MessageType[]) => messages.some((item) => item.type === 'userMessage');

export const getThreadTitle = (messages: MessageType[]) =>
  messages
    .find((item) => item.type === 'userMessage')
    ?.message?.trim()
    .slice(0, 64) || 'Neuer Chat';

export const safeMessages = (messages: MessageType[]): MessageType[] =>
  messages.map((message) => ({
    ...message,
    ...(message.fileUploads
      ? {
          fileUploads: message.fileUploads.map(({ type, name, mime }) => ({ type, name, mime })),
        }
      : {}),
  }));

// A revision is the serialized state that was actually persisted, not a live
// message object which can still be changed by the renderer or stream handlers.
export const threadRevision = (thread: ChatThread | undefined): string | undefined => JSON.stringify(thread);

export const copyMessages = (messages: MessageType[]): MessageType[] => JSON.parse(JSON.stringify(messages));

export const sortThreads = (threads: ChatThread[]) => [...threads].sort((a, b) => b.updatedAt - a.updatedAt);

// Never interpret a corrupt/unreadable archive as an empty one and overwrite it.
export const readThreads = (storage: Storage, flowId: string): ChatThread[] => {
  const value = storage.getItem(historyKey(flowId));
  if (value === null) return [];
  const parsed: unknown = JSON.parse(value);
  if (
    !Array.isArray(parsed) ||
    !parsed.every(
      (item) =>
        !!item &&
        typeof item.id === 'string' &&
        typeof item.chatId === 'string' &&
        typeof item.title === 'string' &&
        Array.isArray(item.messages) &&
        typeof item.updatedAt === 'number',
    )
  )
    throw new Error('Invalid chat history');
  if (new Set(parsed.map((item) => item.id)).size !== parsed.length) throw new Error('Duplicate thread IDs');
  return sortThreads(parsed);
};

// Merge changes into the latest archive, not the stale snapshot from this tab.
// Reject concurrent changes to the same thread rather than silently replacing them.
export const changeThread = (
  storage: Storage,
  flowId: string,
  id: string,
  expectedRevision: string | undefined,
  next: ChatThread | undefined,
): ChatThread[] => {
  const current = readThreads(storage, flowId);
  const previous = current.find((thread) => thread.id === id);
  if (threadRevision(previous) !== expectedRevision) throw new Error('Chat changed in another tab');
  if (next && (next.id !== id || current.some((thread) => thread.id !== id && thread.chatId === next.chatId))) {
    throw new Error('Chat session ID belongs to another conversation');
  }
  const updated = sortThreads([...current.filter((thread) => thread.id !== id), ...(next ? [next] : [])]);
  const serialized = JSON.stringify(updated);
  storage.setItem(historyKey(flowId), serialized);
  // Return a detached copy of exactly what was written. Do not retain nested
  // objects from live messages in the saved archive.
  return JSON.parse(serialized) as ChatThread[];
};

export const initializeHistory = (storage: Storage, flowId: string, freshId: () => string) => {
  let threads = readThreads(storage, flowId);
  let error: unknown;
  let legacy: { chatId?: string; chatHistory?: MessageType[]; lead?: unknown } = {};
  try {
    const raw = storage.getItem(legacyKey(flowId));
    if (raw) legacy = JSON.parse(raw) || {};
  } catch (e) {
    error = e;
  }
  const oldId = typeof legacy.chatId === 'string' ? legacy.chatId : '';
  const oldMessages = Array.isArray(legacy.chatHistory) ? legacy.chatHistory : [];
  let unsaved: ChatThread | undefined;

  if (oldId && containsUserMessage(oldMessages)) {
    let existing = threads.find((thread) => thread.chatId === oldId);
    if (!existing) {
      const migrated = { id: oldId, chatId: oldId, title: getThreadTitle(oldMessages), messages: safeMessages(oldMessages), updatedAt: Date.now() };
      try {
        threads = changeThread(storage, flowId, migrated.id, undefined, migrated);
        existing = migrated;
      } catch (e) {
        // Keep the original legacy value untouched if migration cannot be saved.
        unsaved = migrated;
        error = e;
      }
    }
    // Free the duplicated history only after the exact same content is safely archived.
    // A differing legacy copy may be recoverable data from an older buggy version.
    if (existing && JSON.stringify(safeMessages(existing.messages)) === JSON.stringify(safeMessages(oldMessages))) {
      try {
        const { chatHistory: _history, ...metadata } = legacy;
        storage.setItem(legacyKey(flowId), JSON.stringify(metadata));
      } catch (e) {
        error = e;
      }
    }
  }
  const selectedId = storage.getItem(selectionKey(flowId));
  const selected = unsaved || threads.find((thread) => thread.id === selectedId) || threads.find((thread) => thread.chatId === oldId) || threads[0];
  const id = selected?.id || freshId();
  return { threads, selected: selected || { id, chatId: id, messages: [] as MessageType[] }, unsaved, error };
};
