import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import * as DocumentPicker from 'expo-document-picker';
import { useRouter } from 'expo-router';
import {
  Camera,
  Check,
  ChevronDown,
  Cpu,
  Edit3,
  FileText,
  FolderOpen,
  History,
  ImagePlus,
  Paperclip,
  Plus,
  QrCode,
  RefreshCw,
  Send,
  Server,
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
import type { RemoteProviderId } from '../../src/engine/types';
import type { ConversationRow, MessageRow } from '../../src/services/database';
import { useChatStore } from '../../src/store/useChatStore';
import { useModelStore } from '../../src/store/useModelStore';
import { useSettingsStore } from '../../src/store/useSettingsStore';
import { formatBytes } from '../../src/utils/ramEstimator';

const REMOTE_PROVIDER_IDS: RemoteProviderId[] = [
  'openai',
  'gemini',
  'deepseek',
  'millm-lan',
  'custom',
];

const NEAR_BOTTOM_THRESHOLD_PX = 120;
const SCROLL_THROTTLE_MS = 120;

export default function ChatScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const listRef = useRef<FlatList<MessageRow>>(null);
  const cameraRef = useRef<CameraView>(null);
  const isNearBottomRef = useRef(true);
  const lastScrollAtRef = useRef(0);
  const pendingScrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isGeneratingRef = useRef(false);
  const [cameraPerm, requestCameraPerm] = useCameraPermissions();

  const [inputText, setInputText] = useState('');
  const [historyOpen, setHistoryOpen] = useState(false);
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [visionSheetOpen, setVisionSheetOpen] = useState(false);
  const [cameraCaptureOpen, setCameraCaptureOpen] = useState(false);
  const [cameraFacing, setCameraFacing] = useState<'back' | 'front'>('back');
  const [capturingPhoto, setCapturingPhoto] = useState(false);
  const [editingConvId, setEditingConvId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');

  const conversations = useChatStore((s) => s.conversations);
  const activeConversationId = useChatStore((s) => s.activeConversationId);
  const messages = useChatStore((s) => s.messages);
  const isGenerating = useChatStore((s) => s.isGenerating);
  const streamingText = useChatStore((s) => s.streamingText);
  const attachedRag = useChatStore((s) => s.attachedRag);
  const attachedImageUri = useChatStore((s) => s.attachedImageUri);
  const chatError = useChatStore((s) => s.chatError);
  const sendMessage = useChatStore((s) => s.sendMessage);
  const regenerateLastResponse = useChatStore((s) => s.regenerateLastResponse);
  const stopGeneration = useChatStore((s) => s.stopGeneration);
  const startNewConversation = useChatStore((s) => s.startNewConversation);
  const selectConversation = useChatStore((s) => s.selectConversation);
  const renameConversation = useChatStore((s) => s.renameConversation);
  const deleteConversation = useChatStore((s) => s.deleteConversation);
  const setAttachedRag = useChatStore((s) => s.setAttachedRag);
  const setAttachedImageUri = useChatStore((s) => s.setAttachedImageUri);
  const clearError = useChatStore((s) => s.clearError);

  isGeneratingRef.current = isGenerating;

  useEffect(() => {
    return () => {
      if (pendingScrollTimerRef.current) {
        clearTimeout(pendingScrollTimerRef.current);
        pendingScrollTimerRef.current = null;
      }
    };
  }, []);

  const handleListScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { layoutMeasurement, contentOffset, contentSize } = event.nativeEvent;
    const distanceFromBottom =
      contentSize.height - (contentOffset.y + layoutMeasurement.height);
    isNearBottomRef.current = distanceFromBottom <= NEAR_BOTTOM_THRESHOLD_PX;
  }, []);

  const scheduleScrollToEnd = useCallback(() => {
    if (!isNearBottomRef.current) return;
    const now = Date.now();
    const elapsed = now - lastScrollAtRef.current;

    if (elapsed >= SCROLL_THROTTLE_MS) {
      if (pendingScrollTimerRef.current) {
        clearTimeout(pendingScrollTimerRef.current);
        pendingScrollTimerRef.current = null;
      }
      lastScrollAtRef.current = now;
      listRef.current?.scrollToEnd({ animated: !isGeneratingRef.current });
      return;
    }

    if (!pendingScrollTimerRef.current) {
      pendingScrollTimerRef.current = setTimeout(() => {
        pendingScrollTimerRef.current = null;
        if (!isNearBottomRef.current) return;
        lastScrollAtRef.current = Date.now();
        listRef.current?.scrollToEnd({ animated: !isGeneratingRef.current });
      }, SCROLL_THROTTLE_MS - elapsed);
    }
  }, []);

  const handleRegenerate = useCallback(() => {
    isNearBottomRef.current = true;
    void regenerateLastResponse();
  }, [regenerateLastResponse]);

  const models = useModelStore((s) => s.models);
  const loadedModelId = useModelStore((s) => s.loadedModelId);
  const loadedKind = useModelStore((s) => s.loadedKind);
  const loadedLabel = useModelStore((s) => s.loadedLabel);
  const isMultimodal = useModelStore((s) => s.isMultimodal);
  const isLoadingModel = useModelStore((s) => s.isLoadingModel);
  const loadLocalModel = useModelStore((s) => s.loadLocalModel);
  const unloadLocalModel = useModelStore((s) => s.unloadLocalModel);
  const activateRemoteModel = useModelStore((s) => s.activateRemoteModel);

  const profiles = useSettingsStore((s) => s.profiles);
  const activeProfileId = useSettingsStore((s) => s.activeProfileId);
  const remoteProviders = useSettingsStore((s) => s.remoteProviders);
  const providerKeyConfigured = useSettingsStore((s) => s.providerKeyConfigured);

  const activeProfile = useMemo(
    () => profiles.find((p) => p.id === activeProfileId) ?? null,
    [profiles, activeProfileId]
  );

  const lastAssistantMessageId = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i].role === 'assistant') return messages[i].id;
    }
    return null;
  }, [messages]);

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

  const handleOpenVisionOptions = () => {
    if (!isMultimodal) {
      Alert.alert(
        'Modelo sin visión (mmproj)',
        'El modelo activo no tiene proyector mmproj ni soporte multimodal. Vincula un mmproj en la pestaña Modelos o usa un modelo VL de Explorar.'
      );
      return;
    }
    setVisionSheetOpen(true);
  };

  const handlePickImageFromFiles = async () => {
    setVisionSheetOpen(false);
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

  const handleOpenCameraCapture = async () => {
    setVisionSheetOpen(false);
    if (!cameraPerm?.granted) {
      const granted = await requestCameraPerm();
      if (!granted.granted) {
        Alert.alert(
          'Permiso de cámara denegado',
          'Habilita el permiso de cámara para tomar fotos directamente en el chat multimodal.'
        );
        return;
      }
    }
    setCameraCaptureOpen(true);
  };

  const handleTakePhoto = async () => {
    if (!cameraRef.current || capturingPhoto) return;
    setCapturingPhoto(true);
    try {
      const photo = await cameraRef.current.takePictureAsync({
        quality: 0.74,
      });
      if (photo?.uri) {
        setAttachedImageUri(photo.uri);
        setCameraCaptureOpen(false);
      }
    } catch (err) {
      Alert.alert(
        'No se pudo capturar la foto',
        err instanceof Error ? err.message : 'Error accediendo a la cámara.'
      );
    } finally {
      setCapturingPhoto(false);
    }
  };

  const handleSend = () => {
    if (!inputText.trim() || isGenerating) return;
    if (!loadedKind || !loadedModelId) {
      setModelPickerOpen(true);
      return;
    }
    const text = inputText;
    isNearBottomRef.current = true;
    setInputText('');
    void sendMessage(text);
  };

  const handleBeginRename = (conv: ConversationRow) => {
    setEditingConvId(conv.id);
    setEditingTitle(conv.title);
  };

  const handleSaveRename = async () => {
    if (!editingConvId) return;
    await renameConversation(editingConvId, editingTitle);
    setEditingConvId(null);
    setEditingTitle('');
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
          onPress={() => setModelPickerOpen(true)}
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
            className="mr-1 shrink text-xs font-semibold"
            style={{ color: COLORS.textPrimary }}
          >
            {loadedLabel ?? 'Sin modelo cargado · Elegir'}
          </Text>
          <ChevronDown size={13} color={COLORS.textSecondary} />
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
                params:
                  loadedKind === 'local' && loadedModelId
                    ? { modelId: loadedModelId }
                    : undefined,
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
            Ejecución privada GGUF con llama.rn, RAG de archivos offline, cámara/galería multimodal
            mmproj y sincronización directa con MiLLM Studio &amp; Colab Live.
          </Text>

          <View className="mt-6 w-full gap-2.5">
            {models.length > 0 ? (
              <Pressable
                onPress={() => setModelPickerOpen(true)}
                className="flex-row items-center justify-center rounded-xl py-3"
                style={{ backgroundColor: COLORS.accentCyan }}
              >
                <Cpu size={16} color={COLORS.bgPrimary} />
                <Text className="ml-2 text-sm font-bold" style={{ color: COLORS.bgPrimary }}>
                  Elegir modelo instalado ({models.length})
                </Text>
              </Pressable>
            ) : (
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
            )}

            <Pressable
              onPress={() => router.push('/(tabs)/models')}
              className="flex-row items-center justify-center rounded-xl py-3"
              style={{
                backgroundColor: COLORS.bgSurface,
                borderWidth: 1,
                borderColor: COLORS.borderSubtle,
              }}
            >
              <FolderOpen size={16} color={COLORS.textPrimary} />
              <Text className="ml-2 text-sm font-semibold" style={{ color: COLORS.textPrimary }}>
                Biblioteca / Importar GGUF local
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
          onScroll={handleListScroll}
          scrollEventThrottle={100}
          onContentSizeChange={scheduleScrollToEnd}
          renderItem={({ item }) => (
            <MessageBubble
              role={item.role}
              content={item.content}
              imageUri={item.image_uri}
              tokPerSec={item.tok_per_sec}
              ttftMs={item.ttft_ms}
              onRegenerate={
                !isGenerating && item.id === lastAssistantMessageId
                  ? handleRegenerate
                  : undefined
              }
            />
          )}
          ListFooterComponent={
            isGenerating ? (
              <MessageBubble role="assistant" content={streamingText} isStreaming />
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
                Imagen lista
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
          onPress={handleOpenVisionOptions}
          className="mb-1 mr-2 rounded-xl p-2.5"
          style={{
            backgroundColor: COLORS.bgSurface,
            opacity: isMultimodal ? 1 : 0.45,
          }}
          accessibilityLabel="Cámara o galería multimodal"
        >
          <Camera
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

      {/* Quick Model Switcher Modal (SPEC §11.5) */}
      <Modal
        visible={modelPickerOpen}
        animationType="slide"
        transparent
        onRequestClose={() => setModelPickerOpen(false)}
      >
        <View className="flex-1 justify-end" style={{ backgroundColor: 'rgba(0,0,0,0.72)' }}>
          <View
            className="max-h-[78%] rounded-t-3xl p-4"
            style={{
              backgroundColor: COLORS.bgSurface,
              paddingBottom: Math.max(20, insets.bottom + 12),
            }}
          >
            <View className="mb-3 flex-row items-center justify-between">
              <Text className="text-base font-bold" style={{ color: COLORS.textPrimary }}>
                Selector de Modelo Activo
              </Text>
              <Pressable onPress={() => setModelPickerOpen(false)} className="p-1">
                <X size={20} color={COLORS.textSecondary} />
              </Pressable>
            </View>

            <ScrollView showsVerticalScrollIndicator={false}>
              {loadedKind === 'local' && loadedModelId ? (
                <Pressable
                  onPress={async () => {
                    if (isGenerating) await stopGeneration();
                    await unloadLocalModel();
                  }}
                  disabled={isLoadingModel}
                  className="mb-3 flex-row items-center justify-center rounded-xl py-2.5"
                  style={{
                    backgroundColor: 'rgba(239, 68, 68, 0.14)',
                    borderWidth: 1,
                    borderColor: 'rgba(239, 68, 68, 0.4)',
                  }}
                >
                  <Square size={13} color={COLORS.statusRed} />
                  <Text className="ml-2 text-xs font-bold" style={{ color: COLORS.statusRed }}>
                    Descargar modelo actual de RAM
                  </Text>
                </Pressable>
              ) : null}

              <Text
                className="mb-2 text-[11px] font-bold uppercase tracking-wider"
                style={{ color: COLORS.textSecondary }}
              >
                Modelos GGUF Locales ({models.length})
              </Text>

              {models.length === 0 ? (
                <Text className="mb-3 text-xs" style={{ color: COLORS.textSecondary }}>
                  No hay modelos .gguf instalados todavía.
                </Text>
              ) : (
                models.map((m) => {
                  const active = loadedKind === 'local' && loadedModelId === m.id;
                  return (
                    <Pressable
                      key={m.id}
                      disabled={isLoadingModel}
                      onPress={async () => {
                        if (active) {
                          setModelPickerOpen(false);
                          return;
                        }
                        try {
                          if (isGenerating) await stopGeneration();
                          await loadLocalModel(m.id);
                          setModelPickerOpen(false);
                        } catch (err) {
                          Alert.alert(
                            'Error cargando modelo',
                            err instanceof Error ? err.message : 'No se pudo montar en RAM.'
                          );
                        }
                      }}
                      className="mb-2 flex-row items-center justify-between rounded-xl p-3"
                      style={{
                        backgroundColor: COLORS.bgPrimary,
                        borderWidth: 1,
                        borderColor: active ? COLORS.accentCyan : COLORS.borderSubtle,
                      }}
                    >
                      <View className="flex-1 pr-2">
                        <Text
                          numberOfLines={1}
                          className="text-xs font-bold"
                          style={{ color: COLORS.textPrimary }}
                        >
                          {m.name}
                        </Text>
                        <Text className="mt-0.5 text-[11px] font-mono" style={{ color: COLORS.textSecondary }}>
                          {m.quant ?? 'GGUF'} · {formatBytes(m.size_bytes)}
                          {m.mmproj_path ? ' · Visión VL' : ''}
                        </Text>
                      </View>
                      {isLoadingModel ? (
                        <ActivityIndicator size="small" color={COLORS.accentCyan} />
                      ) : active ? (
                        <Text className="text-[11px] font-bold" style={{ color: COLORS.accentCyan }}>
                          EN RAM
                        </Text>
                      ) : (
                        <Text className="text-xs font-semibold" style={{ color: COLORS.accentCyan }}>
                          Cargar
                        </Text>
                      )}
                    </Pressable>
                  );
                })
              )}

              <Text
                className="mt-2 mb-2 text-[11px] font-bold uppercase tracking-wider"
                style={{ color: COLORS.textSecondary }}
              >
                APIs Remotas (BYOK) &amp; millm.exe LAN
              </Text>

              {REMOTE_PROVIDER_IDS.map((pid) => {
                const cfg = remoteProviders[pid];
                const hasKey = providerKeyConfigured[pid];
                const expectedRemoteId = `remote:${pid}:${cfg.modelName}`;
                const active = loadedKind === 'remote' && loadedModelId === expectedRemoteId;
                return (
                  <Pressable
                    key={pid}
                    onPress={async () => {
                      if (!hasKey && cfg.requiresApiKey) {
                        setModelPickerOpen(false);
                        router.push('/(tabs)/lab');
                        return;
                      }
                      if (isGenerating) await stopGeneration();
                      await activateRemoteModel(pid);
                      setModelPickerOpen(false);
                    }}
                    className="mb-2 flex-row items-center justify-between rounded-xl p-3"
                    style={{
                      backgroundColor: COLORS.bgPrimary,
                      borderWidth: 1,
                      borderColor: active ? COLORS.accentOrange : COLORS.borderSubtle,
                    }}
                  >
                    <View className="flex-1 flex-row items-center pr-2">
                      <Server size={14} color={COLORS.accentOrange} />
                      <View className="ml-2.5 flex-1">
                        <Text className="text-xs font-bold" style={{ color: COLORS.textPrimary }}>
                          {cfg.label}
                        </Text>
                        <Text className="text-[11px] font-mono" style={{ color: COLORS.textSecondary }}>
                          {cfg.modelName}
                        </Text>
                      </View>
                    </View>
                    <Text
                      className="text-[11px] font-bold"
                      style={{
                        color: active
                          ? COLORS.accentOrange
                          : hasKey
                            ? COLORS.statusGreen
                            : COLORS.textSecondary,
                      }}
                    >
                      {active ? 'ACTIVA' : hasKey ? 'Usar' : 'Configurar →'}
                    </Text>
                  </Pressable>
                );
              })}

              <View className="mt-2 flex-row gap-2">
                <Pressable
                  onPress={() => {
                    setModelPickerOpen(false);
                    router.push('/(tabs)/models');
                  }}
                  className="flex-1 items-center rounded-xl py-2.5"
                  style={{ backgroundColor: COLORS.bgElevated }}
                >
                  <Text className="text-xs font-bold" style={{ color: COLORS.textPrimary }}>
                    Abrir Biblioteca
                  </Text>
                </Pressable>
                <Pressable
                  onPress={() => {
                    setModelPickerOpen(false);
                    router.push('/(tabs)/explore');
                  }}
                  className="flex-1 items-center rounded-xl py-2.5"
                  style={{ backgroundColor: COLORS.accentCyan }}
                >
                  <Text className="text-xs font-bold" style={{ color: COLORS.bgPrimary }}>
                    Descargar del Hub
                  </Text>
                </Pressable>
              </View>
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* Multimodal Vision Picker Sheet (Camera vs Gallery - SPEC §4 Rule 3) */}
      <Modal
        visible={visionSheetOpen}
        animationType="fade"
        transparent
        onRequestClose={() => setVisionSheetOpen(false)}
      >
        <View className="flex-1 justify-end" style={{ backgroundColor: 'rgba(0,0,0,0.72)' }}>
          <View
            className="rounded-t-3xl p-4"
            style={{
              backgroundColor: COLORS.bgSurface,
              paddingBottom: Math.max(22, insets.bottom + 12),
            }}
          >
            <View className="mb-3 flex-row items-center justify-between">
              <Text className="text-sm font-bold" style={{ color: COLORS.textPrimary }}>
                Entrada Multimodal (Visión)
              </Text>
              <Pressable onPress={() => setVisionSheetOpen(false)} className="p-1">
                <X size={18} color={COLORS.textSecondary} />
              </Pressable>
            </View>

            <View className="gap-2.5">
              <Pressable
                onPress={() => void handleOpenCameraCapture()}
                className="flex-row items-center rounded-xl p-3.5"
                style={{
                  backgroundColor: COLORS.bgPrimary,
                  borderWidth: 1,
                  borderColor: 'rgba(255, 107, 43, 0.45)',
                }}
              >
                <Camera size={18} color={COLORS.accentOrange} />
                <View className="ml-3 flex-1">
                  <Text className="text-xs font-bold" style={{ color: COLORS.textPrimary }}>
                    Tomar foto con Cámara
                  </Text>
                  <Text className="text-[11px]" style={{ color: COLORS.textSecondary }}>
                    Captura directa para analizar objetos, pantallas o documentos.
                  </Text>
                </View>
              </Pressable>

              <Pressable
                onPress={() => void handlePickImageFromFiles()}
                className="flex-row items-center rounded-xl p-3.5"
                style={{
                  backgroundColor: COLORS.bgPrimary,
                  borderWidth: 1,
                  borderColor: COLORS.borderSubtle,
                }}
              >
                <ImagePlus size={18} color={COLORS.accentCyan} />
                <View className="ml-3 flex-1">
                  <Text className="text-xs font-bold" style={{ color: COLORS.textPrimary }}>
                    Elegir de Galería o Archivos
                  </Text>
                  <Text className="text-[11px]" style={{ color: COLORS.textSecondary }}>
                    Selecciona una captura o imagen existente en tu teléfono.
                  </Text>
                </View>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      {/* Fullscreen Camera Capture Modal */}
      <Modal
        visible={cameraCaptureOpen}
        animationType="slide"
        onRequestClose={() => setCameraCaptureOpen(false)}
      >
        <View
          className="flex-1"
          style={{
            backgroundColor: COLORS.bgPrimary,
            paddingTop: insets.top,
            paddingBottom: Math.max(16, insets.bottom),
          }}
        >
          <View className="flex-row items-center justify-between px-4 py-3">
            <Text className="text-sm font-bold" style={{ color: COLORS.textPrimary }}>
              Capturar imagen para Visión
            </Text>
            <Pressable
              onPress={() => setCameraCaptureOpen(false)}
              className="rounded-xl p-2"
              style={{ backgroundColor: COLORS.bgSurface }}
            >
              <X size={18} color={COLORS.textPrimary} />
            </Pressable>
          </View>

          <View className="mx-3 flex-1 overflow-hidden rounded-2xl">
            <CameraView ref={cameraRef} style={{ flex: 1 }} facing={cameraFacing} />
          </View>

          <View className="mt-4 flex-row items-center justify-around px-6 pb-2">
            <Pressable
              onPress={() => setCameraFacing((f) => (f === 'back' ? 'front' : 'back'))}
              className="rounded-full p-3.5"
              style={{ backgroundColor: COLORS.bgSurface }}
              accessibilityLabel="Cambiar cámara frontal o trasera"
            >
              <RefreshCw size={20} color={COLORS.textPrimary} />
            </Pressable>

            <Pressable
              onPress={() => void handleTakePhoto()}
              disabled={capturingPhoto}
              className="h-16 w-16 items-center justify-center rounded-full"
              style={{
                backgroundColor: COLORS.accentOrange,
                borderWidth: 3,
                borderColor: COLORS.textPrimary,
              }}
              accessibilityLabel="Tomar foto"
            >
              {capturingPhoto ? (
                <ActivityIndicator size="small" color={COLORS.bgPrimary} />
              ) : (
                <Camera size={24} color={COLORS.bgPrimary} />
              )}
            </Pressable>

            <View className="w-11" />
          </View>
        </View>
      </Modal>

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
                const isEditing = editingConvId === item.id;
                return (
                  <View
                    className="mb-2 flex-row items-center justify-between rounded-xl px-3 py-2.5"
                    style={{
                      backgroundColor: isActive ? COLORS.bgElevated : COLORS.bgPrimary,
                      borderWidth: 1,
                      borderColor: isActive ? COLORS.accentCyan : COLORS.borderSubtle,
                    }}
                  >
                    {isEditing ? (
                      <View className="flex-1 flex-row items-center gap-2 pr-1">
                        <TextInput
                          value={editingTitle}
                          onChangeText={setEditingTitle}
                          autoFocus
                          onSubmitEditing={() => void handleSaveRename()}
                          className="flex-1 rounded-lg px-2.5 py-1 text-xs"
                          style={{
                            backgroundColor: COLORS.bgSurface,
                            color: COLORS.textPrimary,
                          }}
                        />
                        <Pressable
                          onPress={() => void handleSaveRename()}
                          className="p-1.5"
                          accessibilityLabel="Guardar título"
                        >
                          <Check size={15} color={COLORS.statusGreen} />
                        </Pressable>
                      </View>
                    ) : (
                      <Pressable
                        className="flex-1 pr-2"
                        onPress={() => {
                          isNearBottomRef.current = true;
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
                    )}

                    <View className="flex-row items-center">
                      {!isEditing ? (
                        <Pressable
                          onPress={() => handleBeginRename(item)}
                          className="p-1.5"
                          accessibilityLabel="Renombrar conversación"
                        >
                          <Edit3 size={14} color={COLORS.textSecondary} />
                        </Pressable>
                      ) : null}
                      <Pressable
                        onPress={() => void deleteConversation(item.id)}
                        className="p-1.5"
                        accessibilityLabel="Eliminar conversación"
                      >
                        <Trash2 size={15} color={COLORS.statusRed} />
                      </Pressable>
                    </View>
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
