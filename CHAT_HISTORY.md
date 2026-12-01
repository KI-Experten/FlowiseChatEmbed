# Multi-chat history and responsive UI

This fork extends the existing Flowise embed rather than replacing the Prediction API or the message renderer.

## Features
- **Desktop:** A toggleable left sidebar listing conversations. In floating mode, opening the sidebar expands the chat window.
- **Mobile (up to 640px):** Full-screen conversation view; the history button opens a full-screen conversation list with a close button.
- **New chat:** A fresh Flowise `chatId` and empty conversation, without affecting previously saved chats.
- **Conversation history:** Stored per chatflow in browser `localStorage` under `<chatflowid>_EXTERNAL_THREADS_V1`. The selected thread ID is stored separately under `<chatflowid>_EXTERNAL_ACTIVE_THREAD`. Each mounted Bot receives its own history and session ID directly, rather than duplicating the active history into the shared legacy slot.
- **Migration:** Existing single-session history is imported on first use if it contains a user message. Its legacy copy is removed only after the same content is safely archived; differing copies are retained.
- **Deletion:** Each conversation can be deleted after confirmation.
- **No login or backend database required.** The current Markdown, image, file upload and voice components remain the original ones.

## Important limitations
- Conversations exist **only in the current browser/profile**. They do not sync between devices. Clearing site data also clears saved conversations.
- `localStorage` has a relatively small storage quota. Text chats are supported; this is not a suitable place for large binary uploads.
- This feature does **not** resolve security issues in the archived Flowise backend.
- While the Flowise response is being generated, switching and deleting threads is disabled to avoid cross-session stream corruption.
- The existing `clearChatOnReload` behaviour is disabled inside the multi-chat workspace to preserve conversations.

## Storage and compatibility

The workspace mounts a fresh `Bot` when selecting a thread and supplies its immutable session snapshot. Only real message changes are persisted, never a chat being opened. All Flowise requests pass the selected `chatId`; obsolete prediction streams are cancelled and their callbacks ignored. Writes merge with the latest saved archive and reject detected changes to the same thread from another tab. The expected revision is a serialized snapshot of the last persisted record; the live message objects and the archived records are detached so nested streaming metadata cannot turn a same-tab save into a false conflict. The legacy slot is retained for migration and lead capture.

If saving fails, the previous archive is left intact, the unsaved conversation remains open, and a visible warning offers a retry. Switching, creating and deleting chats are blocked until the pending write succeeds. Browser storage remains finite; this change does not recover already overwritten conversations or provide a server backup.

## Manual acceptance tests

1. Open full-page chat on desktop, send a message, then open and close the history sidebar.
2. Start a second chat; send a different message; switch back and check the original content and Flowise context.
3. Refresh the page. Verify both conversations remain selectable.
4. Open the floating widget at desktop width. Verify opening the history sidebar expands the window without overflowing the viewport.
5. On a phone-sized viewport, verify the chat occupies the whole screen and history occupies a separate full-screen view.
6. Verify Markdown links, Markdown images, voice recording and attachments still work.
7. Delete a chat and verify the other conversations remain.
8. Test migration with an existing `<chatflowid>_EXTERNAL` saved conversation.
9. Create three test conversations after a long main chat; rapidly switch between all four and check content and IDs before and after reload.
10. Simulate `QuotaExceededError` on archive writes: verify the warning, blocked switch, unchanged saved content and successful retry.

Automated regression tests (Node.js 22.6+): `node --experimental-strip-types --test tests/chat-history.test.mjs`.

Optional browser regression test after building (Node.js 22+ and a Chromium executable):
`CHROMIUM_BIN=/path/to/chromium node tests/chat-history-browser.mjs`. It uses a local mock Flowise API, tests migration, repeated switching, simulated quota failure, retry and reload. Set `FLOWISE_TEST_STREAMING=false` to test the non-streaming API or `FLOWISE_TEST_AGENTFLOW=true` to exercise Agentflow streaming events and execution metadata.

Validate against a live Flowise instance before deploying. Run `npm ci --legacy-peer-deps` followed by `npm run build` to rebuild the browser bundles.
