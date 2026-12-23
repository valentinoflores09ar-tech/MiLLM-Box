import { create } from 'zustand';
import { localLlamaEngine } from '../engine/localLlama';
import { buildRagSystemContext, type RagDocumentAttachment } from '../engine/ragParser';
import { remoteApiEngine } from '../engine/remoteApi';
import type { ChatMessageInput, InferenceEngine } from '../engine/types';
import {
  deleteConversationRow,
  insertMessage,
  listConversations,
  listMessages,
  upsertConversation,
  type ConversationRow,
  type MessageRow,
} from '../services/database';
import { useModelStore } from './useModelStore';
import { useSettingsStore } from './useSettingsStore';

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
  deleteConversation: (id: string) => Promise<void>;
  setAttachedRag: (doc: RagDocumentAttachment | null) => void;
  setAttachedImageUri: (uri: string | null) => void;
  clearError: () => void;
  sendMessage: (rawPrompt: string) => Promise<void>;
  stopGeneration: () => Promise<void>;
}

let activeAbortController: AbortController | null = null;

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
          'No hay modelo activo. Carga un .gguf en la pestaña Modelos o activa una API BYOK en Lab.',
      });
      return;
    }

    const engine: InferenceEngine =
      modelState.loadedKind === 'local' ? localLlamaEngine : remoteApiEngine;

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

    const imageUri = get().attachedImageUri;
    const ragDoc = get().attachedRag;

    const userMsg: MessageRow = {
      id: `msg-${now}-u`,
      conversation_id: conversationId,
      role: 'user',
      content: prompt,
      image_uri: imageUri,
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

    // Assemble prompt messages: active profile system prompt + optional local RAG chunks + recent turns
    const activeProfile = settingsState.profiles.find(
      (p) => p.id === settingsState.activeProfileId
    );
    const systemSections: string[] = [];
    if (activeProfile?.system_prompt) {
      systemSections.push(activeProfile.system_prompt);
    }
    if (ragDoc) {
      systemSections.push(buildRagSystemContext(ragDoc, prompt, 3));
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

    try {
      const stats = await engine.streamChat(
        payloadMessages,
        settingsState.generationParams,
        (token) => {
          accumulated += token;
          if (get().activeConversationId === conversationId) {
            set({ streamingText: accumulated });
          }
        },
        controller.signal
      );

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
      activeAbortController = null;
    }
  },
}));
