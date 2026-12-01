import { createSignal, For, Show, onCleanup } from 'solid-js';
import { v4 as uuidv4 } from 'uuid';
import { Bot, BotProps, MessageType, observersConfigType } from '@/components/Bot';
import { ChatThread, changeThread, containsUserMessage, copyMessages, getThreadTitle, initializeHistory, readThreads, safeMessages, selectionKey, threadRevision } from '@/utils/chatHistory';

export type ChatWorkspaceProps = BotProps & { historyEnabled?: boolean };

const createSessionId = (props: ChatWorkspaceProps) => {
  const customerId = (props.chatflowConfig?.vars as { customerId?: string | number } | undefined)?.customerId;
  return customerId ? String(customerId) + '+' + uuidv4() : uuidv4();
};

const HistoryIcon = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
    <path d="M4 5h16M4 12h16M4 19h16" />
  </svg>
);

const PlusIcon = () => (
  <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
    <path d="M12 5v14M5 12h14" />
  </svg>
);

const CloseIcon = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
    <path d="M18 6 6 18M6 6l12 12" />
  </svg>
);

const EditIcon = () => (
  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L9 17l-4 1 1-4 10.5-10.5Z" />
  </svg>
);

const CheckIcon = () => (
  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
    <path d="m5 12 4 4L19 6" />
  </svg>
);

const TrashIcon = () => (
  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
    <path d="M3 6h18M8 6V4h8v2m3 0-1 15H6L5 6m5 4v7m4-7v7" />
  </svg>
);

export const ChatWorkspace = (props: ChatWorkspaceProps) => {
  // Disabling history keeps the original embedding behaviour.
  if (props.historyEnabled === false) return <Bot {...props} />;

  const flowId = props.chatflowid;
  const initial = (() => {
    try {
      return initializeHistory(localStorage, flowId, () => createSessionId(props));
    } catch (error) {
      console.warn('[Flowise] Chat history unavailable.', error);
      const id = createSessionId(props);
      return { threads: [] as ChatThread[], selected: { id, chatId: id, messages: [] as MessageType[] }, unsaved: undefined, error };
    }
  })();
  const [active, setActive] = createSignal({ ...initial.selected, messages: copyMessages(initial.selected.messages) });
  const activeId = () => active().id;
  const [threads, setThreads] = createSignal<ChatThread[]>(initial.threads);
  const [historyOpen, setHistoryOpen] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [editingId, setEditingId] = createSignal<string | null>(null);
  const [editedTitle, setEditedTitle] = createSignal('');
  const [storageError, setStorageError] = createSignal(!!initial.error);

  // Each mounted Bot owns one immutable workspace session. No read or write of
  // the old shared active-chat slot is needed to switch conversations.
  let pending = initial.unsaved;
  let expected = threadRevision(initial.threads.find((thread) => thread.id === activeId()));
  let savedTitle = initial.threads.find((thread) => thread.id === activeId())?.title;
  let closed = false;

  const reportStorageError = (error: unknown) => {
    console.warn('[Flowise] Chat history could not be saved.', error);
    setStorageError(true);
  };

  const flushMessages = (): boolean => {
    if (!pending) return true;
    try {
      const id = pending.id;
      const next = changeThread(localStorage, flowId, id, expected, pending);
      const saved = next.find((thread) => thread.id === id);
      expected = threadRevision(saved);
      savedTitle = saved?.title;
      pending = undefined;
      setThreads(next);
      setStorageError(false);
      return true;
    } catch (error) {
      reportStorageError(error);
      return false;
    }
  };

  const rememberSelection = (id: string) => {
    try {
      localStorage.setItem(selectionKey(flowId), id);
    } catch (error) {
      reportStorageError(error);
    }
  };

  const warnUnsaved = (event: BeforeUnloadEvent) => {
    if (!flushMessages()) {
      event.preventDefault();
      event.returnValue = '';
    }
  };
  window.addEventListener('beforeunload', warnUnsaved);
  onCleanup(() => {
    window.removeEventListener('beforeunload', warnUnsaved);
    flushMessages();
    closed = true;
  });

  const retryStorage = () => {
    if (!flushMessages()) return;
    try {
      const latest = readThreads(localStorage, flowId);
      localStorage.setItem(selectionKey(flowId), activeId());
      setThreads(latest);
      setStorageError(false);
    } catch (error) {
      reportStorageError(error);
    }
  };

  const saveMessages = (session: typeof initial.selected, chatId: string, messages: MessageType[]) => {
    if (closed || active() !== session || !containsUserMessage(messages)) return;
    pending = {
      id: session.id,
      chatId,
      title: pending?.title || savedTitle || getThreadTitle(messages),
      messages: safeMessages(messages),
      updatedAt: Date.now(),
    };
    flushMessages();
  };

  const observersFor = (session: typeof initial.selected): observersConfigType => ({
    observeMessages: (value) => {
      if (!closed && active() === session) props.observersConfig?.observeMessages?.(value);
    },
    observeLoading: (value) => {
      if (closed || active() !== session) return;
      setBusy(Boolean(value));
      props.observersConfig?.observeLoading?.(value);
    },
    observeUserInput: (value) => {
      if (!closed && active() === session) props.observersConfig?.observeUserInput?.(value);
    },
  });

  const activateSession = (id: string, chatId: string, messages: MessageType[]) => {
    const saved = threads().find((thread) => thread.id === id);
    expected = threadRevision(saved);
    savedTitle = saved?.title;
    setBusy(false);
    setActive({ id, chatId, messages: copyMessages(messages) });
    rememberSelection(id);
    setHistoryOpen(false);
  };

  const newChat = () => {
    if (busy() || !flushMessages()) return;
    const id = createSessionId(props);
    activateSession(id, id, []);
  };

  const openThread = (thread: ChatThread) => {
    if (thread.id === activeId()) {
      setHistoryOpen(false);
      return;
    }
    if (busy() || !flushMessages()) return;
    try {
      const latest = readThreads(localStorage, flowId);
      const target = latest.find((item) => item.id === thread.id);
      setThreads(latest);
      if (target) activateSession(target.id, target.chatId, target.messages);
    } catch (error) {
      reportStorageError(error);
    }
  };

  const startRenaming = (thread: ChatThread) => {
    if (!flushMessages()) return;
    setEditingId(thread.id);
    setEditedTitle(thread.title);
  };

  const cancelRenaming = () => {
    setEditingId(null);
    setEditedTitle('');
  };

  const saveRenaming = (id: string) => {
    const title = editedTitle().trim().slice(0, 100);
    if (!title) return;
    if (!flushMessages()) return;
    const previous = threads().find((thread) => thread.id === id);
    if (!previous) return;
    try {
      const updated = { ...previous, title };
      const next = changeThread(localStorage, flowId, id, id === activeId() ? expected : threadRevision(previous), updated);
      if (id === activeId()) {
        const saved = next.find((thread) => thread.id === id);
        expected = threadRevision(saved);
        savedTitle = saved?.title;
      }
      setThreads(next);
      cancelRenaming();
    } catch (error) {
      reportStorageError(error);
    }
  };

  const deleteThread = (thread: ChatThread) => {
    if (busy() || !window.confirm('Diesen Chat wirklich löschen?') || !flushMessages()) return;
    const previous = threads().find((item) => item.id === thread.id);
    if (!previous) return;
    try {
      const next = changeThread(localStorage, flowId, thread.id, thread.id === activeId() ? expected : threadRevision(previous), undefined);
      if (editingId() === thread.id) cancelRenaming();
      setThreads(next);
      if (thread.id === activeId()) {
        const target = next[0];
        if (target) activateSession(target.id, target.chatId, target.messages);
        else {
          const id = createSessionId(props);
          activateSession(id, id, []);
        }
      }
    } catch (error) {
      reportStorageError(error);
    }
  };

  return (
    <div class={'flowise-history-workspace ' + (props.isFullPage ? 'flowise-history-full' : 'flowise-history-embedded') + (historyOpen() ? ' flowise-history-open' : '')}>
      <Show when={historyOpen()}>
        <aside class="flowise-history-sidebar" aria-label="Chatverläufe">
          <div class="flowise-history-sidebar-header">
            <span>Alle Chats</span>
            <button class="flowise-history-icon-button" type="button" aria-label="Chatliste schließen" title="Chatliste schließen" onClick={() => setHistoryOpen(false)}>
              <CloseIcon />
            </button>
          </div>
          <button class="flowise-history-new-button" type="button" disabled={busy()} onClick={newChat}>
            <PlusIcon />
            Neuer Chat
          </button>
          <div class="flowise-history-list">
            <Show when={threads().length > 0} fallback={<p class="flowise-history-empty">Noch keine gespeicherten Chats.</p>}>
              <For each={threads()}>
                {(thread) => (
                  <div class={'flowise-history-item ' + (thread.id === activeId() ? 'flowise-history-item-active' : '')}>
                    <Show
                      when={editingId() === thread.id}
                      fallback={
                        <>
                          <button
                            class="flowise-history-item-open"
                            type="button"
                            disabled={busy()}
                            onClick={() => openThread(thread)}
                            aria-current={thread.id === activeId() ? 'page' : undefined}
                            title={thread.title}
                          >
                            <span class="flowise-history-item-title">{thread.title}</span>
                            <span class="flowise-history-item-date">{new Date(thread.updatedAt).toLocaleDateString('de-DE')}</span>
                          </button>
                          <button
                            class="flowise-history-edit"
                            type="button"
                            disabled={busy()}
                            aria-label={'Chat umbenennen: ' + thread.title}
                            title="Chat umbenennen"
                            onClick={() => startRenaming(thread)}
                          >
                            <EditIcon />
                          </button>
                        </>
                      }
                    >
                      <form
                        class="flowise-history-rename-form"
                        onSubmit={(event) => {
                          event.preventDefault();
                          saveRenaming(thread.id);
                        }}
                      >
                        <input
                          class="flowise-history-rename-input"
                          type="text"
                          aria-label="Neuer Chattitel"
                          maxlength="100"
                          value={editedTitle()}
                          onInput={(event) => setEditedTitle(event.currentTarget.value)}
                          onKeyDown={(event) => {
                            if (event.key === 'Escape') {
                              event.preventDefault();
                              cancelRenaming();
                            }
                          }}
                          ref={(element) => queueMicrotask(() => element.focus())}
                        />
                        <button
                          class="flowise-history-edit"
                          type="submit"
                          disabled={!editedTitle().trim()}
                          aria-label="Chattitel speichern"
                          title="Speichern"
                        >
                          <CheckIcon />
                        </button>
                        <button
                          class="flowise-history-edit"
                          type="button"
                          aria-label="Umbenennen abbrechen"
                          title="Abbrechen"
                          onClick={cancelRenaming}
                        >
                          <CloseIcon />
                        </button>
                      </form>
                    </Show>
                    <button
                      class="flowise-history-delete"
                      type="button"
                      disabled={busy()}
                      aria-label={'Chat löschen: ' + thread.title}
                      title="Chat löschen"
                      onClick={() => deleteThread(thread)}
                    >
                      <TrashIcon />
                    </button>
                  </div>
                )}
              </For>
            </Show>
          </div>
          <p class="flowise-history-note">Chats werden nur in diesem Browser gespeichert.</p>
        </aside>
      </Show>
      <section class="flowise-history-main" aria-label="Chat">
        <header
          class="flowise-history-toolbar"
          style={{
            'background-color': props.titleBackgroundColor || props.bubbleBackgroundColor || '#3B81F6',
            color: props.titleTextColor || props.bubbleTextColor || '#ffffff',
          }}
        >
          <button
            class="flowise-history-icon-button"
            type="button"
            aria-label="Alle Chats anzeigen"
            title="Alle Chats anzeigen"
            aria-expanded={historyOpen()}
            onClick={() => setHistoryOpen(!historyOpen())}
          >
            <HistoryIcon />
          </button>
          <Show when={props.titleAvatarSrc}>
            <img class="flowise-history-avatar" src={props.titleAvatarSrc} alt="" />
          </Show>
          <span class="flowise-history-heading">{props.title || 'Chat'}</span>
          <button class="flowise-history-icon-button" type="button" aria-label="Neuen Chat starten" title="Neuer Chat" disabled={busy()} onClick={newChat}>
            <PlusIcon />
          </button>
          <Show when={props.closeBot}>
            <button class="flowise-history-icon-button" type="button" aria-label="Chat schließen" title="Chat schließen" onClick={() => props.closeBot?.()}>
              <CloseIcon />
            </button>
          </Show>
        </header>
        <Show when={storageError()}>
          <div role="alert" class="flowise-history-storage-warning">
            Chatverlauf konnte nicht sicher gespeichert werden. Bitte kopieren Sie wichtige Nachrichten und lassen Sie diese Seite geöffnet.
            <button type="button" onClick={retryStorage}>Erneut versuchen</button>
          </div>
        </Show>
        <div class="flowise-history-bot">
          <For each={[active()]}>
            {(session) => <Bot {...props} showTitle={false} clearChatOnReload={false} observersConfig={observersFor(session)}
              workspaceSession={{ chatId: session.chatId, messages: session.messages, save: (chatId, messages) => saveMessages(session, chatId, messages), clear: newChat }}
            />}
          </For>
        </div>
      </section>
    </div>
  );
};
