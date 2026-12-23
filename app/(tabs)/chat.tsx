import React, { useMemo, useRef, useState } from 'react';
import {
  Alert,
  FlatList,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  Text,
  TextInput,
  View,
} from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import { useRouter } from 'expo-router';
import {
  Cpu,
  FileText,
  History,
  ImagePlus,
  Paperclip,
  Plus,
  QrCode,
  Send,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  X,
} from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MessageBubble } from '../../src/components/MessageBubble';
import { COLORS } from '../../src/constants/theme';
import { loadRagDocument } from '../../src/engine/ragParser';
import type { MessageRow } from '../../src/services/database';
import { useChatStore } from '../../src/store/useChatStore';
import { useModelStore } from '../../src/store/useModelStore';
import { useSettingsStore } from '../../src/store/useSettingsStore';

export default function ChatScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const listRef = useRef<FlatList<MessageRow>>(null);

  const [inputText, setInputText] = useState('');
  const [historyOpen, setHistoryOpen] = useState(false);

  const conversations = useChatStore((s) => s.conversations);
  const activeConversationId = useChatStore((s) => s.activeConversationId);
  const messages = useChatStore((s) => s.messages);
  const isGenerating = useChatStore((s) => s.isGenerating);
  const streamingText = useChatStore((s) => s.streamingText);
  const attachedRag = useChatStore((s) => s.attachedRag);
  const attachedImageUri = useChatStore((s) => s.attachedImageUri);
  const chatError = useChatStore((s) => s.chatError);
  const sendMessage = useChatStore((s) => s.sendMessage);
  const stopGeneration = useChatStore((s) => s.stopGeneration);
  const startNewConversation = useChatStore((s) => s.startNewConversation);
  const selectConversation = useChatStore((s) => s.selectConversation);
  const deleteConversation = useChatStore((s) => s.deleteConversation);
  const setAttachedRag = useChatStore((s) => s.setAttachedRag);
  const setAttachedImageUri = useChatStore((s) => s.setAttachedImageUri);
  const clearError = useChatStore((s) => s.clearError);

  const loadedModelId = useModelStore((s) => s.loadedModelId);
  const loadedKind = useModelStore((s) => s.loadedKind);
  const loadedLabel = useModelStore((s) => s.loadedLabel);
  const isMultimodal = useModelStore((s) => s.isMultimodal);

  const profiles = useSettingsStore((s) => s.profiles);
  const activeProfileId = useSettingsStore((s) => s.activeProfileId);

  const activeProfile = useMemo(
    () => profiles.find((p) => p.id === activeProfileId) ?? null,
    [profiles, activeProfileId]
  );

  const handleAttachRag = async () => {
    try {
      const picked = await DocumentPicker.getDocumentAsync({
        type: ['text/*', 'application/json', '*/*'],
        copyToCacheDirectory: true,
        multiple: false,
      });
      if (picked.canceled || !picked.assets[0]) return;
      const asset = picked.assets[0];
      const doc = await loadRagDocument(asset.uri, asset.name);
      setAttachedRag(doc);
    } catch (err) {
      Alert.alert(
        'Error adjuntando archivo RAG',
        err instanceof Error ? err.message : 'No se pudo leer el archivo.'
      );
    }
  };

  const handleAttachImage = async () => {
    if (!isMultimodal) {
      Alert.alert(
        'Modelo sin visión (mmproj)',
        'El modelo activo no tiene proyector mmproj ni soporte multimodal. Vincula un mmproj en la pestaña Modelos o usa un modelo VL de Explorar.'
      );
      return;
    }
    try {
      const picked = await DocumentPicker.getDocumentAsync({
        type: 'image/*',
        copyToCacheDirectory: true,
        multiple: false,
      });
      if (picked.canceled || !picked.assets[0]) return;
      setAttachedImageUri(picked.assets[0].uri);
    } catch (err) {
      Alert.alert(
        'Error seleccionando imagen',
        err instanceof Error ? err.message : 'No se pudo cargar la imagen.'
      );
    }
  };

  const handleSend = () => {
    if (!inputText.trim() || isGenerating) return;
    const text = inputText;
    if (loadedKind && loadedModelId) {
      setInputText('');
    }
    void sendMessage(text);
  };

  const indicatorColor =
    loadedKind === 'local'
      ? COLORS.accentCyan
      : loadedKind === 'remote'
        ? COLORS.accentOrange
        : COLORS.textSecondary;

  return (
    <KeyboardAvoidingView
      className="flex-1"
      style={{ backgroundColor: COLORS.bgPrimary, paddingTop: insets.top }}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
    >
      {/* Top Bar */}
      <View
        className="flex-row items-center justify-between border-b px-3 py-2.5"
        style={{ borderBottomColor: COLORS.bgElevated, backgroundColor: COLORS.bgPrimary }}
      >
        <Pressable
          onPress={() => setHistoryOpen(true)}
          className="rounded-xl p-2"
          style={{ backgroundColor: COLORS.bgSurface }}
          accessibilityLabel="Historial de chats"
        >
          <History size={18} color={COLORS.textPrimary} />
        </Pressable>

        <Pressable
          onPress={() => router.push('/(tabs)/models')}
          className="mx-2 flex-1 flex-row items-center justify-center rounded-full px-3 py-1.5"
          style={{
            backgroundColor: COLORS.bgSurface,
            borderWidth: 1,
            borderColor: COLORS.borderSubtle,
          }}
        >
          <View
            className="mr-2 h-2 w-2 rounded-full"
            style={{ backgroundColor: indicatorColor }}
          />
          <Text
            numberOfLines={1}
            className="text-xs font-semibold"
            style={{ color: COLORS.textPrimary }}
          >
            {loadedLabel ?? 'Sin modelo cargado · Toca para elegir'}
          </Text>
        </Pressable>

        <View className="flex-row items-center gap-1.5">
          <Pressable
            onPress={() => startNewConversation()}
            className="rounded-xl p-2"
            style={{ backgroundColor: COLORS.bgSurface }}
            accessibilityLabel="Nuevo chat"
          >
            <Plus size={18} color={COLORS.accentCyan} />
          </Pressable>
          <Pressable
            onPress={() =>
              router.push({
                pathname: '/modal/model-settings',
                params: loadedModelId ? { modelId: loadedModelId } : undefined,
              })
            }
            className="rounded-xl p-2"
            style={{ backgroundColor: COLORS.bgSurface }}
            accessibilityLabel="Parámetros del modelo"
          >
            <SlidersHorizontal size={18} color={COLORS.textPrimary} />
          </Pressable>
        </View>
      </View>

      {/* Active Profile & Mode Strip */}
      <View
        className="flex-row items-center justify-between px-4 py-1.5"
        style={{ backgroundColor: COLORS.bgSurface }}
      >
        <Pressable
          onPress={() => router.push('/(tabs)/lab')}
          className="flex-row items-center"
        >
          <Sparkles size={12} color={COLORS.accentOrange} />
          <Text className="ml-1.5 text-xs" style={{ color: COLORS.textSecondary }}>
            Perfil:{' '}
            <Text style={{ color: COLORS.textPrimary, fontWeight: '600' }}>
              {activeProfile?.name ?? 'Predeterminado'}
            </Text>
          </Text>
        </Pressable>
        <Text className="text-[11px] font-mono" style={{ color: indicatorColor }}>
          {loadedKind === 'local'
            ? isMultimodal
              ? 'LOCAL · VL'
              : 'LOCAL GGUF'
            : loadedKind === 'remote'
              ? 'API REMOTA'
              : 'OFFLINE'}
        </Text>
      </View>

      {/* Error banner */}
      {chatError ? (
        <View
          className="mx-3 mt-2 flex-row items-center justify-between rounded-xl px-3 py-2"
          style={{
            backgroundColor: 'rgba(239, 68, 68, 0.16)',
            borderWidth: 1,
            borderColor: 'rgba(239, 68, 68, 0.35)',
          }}
        >
          <Text className="flex-1 pr-2 text-xs" style={{ color: COLORS.statusRed }}>
            {chatError}
          </Text>
          <Pressable onPress={clearError}>
            <X size={15} color={COLORS.statusRed} />
          </Pressable>
        </View>
      ) : null}

      {/* Messages Feed */}
      {messages.length === 0 && !isGenerating ? (
        <View className="flex-1 items-center justify-center px-6">
          <View
            className="mb-4 h-14 w-14 items-center justify-center rounded-2xl"
            style={{
              backgroundColor: COLORS.bgSurface,
              borderWidth: 1,
              borderColor: COLORS.borderSubtle,
            }}
          >
            <Cpu size={28} color={COLORS.accentCyan} />
          </View>
          <Text className="text-lg font-bold" style={{ color: COLORS.textPrimary }}>
            MiLLM-Box Local
          </Text>
          <Text
            className="mt-1.5 text-center text-xs leading-5"
            style={{ color: COLORS.textSecondary }}
          >
            Ejecución privada GGUF con llama.rn, RAG de archivos offline, visión mmproj y
            sincronización directa con MiLLM Studio &amp; Colab Live.
          </Text>

          <View className="mt-6 w-full gap-2.5">
            <Pressable
              onPress={() => router.push('/(tabs)/explore')}
              className="flex-row items-center justify-center rounded-xl py-3"
              style={{ backgroundColor: COLORS.accentCyan }}
            >
              <Sparkles size={16} color={COLORS.bgPrimary} />
              <Text className="ml-2 text-sm font-bold" style={{ color: COLORS.bgPrimary }}>
                Explorar y descargar modelos (Hub)
              </Text>
            </Pressable>

            <Pressable
              onPress={() => router.push('/(tabs)/models')}
              className="flex-row items-center justify-center rounded-xl py-3"
              style={{
                backgroundColor: COLORS.bgSurface,
                borderWidth: 1,
                borderColor: COLORS.borderSubtle,
              }}
            >
              <Cpu size={16} color={COLORS.textPrimary} />
              <Text className="ml-2 text-sm font-semibold" style={{ color: COLORS.textPrimary }}>
                Cargar / Importar GGUF local
              </Text>
            </Pressable>

            <Pressable
              onPress={() => router.push('/modal/colab-import')}
              className="flex-row items-center justify-center rounded-xl py-3"
              style={{
                backgroundColor: COLORS.bgSurface,
                borderWidth: 1,
                borderColor: 'rgba(255, 107, 43, 0.45)',
              }}
            >
              <QrCode size={16} color={COLORS.accentOrange} />
              <Text className="ml-2 text-sm font-semibold" style={{ color: COLORS.accentOrange }}>
                Escanear Colab Live QR
              </Text>
            </Pressable>
          </View>
        </View>
      ) : (
        <FlatList
          ref={listRef}
          data={messages}
          keyExtractor={(item) => item.id}
          contentContainerStyle={{ padding: 14, paddingBottom: 24 }}
          onContentSizeChange={() => listRef.current?.scrollToEnd({ animated: true })}
          renderItem={({ item }) => (
            <MessageBubble
              role={item.role}
              content={item.content}
              imageUri={item.image_uri}
              tokPerSec={item.tok_per_sec}
              ttftMs={item.ttft_ms}
            />
          )}
          ListFooterComponent={
            isGenerating ? (
              <MessageBubble
                role="assistant"
                content={streamingText}
                isStreaming
              />
            ) : null
          }
        />
      )}

      {/* Attached RAG / Vision chips */}
      {attachedRag || attachedImageUri ? (
        <View className="flex-row flex-wrap gap-2 px-3 pb-2">
          {attachedRag ? (
            <View
              className="flex-row items-center rounded-full px-3 py-1"
              style={{
                backgroundColor: COLORS.bgSurface,
                borderWidth: 1,
                borderColor: 'rgba(0, 229, 255, 0.35)',
              }}
            >
              <FileText size={13} color={COLORS.accentCyan} />
              <Text className="mx-1.5 text-xs" style={{ color: COLORS.textPrimary }}>
                {attachedRag.name} ({attachedRag.chunks.length} chunks)
              </Text>
              <Pressable onPress={() => setAttachedRag(null)}>
                <X size={13} color={COLORS.textSecondary} />
              </Pressable>
            </View>
          ) : null}

          {attachedImageUri ? (
            <View
              className="flex-row items-center rounded-full px-3 py-1"
              style={{
                backgroundColor: COLORS.bgSurface,
                borderWidth: 1,
                borderColor: 'rgba(255, 107, 43, 0.4)',
              }}
            >
              <ImagePlus size={13} color={COLORS.accentOrange} />
              <Text className="mx-1.5 text-xs" style={{ color: COLORS.textPrimary }}>
                Imagen adjunta
              </Text>
              <Pressable onPress={() => setAttachedImageUri(null)}>
                <X size={13} color={COLORS.textSecondary} />
              </Pressable>
            </View>
          ) : null}
        </View>
      ) : null}

      {/* Input Composer */}
      <View
        className="flex-row items-end border-t px-3 py-2.5"
        style={{ borderTopColor: COLORS.bgElevated, backgroundColor: COLORS.bgPrimary }}
      >
        <Pressable
          onPress={() => void handleAttachRag()}
          className="mb-1 mr-1.5 rounded-xl p-2.5"
          style={{ backgroundColor: COLORS.bgSurface }}
          accessibilityLabel="Adjuntar archivo RAG"
        >
          <Paperclip size={18} color={attachedRag ? COLORS.accentCyan : COLORS.textSecondary} />
        </Pressable>

        <Pressable
          onPress={() => void handleAttachImage()}
          className="mb-1 mr-2 rounded-xl p-2.5"
          style={{
            backgroundColor: COLORS.bgSurface,
            opacity: isMultimodal ? 1 : 0.45,
          }}
          accessibilityLabel="Adjuntar imagen multimodal"
        >
          <ImagePlus
            size={18}
            color={attachedImageUri ? COLORS.accentOrange : COLORS.textSecondary}
          />
        </Pressable>

        <TextInput
          value={inputText}
          onChangeText={setInputText}
          placeholder="Escribe tu mensaje…"
          placeholderTextColor={COLORS.textSecondary}
          multiline
          maxLength={8000}
          className="max-h-28 flex-1 rounded-2xl px-3.5 py-2.5 text-sm"
          style={{
            backgroundColor: COLORS.bgElevated,
            color: COLORS.textPrimary,
          }}
        />

        {isGenerating ? (
          <Pressable
            onPress={() => void stopGeneration()}
            className="mb-0.5 ml-2 h-10 w-10 items-center justify-center rounded-full"
            style={{ backgroundColor: COLORS.statusRed }}
            accessibilityLabel="Detener generación"
          >
            <Square size={15} color="#FFFFFF" fill="#FFFFFF" />
          </Pressable>
        ) : (
          <Pressable
            onPress={handleSend}
            disabled={!inputText.trim()}
            className="mb-0.5 ml-2 h-10 w-10 items-center justify-center rounded-full"
            style={{
              backgroundColor: inputText.trim() ? COLORS.accentCyan : COLORS.bgElevated,
            }}
            accessibilityLabel="Enviar mensaje"
          >
            <Send
              size={16}
              color={inputText.trim() ? COLORS.bgPrimary : COLORS.textSecondary}
            />
          </Pressable>
        )}
      </View>

      {/* Conversation History Modal */}
      <Modal
        visible={historyOpen}
        animationType="slide"
        transparent
        onRequestClose={() => setHistoryOpen(false)}
      >
        <View className="flex-1 justify-end" style={{ backgroundColor: 'rgba(0,0,0,0.72)' }}>
          <View
            className="max-h-[75%] rounded-t-3xl p-4"
            style={{
              backgroundColor: COLORS.bgSurface,
              paddingBottom: Math.max(20, insets.bottom + 12),
            }}
          >
            <View className="mb-3 flex-row items-center justify-between">
              <Text className="text-base font-bold" style={{ color: COLORS.textPrimary }}>
                Conversaciones
              </Text>
              <View className="flex-row items-center gap-2">
                <Pressable
                  onPress={() => {
                    startNewConversation();
                    setHistoryOpen(false);
                  }}
                  className="flex-row items-center rounded-lg px-3 py-1.5"
                  style={{ backgroundColor: COLORS.accentCyan }}
                >
                  <Plus size={14} color={COLORS.bgPrimary} />
                  <Text className="ml-1 text-xs font-bold" style={{ color: COLORS.bgPrimary }}>
                    Nueva
                  </Text>
                </Pressable>
                <Pressable onPress={() => setHistoryOpen(false)} className="p-1">
                  <X size={20} color={COLORS.textSecondary} />
                </Pressable>
              </View>
            </View>

            <FlatList
              data={conversations}
              keyExtractor={(c) => c.id}
              ListEmptyComponent={
                <Text className="py-8 text-center text-xs" style={{ color: COLORS.textSecondary }}>
                  Sin conversaciones guardadas todavía.
                </Text>
              }
              renderItem={({ item }) => {
                const isActive = item.id === activeConversationId;
                return (
                  <View
                    className="mb-2 flex-row items-center justify-between rounded-xl px-3 py-2.5"
                    style={{
                      backgroundColor: isActive ? COLORS.bgElevated : COLORS.bgPrimary,
                      borderWidth: 1,
                      borderColor: isActive ? COLORS.accentCyan : COLORS.borderSubtle,
                    }}
                  >
                    <Pressable
                      className="flex-1 pr-2"
                      onPress={() => {
                        void selectConversation(item.id);
                        setHistoryOpen(false);
                      }}
                    >
                      <Text
                        numberOfLines={1}
                        className="text-sm font-medium"
                        style={{ color: COLORS.textPrimary }}
                      >
                        {item.title}
                      </Text>
                      <Text className="mt-0.5 text-[11px]" style={{ color: COLORS.textSecondary }}>
                        {new Date(item.updated_at).toLocaleString()}
                      </Text>
                    </Pressable>
                    <Pressable
                      onPress={() => void deleteConversation(item.id)}
                      className="p-1.5"
                      accessibilityLabel="Eliminar conversación"
                    >
                      <Trash2 size={15} color={COLORS.statusRed} />
                    </Pressable>
                  </View>
                );
              }}
            />
          </View>
        </View>
      </Modal>
    </KeyboardAvoidingView>
  );
}
