import * as FileSystem from 'expo-file-system';
import { create } from 'zustand';
import { localLlamaEngine } from '../engine/localLlama';
import { buildRagSystemContext, type RagDocumentAttachment } from '../engine/ragParser';
import { remoteApiEngine } from '../engine/remoteApi';
import type { ChatMessageInput, InferenceEngine } from '../engine/types';
import {
  deleteConversationRow,
  deleteMessageRow,
  insertMessage,
  listConversations,
  listMessages,
  upsertConversation,
  type ConversationRow,
  type MessageRow,
} from '../services/database';
import { useModelStore } from './useModelStore';
import { useSettingsStore } from './useSettingsStore';

const CHAT_MEDIA_DIR = `${FileSystem.documentDirectory ?? ''}chat_media/`;
const STREAM_FLUSH_MS = 45;

async function persistChatImageIfNeeded(rawUri: string | null): Promise<string | null> {
  if (!rawUri) return null;
  const docDir = FileSystem.documentDirectory ?? '';
  if (docDir && rawUri.startsWith(docDir)) {
    return rawUri;
  }

  try {
    const dirInfo = await FileSystem.getInfoAsync(CHAT_MEDIA_DIR);
    if (!dirInfo.exists) {
      await FileSystem.makeDirectoryAsync(CHAT_MEDIA_DIR, { intermediates: true });
    }
    const extMatch = rawUri.split(/[?#]/)[0].match(/\.(png|webp|jpeg|jpg)$/i);
    const ext = extMatch ? extMatch[0].toLowerCase() : '.jpg';
    const dest = `${CHAT_MEDIA_DIR}img_${Date.now()}_${Math.random().toString(36).slice(2, 6)}${ext}`;
    await FileSystem.copyAsync({ from: rawUri, to: dest });
    const cacheDir = FileSystem.cacheDirectory ?? '';
    if (cacheDir && rawUri.startsWith(cacheDir)) {
      await FileSystem.deleteAsync(rawUri, { idempotent: true }).catch(() => undefined);
    }
    return dest;
  } catch {
    return rawUri;
  }
}

interface ChatStoreState {
  conversations: ConversationRow[];
  activeConversationId: string | null;
  messages: MessageRow[];
  isGenerating: boolean;
  streamingText: string;
  attachedRag: RagDocumentAttachment | null;
  attachedImageUri: string | null;
  chatError: string | null;

  loadConversations: () => Promise<void>;
  selectConversation: (id: string) => Promise<void>;
  startNewConversation: () => void;
  renameConversation: (id: string, title: string) => Promise<void>;
  deleteConversation: (id: string) => Promise<void>;
  setAttachedRag: (doc: RagDocumentAttachment | null) => void;
  setAttachedImageUri: (uri: string | null) => void;
  clearError: () => void;
  sendMessage: (rawPrompt: string) => Promise<void>;
  regenerateLastResponse: () => Promise<void>;
  stopGeneration: () => Promise<void>;
}

let activeAbortController: AbortController | null = null;

async function runAssistantCompletionForHistory(
  conversationId: string,
  history: MessageRow[],
  lastUserPrompt: string,
  ragDoc: RagDocumentAttachment | null,
  set: (
    partial:
      | Partial<ChatStoreState>
      | ((state: ChatStoreState) => Partial<ChatStoreState>)
  ) => void,
  get: () => ChatStoreState
): Promise<void> {
  const modelState = useModelStore.getState();
  const settingsState = useSettingsStore.getState();

  if (!modelState.loadedKind || !modelState.loadedModelId) {
    set({
      isGenerating: false,
      chatError:
        'No hay modelo activo. Elige un modelo desde el selector superior o activa una API en Lab.',
    });
    return;
  }

  const engine: InferenceEngine =
    modelState.loadedKind === 'local' ? localLlamaEngine : remoteApiEngine;

  const activeProfile = settingsState.profiles.find(
    (p) => p.id === settingsState.activeProfileId
  );
  const systemSections: string[] = [];
  if (activeProfile?.system_prompt) {
    systemSections.push(activeProfile.system_prompt);
  }
  if (ragDoc) {
    systemSections.push(buildRagSystemContext(ragDoc, lastUserPrompt, 3));
  }

  const payloadMessages: ChatMessageInput[] = [];
  if (systemSections.length > 0) {
    payloadMessages.push({
      role: 'system',
      content: systemSections.join('\n\n'),
    });
  }

  // Keep last 12 turns to protect n_ctx budget on 4 GB mobile devices
  const recentHistory = history.slice(-12);
  for (const row of recentHistory) {
    payloadMessages.push({
      role: row.role,
      content: row.content,
      imageUri: row.image_uri ?? undefined,
    });
  }

  const controller = new AbortController();
  activeAbortController = controller;
  let accumulated = '';
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  let lastFlushedAt = 0;

  const flushStreamingText = () => {
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    lastFlushedAt = Date.now();
    if (get().activeConversationId === conversationId) {
      set({ streamingText: accumulated });
    }
  };

  const scheduleTokenFlush = () => {
    const elapsed = Date.now() - lastFlushedAt;
    if (elapsed >= STREAM_FLUSH_MS) {
      flushStreamingText();
      return;
    }
    if (!flushTimer) {
      flushTimer = setTimeout(flushStreamingText, STREAM_FLUSH_MS - elapsed);
    }
  };

  try {
    const stats = await engine.streamChat(
      payloadMessages,
      settingsState.generationParams,
      (token) => {
        accumulated += token;
        scheduleTokenFlush();
      },
      controller.signal
    );

    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }

    const finalText = accumulated.trim();
    const convsBeforeSave = await listConversations();
    const convStillExists = convsBeforeSave.some((c) => c.id === conversationId);
    if (finalText.length > 0 && convStillExists) {
      const assistantMsg: MessageRow = {
        id: `msg-${Date.now()}-a`,
        conversation_id: conversationId,
        role: 'assistant',
        content: finalText,
        image_uri: null,
        tok_per_sec: stats.tokensPerSecond,
        ttft_ms: stats.ttftMs,
        created_at: Date.now(),
      };
      await insertMessage(assistantMsg);
      const refreshedConvs = await listConversations();
      set((state) => ({
        messages:
          state.activeConversationId === conversationId
            ? [...state.messages, assistantMsg]
            : state.messages,
        conversations: refreshedConvs,
        streamingText: '',
        isGenerating: false,
      }));
    } else {
      set({
        conversations: convsBeforeSave,
        streamingText: '',
        isGenerating: false,
      });
    }
  } catch (err) {
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    const wasAborted = controller.signal.aborted;
    const partial = accumulated.trim();
    if (wasAborted && partial.length > 0) {
      const convsBeforeSave = await listConversations();
      const convStillExists = convsBeforeSave.some((c) => c.id === conversationId);
      if (convStillExists) {
        const stoppedMsg: MessageRow = {
          id: `msg-${Date.now()}-a`,
          conversation_id: conversationId,
          role: 'assistant',
          content: `${partial}\n\n_(Generación detenida por el usuario)_`,
          image_uri: null,
          tok_per_sec: null,
          ttft_ms: null,
          created_at: Date.now(),
        };
        await insertMessage(stoppedMsg);
        const refreshedConvs = await listConversations();
        set((state) => ({
          messages:
            state.activeConversationId === conversationId
              ? [...state.messages, stoppedMsg]
              : state.messages,
          conversations: refreshedConvs,
          streamingText: '',
          isGenerating: false,
        }));
      } else {
        set({
          conversations: convsBeforeSave,
          streamingText: '',
          isGenerating: false,
        });
      }
    } else {
      set({
        streamingText: '',
        isGenerating: false,
        chatError: wasAborted
          ? null
          : err instanceof Error
            ? err.message
            : 'Error durante la generación.',
      });
    }
  } finally {
    if (flushTimer) {
      clearTimeout(flushTimer);
    }
    activeAbortController = null;
  }
}

export const useChatStore = create<ChatStoreState>((set, get) => ({
  conversations: [],
  activeConversationId: null,
  messages: [],
  isGenerating: false,
  streamingText: '',
  attachedRag: null,
  attachedImageUri: null,
  chatError: null,

  loadConversations: async () => {
    const conversations = await listConversations();
    const currentId = get().activeConversationId;
    if (currentId && conversations.some((c) => c.id === currentId)) {
      const messages = await listMessages(currentId);
      set({ conversations, messages });
      return;
    }

    if (conversations.length > 0) {
      const firstId = conversations[0].id;
      const messages = await listMessages(firstId);
      set({ conversations, activeConversationId: firstId, messages });
    } else {
      set({ conversations: [], activeConversationId: null, messages: [] });
    }
  },

  selectConversation: async (id) => {
    const messages = await listMessages(id);
    set({ activeConversationId: id, messages, chatError: null });
  },

  startNewConversation: () => {
    set({
      activeConversationId: null,
      messages: [],
      streamingText: '',
      attachedRag: null,
      attachedImageUri: null,
      chatError: null,
    });
  },

  renameConversation: async (id, title) => {
    const trimmed = title.trim();
    if (!trimmed) return;
    const existing = get().conversations.find((c) => c.id === id);
    if (!existing) return;
    const updated: ConversationRow = {
      ...existing,
      title: trimmed.slice(0, 80),
      updated_at: Date.now(),
    };
    await upsertConversation(updated);
    const refreshed = await listConversations();
    set({ conversations: refreshed });
  },

  deleteConversation: async (id) => {
    if (get().isGenerating && get().activeConversationId === id) {
      await get().stopGeneration();
    }
    await deleteConversationRow(id);
    const remaining = await listConversations();
    if (get().activeConversationId === id) {
      const next = remaining[0] ?? null;
      const messages = next ? await listMessages(next.id) : [];
      set({
        conversations: remaining,
        activeConversationId: next?.id ?? null,
        messages,
      });
    } else {
      set({ conversations: remaining });
    }
  },

  setAttachedRag: (doc) => set({ attachedRag: doc }),
  setAttachedImageUri: (uri) => set({ attachedImageUri: uri }),
  clearError: () => set({ chatError: null }),

  stopGeneration: async () => {
    if (activeAbortController) {
      activeAbortController.abort();
      activeAbortController = null;
    }
    if (useModelStore.getState().loadedKind === 'local') {
      await localLlamaEngine.stop();
    }
  },

  sendMessage: async (rawPrompt) => {
    const prompt = rawPrompt.trim();
    if (!prompt || get().isGenerating) return;

    const modelState = useModelStore.getState();
    const settingsState = useSettingsStore.getState();

    if (!modelState.loadedKind || !modelState.loadedModelId) {
      set({
        chatError:
          'No hay modelo activo. Toca el selector superior para cargar un .gguf o activar una API.',
      });
      return;
    }

    const now = Date.now();
    let conversationId = get().activeConversationId;
    if (!conversationId) {
      conversationId = `conv-${now}-${Math.random().toString(36).slice(2, 6)}`;
      const title = prompt.slice(0, 48) + (prompt.length > 48 ? '…' : '');
      const newConv: ConversationRow = {
        id: conversationId,
        title,
        model_id: modelState.loadedModelId,
        profile_id: settingsState.activeProfileId,
        updated_at: now,
      };
      await upsertConversation(newConv);
      set((state) => ({
        activeConversationId: conversationId,
        conversations: [newConv, ...state.conversations],
      }));
    } else {
      const existing = get().conversations.find((c) => c.id === conversationId);
      if (existing) {
        const updated: ConversationRow = {
          ...existing,
          model_id: modelState.loadedModelId,
          profile_id: settingsState.activeProfileId,
          updated_at: now,
        };
        await upsertConversation(updated);
        set((state) => ({
          conversations: [
            updated,
            ...state.conversations.filter((c) => c.id !== updated.id),
          ],
        }));
      }
    }

    const persistedImageUri = await persistChatImageIfNeeded(get().attachedImageUri);
    const ragDoc = get().attachedRag;

    const userMsg: MessageRow = {
      id: `msg-${now}-u`,
      conversation_id: conversationId,
      role: 'user',
      content: prompt,
      image_uri: persistedImageUri,
      tok_per_sec: null,
      ttft_ms: null,
      created_at: now,
    };

    await insertMessage(userMsg);

    const history = [...get().messages, userMsg];
    set({
      messages: history,
      isGenerating: true,
      streamingText: '',
      attachedImageUri: null,
      chatError: null,
    });

    await runAssistantCompletionForHistory(
      conversationId,
      history,
      prompt,
      ragDoc,
      set,
      get
    );
  },

  regenerateLastResponse: async () => {
    if (get().isGenerating) return;
    const conversationId = get().activeConversationId;
    const currentMessages = get().messages;
    if (!conversationId || currentMessages.length === 0) return;

    const modelState = useModelStore.getState();
    if (!modelState.loadedKind || !modelState.loadedModelId) {
      set({
        chatError:
          'Carga un modelo antes de regenerar la respuesta.',
      });
      return;
    }

    let trimmedHistory = [...currentMessages];
    const lastMsg = trimmedHistory[trimmedHistory.length - 1];
    if (lastMsg && lastMsg.role === 'assistant') {
      await deleteMessageRow(lastMsg.id);
      trimmedHistory = trimmedHistory.slice(0, -1);
    }

    const lastUser = [...trimmedHistory].reverse().find((m) => m.role === 'user');
    if (!lastUser) return;

    set({
      messages: trimmedHistory,
      isGenerating: true,
      streamingText: '',
      chatError: null,
    });

    await runAssistantCompletionForHistory(
      conversationId,
      trimmedHistory,
      lastUser.content,
      get().attachedRag,
      set,
      get
    );
  },
}));
