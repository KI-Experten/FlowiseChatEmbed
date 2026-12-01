import type { MessageType } from '@/components/Bot';
export type ChatThread = {
    id: string;
    chatId: string;
    title: string;
    messages: MessageType[];
    updatedAt: number;
};
export declare const historyKey: (flowId: string) => string;
export declare const legacyKey: (flowId: string) => string;
export declare const selectionKey: (flowId: string) => string;
export declare const containsUserMessage: (messages: MessageType[]) => boolean;
export declare const getThreadTitle: (messages: MessageType[]) => string;
export declare const safeMessages: (messages: MessageType[]) => MessageType[];
export declare const threadRevision: (thread: ChatThread | undefined) => string | undefined;
export declare const copyMessages: (messages: MessageType[]) => MessageType[];
export declare const sortThreads: (threads: ChatThread[]) => ChatThread[];
export declare const readThreads: (storage: Storage, flowId: string) => ChatThread[];
export declare const changeThread: (storage: Storage, flowId: string, id: string, expectedRevision: string | undefined, next: ChatThread | undefined) => ChatThread[];
export declare const initializeHistory: (storage: Storage, flowId: string, freshId: () => string) => {
    threads: ChatThread[];
    selected: ChatThread;
    unsaved: ChatThread | undefined;
    error: unknown;
};
//# sourceMappingURL=chatHistory.d.ts.map