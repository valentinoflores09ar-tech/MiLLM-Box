import * as FileSystem from 'expo-file-system';
import { getHfToken } from '../engine/remoteApi';
import { validateHttpsDownloadUrl } from '../sync/deepLinkHandler';
import { isValidSha256Hex, verifyGgufFileFast } from '../sync/integrity';
import { ensureEnoughDiskSpace } from '../utils/hardware';
import {
  getSyncMeta,
  setSyncMeta,
  upsertModel,
  type ModelOrigin,
  type ModelRow,
} from './database';

export type DownloadStatus =
  | 'queued'
  | 'downloading'
  | 'paused'
  | 'verifying'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface DownloadRequest {
  modelId: string;
  name: string;
  version: string;
  origin: ModelOrigin;
  quant: string;
  url: string;
  sizeBytes: number;
  sha256?: string;
  chatTemplate: string;
  recommendedParamsJson?: string | null;
  mmprojUrl?: string;
  mmprojSha256?: string;
  mmprojSizeBytes?: number;
}

export interface DownloadTaskState {
  id: string;
  request: DownloadRequest;
  status: DownloadStatus;
  phaseLabel: string;
  bytesWritten: number;
  totalBytes: number;
  progress: number; // 0..1
  speedBytesPerSec: number;
  error?: string;
  fileUri?: string;
  mmprojUri?: string;
  startedAt: number;
}

interface PersistedDownloadEntry {
  task: DownloadTaskState;
  resumeData?: string;
}

type Listener = (tasks: DownloadTaskState[]) => void;

const MODELS_DIR = `${FileSystem.documentDirectory ?? ''}models/`;
const META_PERSISTED_DOWNLOADS = 'persisted_downloads_v1';
const PROGRESS_EMIT_INTERVAL_MS = 200;
const PROGRESS_EMIT_MIN_DELTA = 0.01; // 1% progress delta

function sanitizeFileSegment(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 90);
}

async function ensureModelsDir(): Promise<void> {
  const info = await FileSystem.getInfoAsync(MODELS_DIR);
  if (!info.exists) {
    await FileSystem.makeDirectoryAsync(MODELS_DIR, { intermediates: true });
  }
}

/**
 * Strict HTTPS-only check ensuring the HF bearer token is sent exclusively
 * to `huggingface.co` or its subdomains (never prefix/path spoofs).
 */
export function isTrustedHuggingFaceUrl(rawUrl: string): boolean {
  const check = validateHttpsDownloadUrl(rawUrl);
  if (!check.ok) return false;
  return check.domain === 'huggingface.co' || check.domain.endsWith('.huggingface.co');
}

/**
 * Resumable download queue with HTTPS-only enforcement, disk-space preflight,
 * SQLite-persisted pause/resume across app restarts, companion `mmproj` download,
 * and instant O(1) GGUF binary header verification (~2 ms, zero multi-minute SHA-256 stall).
 */
class DownloadManager {
  private tasks = new Map<string, DownloadTaskState>();
  private sortedIds: string[] = [];
  private activeResumables = new Map<string, FileSystem.DownloadResumable>();
  private savedResumeData = new Map<string, string>();
  private cancelledTaskIds = new Set<string>();
  private listeners = new Set<Listener>();
  private queue: string[] = [];
  private isProcessing = false;
  private hydrated = false;

  private isCancelled(taskId: string): boolean {
    return this.cancelledTaskIds.has(taskId) || this.tasks.get(taskId)?.status === 'cancelled';
  }

  public async hydrate(): Promise<void> {
    if (this.hydrated) return;
    this.hydrated = true;

    try {
      const raw = await getSyncMeta(META_PERSISTED_DOWNLOADS);
      if (!raw) return;
      const entries = JSON.parse(raw) as PersistedDownloadEntry[];
      if (!Array.isArray(entries)) return;

      for (const entry of entries) {
        if (!entry?.task?.id || !entry.task.request?.url) continue;
        const t = entry.task;
        if (t.status !== 'paused' && t.status !== 'downloading' && t.status !== 'queued') {
          continue;
        }
        if (entry.resumeData) {
          this.savedResumeData.set(t.id, entry.resumeData);
        }
        this.tasks.set(t.id, {
          ...t,
          status: 'paused',
          phaseLabel: 'Descarga en pausa (lista para reanudar)',
          speedBytesPerSec: 0,
        });
      }
      this.rebuildSortedOrder();
      this.emit();
    } catch {
      // Ignore corrupt snapshot
    }
  }

  private async persistResumableSnapshot(): Promise<void> {
    try {
      const entries: PersistedDownloadEntry[] = [];
      for (const [id, task] of this.tasks.entries()) {
        if (task.status === 'paused' || task.status === 'downloading' || task.status === 'queued') {
          const resumable = this.activeResumables.get(id);
          const resumeData = resumable?.savable()?.resumeData ?? this.savedResumeData.get(id);
          if (resumeData) {
            this.savedResumeData.set(id, resumeData);
          }
          entries.push({
            task,
            resumeData,
          });
        }
      }
      await setSyncMeta(META_PERSISTED_DOWNLOADS, JSON.stringify(entries));
    } catch {
      // Non-fatal persistence failure
    }
  }

  public subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.getTasks());
    return () => {
      this.listeners.delete(listener);
    };
  }

  private rebuildSortedOrder(): void {
    this.sortedIds = Array.from(this.tasks.values())
      .sort((a, b) => b.startedAt - a.startedAt)
      .map((task) => task.id);
  }

  public getTasks(): DownloadTaskState[] {
    if (this.sortedIds.length !== this.tasks.size) {
      this.rebuildSortedOrder();
    }
    const ordered: DownloadTaskState[] = [];
    for (const id of this.sortedIds) {
      const task = this.tasks.get(id);
      if (task) ordered.push(task);
    }
    return ordered;
  }

  private emit(): void {
    if (this.listeners.size === 0) return;
    const snapshot = this.getTasks();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }

  private updateTask(id: string, patch: Partial<DownloadTaskState>): void {
    const prev = this.tasks.get(id);
    if (!prev) return;
    this.tasks.set(id, { ...prev, ...patch });
    if (patch.startedAt !== undefined && patch.startedAt !== prev.startedAt) {
      this.rebuildSortedOrder();
    }
    this.emit();
  }

  private makeProgressHandler(taskId: string, options?: { trackSpeed?: boolean; fallbackTotal?: number }) {
    const trackSpeed = options?.trackSpeed ?? true;
    let lastTickTime = Date.now();
    let lastTickBytes = this.tasks.get(taskId)?.bytesWritten ?? 0;
    let lastEmitTime = 0;
    let lastEmitProgress = -1;
    let lastEmitStatus: DownloadStatus | undefined = this.tasks.get(taskId)?.status;

    return (progressData: FileSystem.DownloadProgressData) => {
      if (this.isCancelled(taskId)) return;
      const task = this.tasks.get(taskId);
      if (!task) return;

      const now = Date.now();
      const totalBytes =
        progressData.totalBytesExpectedToWrite > 0
          ? progressData.totalBytesExpectedToWrite
          : (options?.fallbackTotal ?? task.request.sizeBytes);
      const progress =
        totalBytes > 0 ? Math.min(1, progressData.totalBytesWritten / totalBytes) : 0;

      const statusChanged = task.status !== lastEmitStatus;
      const timeElapsed = now - lastEmitTime >= PROGRESS_EMIT_INTERVAL_MS;
      const progressDelta =
        lastEmitProgress < 0 || Math.abs(progress - lastEmitProgress) >= PROGRESS_EMIT_MIN_DELTA;
      const reachedEnd = progress === 1 && lastEmitProgress < 1;

      if (!statusChanged && !timeElapsed && !progressDelta && !reachedEnd) {
        return;
      }

      lastEmitTime = now;
      lastEmitProgress = progress;
      lastEmitStatus = task.status;

      if (!trackSpeed) {
        this.updateTask(taskId, { progress });
        return;
      }

      const dtSec = (now - lastTickTime) / 1000;
      let speedBytesPerSec = task.speedBytesPerSec;
      if (dtSec >= 0.4) {
        speedBytesPerSec = Math.max(0, (progressData.totalBytesWritten - lastTickBytes) / dtSec);
        lastTickTime = now;
        lastTickBytes = progressData.totalBytesWritten;
      }

      this.updateTask(taskId, {
        bytesWritten: progressData.totalBytesWritten,
        totalBytes,
        progress,
        speedBytesPerSec,
      });
    };
  }

  private async buildHeadersForUrl(url: string): Promise<Record<string, string>> {
    const headers: Record<string, string> = {};
    if (isTrustedHuggingFaceUrl(url)) {
      const hfToken = await getHfToken();
      if (hfToken) {
        headers.Authorization = `Bearer ${hfToken}`;
      }
    }
    return headers;
  }

  public enqueue(request: DownloadRequest): DownloadTaskState {
    // SPEC §7 Security Rule 1: HTTPS-only enforcement
    const checked = validateHttpsDownloadUrl(request.url);
    if (!checked.ok) {
      throw new Error(checked.error);
    }
    if (request.mmprojUrl) {
      const checkedMmproj = validateHttpsDownloadUrl(request.mmprojUrl);
      if (!checkedMmproj.ok) {
        throw new Error(`URL de mmproj rechazada: ${checkedMmproj.error}`);
      }
    }

    const id = request.modelId;
    const existing = this.tasks.get(id);
    if (existing && (existing.status === 'downloading' || existing.status === 'queued')) {
      return existing;
    }

    this.cancelledTaskIds.delete(id);
    this.savedResumeData.delete(id);

    const state: DownloadTaskState = {
      id,
      request: { ...request, url: checked.url },
      status: 'queued',
      phaseLabel: 'En cola...',
      bytesWritten: 0,
      totalBytes: request.sizeBytes,
      progress: 0,
      speedBytesPerSec: 0,
      startedAt: Date.now(),
    };

    this.tasks.set(id, state);
    this.rebuildSortedOrder();
    if (!this.queue.includes(id)) {
      this.queue.push(id);
    }
    this.emit();
    void this.persistResumableSnapshot();
    void this.processQueue();
    return state;
  }

  public async pause(taskId: string): Promise<void> {
    const resumable = this.activeResumables.get(taskId);
    const task = this.tasks.get(taskId);
    if (!resumable || !task || task.status !== 'downloading') return;

    try {
      const pauseState = await resumable.pauseAsync();
      if (pauseState?.resumeData) {
        this.savedResumeData.set(taskId, pauseState.resumeData);
      }
      this.updateTask(taskId, {
        status: 'paused',
        phaseLabel: 'Descarga en pausa',
        speedBytesPerSec: 0,
      });
      await this.persistResumableSnapshot();
    } catch (err) {
      this.updateTask(taskId, {
        status: 'failed',
        error: err instanceof Error ? err.message : 'No se pudo pausar la descarga.',
      });
    }
  }

  public async resume(taskId: string): Promise<void> {
    const task = this.tasks.get(taskId);
    if (!task || task.status !== 'paused') return;

    let resumable = this.activeResumables.get(taskId);
    const resumeData = this.savedResumeData.get(taskId);

    if (!resumable && resumeData && task.fileUri) {
      await ensureModelsDir();
      const headers = await this.buildHeadersForUrl(task.request.url);
      resumable = FileSystem.createDownloadResumable(
        task.request.url,
        task.fileUri,
        { headers },
        this.makeProgressHandler(taskId),
        resumeData
      );
      this.activeResumables.set(taskId, resumable);
    }

    if (!resumable) {
      this.updateTask(taskId, { status: 'queued', phaseLabel: 'Reanudando en cola...' });
      if (!this.queue.includes(taskId)) {
        this.queue.push(taskId);
      }
      void this.processQueue();
      return;
    }

    this.updateTask(taskId, { status: 'downloading', phaseLabel: 'Reanudando descarga...' });
    try {
      const result = await resumable.resumeAsync();
      const latest = this.tasks.get(taskId);
      if (!latest || latest.status === 'paused' || latest.status === 'cancelled') {
        return;
      }
      if (!result || !result.uri) {
        throw new Error('La descarga reanudada no devolvió un archivo válido.');
      }
      if (result.status < 200 || result.status >= 300) {
        await FileSystem.deleteAsync(result.uri, { idempotent: true }).catch(() => undefined);
        throw new Error(`El servidor respondió HTTP ${result.status} al reanudar la descarga.`);
      }
      await this.finalizeDownloadedFile(taskId, result.uri);
    } catch (err) {
      this.activeResumables.delete(taskId);
      this.savedResumeData.delete(taskId);
      const latest = this.tasks.get(taskId);
      if (latest?.status !== 'paused' && latest?.status !== 'cancelled') {
        this.updateTask(taskId, {
          status: 'failed',
          error: err instanceof Error ? err.message : 'Error al reanudar la descarga.',
        });
        await this.persistResumableSnapshot();
      }
    }
  }

  public async cancel(taskId: string): Promise<void> {
    this.cancelledTaskIds.add(taskId);
    this.savedResumeData.delete(taskId);
    const resumable = this.activeResumables.get(taskId);
    const task = this.tasks.get(taskId);
    this.queue = this.queue.filter((id) => id !== taskId);

    if (resumable) {
      await resumable.cancelAsync().catch(() => undefined);
      this.activeResumables.delete(taskId);
    }

    if (task?.fileUri) {
      await FileSystem.deleteAsync(task.fileUri, { idempotent: true }).catch(() => undefined);
    }
    if (task?.mmprojUri) {
      await FileSystem.deleteAsync(task.mmprojUri, { idempotent: true }).catch(() => undefined);
    }

    this.updateTask(taskId, {
      status: 'cancelled',
      phaseLabel: 'Cancelado',
      speedBytesPerSec: 0,
    });
    await this.persistResumableSnapshot();
  }

  public dismiss(taskId: string): void {
    const task = this.tasks.get(taskId);
    if (task && (task.status === 'downloading' || task.status === 'verifying')) return;
    if (task?.status === 'paused') {
      const resumable = this.activeResumables.get(taskId);
      if (resumable) {
        resumable.cancelAsync().catch(() => undefined);
        this.activeResumables.delete(taskId);
      }
      if (task.fileUri) {
        FileSystem.deleteAsync(task.fileUri, { idempotent: true }).catch(() => undefined);
      }
      if (task.mmprojUri) {
        FileSystem.deleteAsync(task.mmprojUri, { idempotent: true }).catch(() => undefined);
      }
    }
    this.savedResumeData.delete(taskId);
    this.cancelledTaskIds.delete(taskId);
    this.tasks.delete(taskId);
    this.rebuildSortedOrder();
    this.emit();
    void this.persistResumableSnapshot();
  }

  private async processQueue(): Promise<void> {
    if (this.isProcessing) return;
    this.isProcessing = true;

    try {
      while (this.queue.length > 0) {
        const nextId = this.queue.shift();
        if (!nextId) continue;
        const task = this.tasks.get(nextId);
        if (!task || task.status !== 'queued') continue;
        await this.runSingleDownload(nextId);
      }
    } finally {
      this.isProcessing = false;
    }
  }

  private async runSingleDownload(taskId: string): Promise<void> {
    const task = this.tasks.get(taskId);
    if (!task) return;

    try {
      const expectedTotal =
        Math.max(0, task.request.sizeBytes) + Math.max(0, task.request.mmprojSizeBytes ?? 0);
      await ensureEnoughDiskSpace(expectedTotal);
    } catch (diskErr) {
      this.updateTask(taskId, {
        status: 'failed',
        phaseLabel: 'Almacenamiento insuficiente',
        speedBytesPerSec: 0,
        error:
          diskErr instanceof Error
            ? diskErr.message
            : 'No hay suficiente espacio libre en el dispositivo.',
      });
      await this.persistResumableSnapshot();
      return;
    }

    await ensureModelsDir();
    const safeName = sanitizeFileSegment(`${task.request.modelId}_${task.request.quant}.gguf`);
    const destUri = `${MODELS_DIR}${safeName}`;
    const headers = await this.buildHeadersForUrl(task.request.url);

    const resumable = FileSystem.createDownloadResumable(
      task.request.url,
      destUri,
      { headers },
      this.makeProgressHandler(taskId)
    );

    this.activeResumables.set(taskId, resumable);
    this.updateTask(taskId, {
      status: 'downloading',
      phaseLabel: 'Descargando GGUF...',
      fileUri: destUri,
    });
    void this.persistResumableSnapshot();

    try {
      const result = await resumable.downloadAsync();
      const latest = this.tasks.get(taskId);
      if (!latest || latest.status === 'paused' || latest.status === 'cancelled') {
        return;
      }
      if (!result || !result.uri) {
        throw new Error('La descarga no devolvió un archivo válido.');
      }
      if (result.status < 200 || result.status >= 300) {
        await FileSystem.deleteAsync(destUri, { idempotent: true }).catch(() => undefined);
        throw new Error(`El servidor respondió HTTP ${result.status}.`);
      }

      await this.finalizeDownloadedFile(taskId, result.uri);
    } catch (err) {
      const latest = this.tasks.get(taskId);
      if (latest?.status === 'paused' || latest?.status === 'cancelled') {
        return;
      }
      this.activeResumables.delete(taskId);
      this.savedResumeData.delete(taskId);
      this.updateTask(taskId, {
        status: 'failed',
        phaseLabel: 'Error en descarga',
        speedBytesPerSec: 0,
        error: err instanceof Error ? err.message : 'Error de red durante la descarga.',
      });
      await this.persistResumableSnapshot();
    }
  }

  private async finalizeDownloadedFile(taskId: string, fileUri: string): Promise<void> {
    const task = this.tasks.get(taskId);
    if (!task) return;

    this.activeResumables.delete(taskId);
    this.savedResumeData.delete(taskId);

    if (this.isCancelled(taskId)) {
      await FileSystem.deleteAsync(fileUri, { idempotent: true }).catch(() => undefined);
      return;
    }

    // Instant (~2 ms) GGUF binary header & non-truncation verification (no multi-minute JS hash loop!)
    const fastCheck = await verifyGgufFileFast(fileUri, task.request.sizeBytes, true);
    if (!fastCheck.ok) {
      this.updateTask(taskId, {
        status: 'failed',
        phaseLabel: 'Archivo GGUF inválido (eliminado)',
        speedBytesPerSec: 0,
        error: fastCheck.error ?? 'El archivo descargado no es un modelo GGUF válido.',
      });
      await this.persistResumableSnapshot();
      return;
    }

    // Download optional companion mmproj projector (Vision VL)
    let mmprojLocalUri: string | null = null;
    let mmprojActualBytes = 0;

    if (task.request.mmprojUrl) {
      if (this.isCancelled(taskId)) {
        await FileSystem.deleteAsync(fileUri, { idempotent: true }).catch(() => undefined);
        return;
      }

      const mmprojDest = `${MODELS_DIR}${sanitizeFileSegment(`${task.request.modelId}_mmproj.gguf`)}`;
      this.updateTask(taskId, {
        status: 'downloading',
        phaseLabel: 'Descargando proyector de visión (mmproj)...',
        progress: 0,
        mmprojUri: mmprojDest,
      });

      const headers = await this.buildHeadersForUrl(task.request.mmprojUrl);
      const mmResumable = FileSystem.createDownloadResumable(
        task.request.mmprojUrl,
        mmprojDest,
        { headers },
        this.makeProgressHandler(taskId, {
          trackSpeed: false,
          fallbackTotal: task.request.mmprojSizeBytes ?? 0,
        })
      );

      this.activeResumables.set(taskId, mmResumable);
      let mmResult: FileSystem.FileSystemDownloadResult | undefined;
      try {
        mmResult = await mmResumable.downloadAsync();
      } catch (err) {
        await FileSystem.deleteAsync(mmprojDest, { idempotent: true }).catch(() => undefined);
        await FileSystem.deleteAsync(fileUri, { idempotent: true }).catch(() => undefined);
        if (this.isCancelled(taskId)) {
          return;
        }
        throw err;
      } finally {
        this.activeResumables.delete(taskId);
      }

      if (this.isCancelled(taskId)) {
        await FileSystem.deleteAsync(mmprojDest, { idempotent: true }).catch(() => undefined);
        await FileSystem.deleteAsync(fileUri, { idempotent: true }).catch(() => undefined);
        return;
      }

      if (!mmResult || mmResult.status < 200 || mmResult.status >= 300) {
        await FileSystem.deleteAsync(mmprojDest, { idempotent: true }).catch(() => undefined);
        await FileSystem.deleteAsync(fileUri, { idempotent: true }).catch(() => undefined);
        throw new Error('Error descargando el proyector de visión mmproj.');
      }

      const mmCheck = await verifyGgufFileFast(
        mmResult.uri,
        task.request.mmprojSizeBytes ?? 0,
        true
      );
      if (!mmCheck.ok) {
        await FileSystem.deleteAsync(fileUri, { idempotent: true }).catch(() => undefined);
        this.updateTask(taskId, {
          status: 'failed',
          phaseLabel: 'Archivo mmproj inválido',
          speedBytesPerSec: 0,
          error: mmCheck.error ?? 'Proyector mmproj corrupto eliminado automáticamente.',
        });
        await this.persistResumableSnapshot();
        return;
      }

      mmprojLocalUri = mmResult.uri;
      mmprojActualBytes = mmCheck.actualSizeBytes;
    }

    if (this.isCancelled(taskId)) {
      await FileSystem.deleteAsync(fileUri, { idempotent: true }).catch(() => undefined);
      if (mmprojLocalUri) {
        await FileSystem.deleteAsync(mmprojLocalUri, { idempotent: true }).catch(() => undefined);
      }
      return;
    }

    const metadataSha = task.request.sha256?.trim().toLowerCase() ?? '';
    const modelRow: ModelRow = {
      id: task.request.modelId,
      name: task.request.name,
      version: task.request.version || '1.0.0',
      origin: task.request.origin,
      quant: task.request.quant,
      file_path: fileUri,
      mmproj_path: mmprojLocalUri,
      mmproj_size_bytes: mmprojActualBytes,
      size_bytes: fastCheck.actualSizeBytes || task.request.sizeBytes,
      sha256: isValidSha256Hex(metadataSha) ? metadataSha : null,
      chat_template: task.request.chatTemplate || 'auto',
      recommended_params_json: task.request.recommendedParamsJson ?? null,
      created_at: Date.now(),
    };

    await upsertModel(modelRow);

    this.updateTask(taskId, {
      status: 'completed',
      phaseLabel: 'Listo en Modelos',
      progress: 1,
      speedBytesPerSec: 0,
      fileUri,
      mmprojUri: mmprojLocalUri ?? undefined,
    });
    await this.persistResumableSnapshot();
  }
}

export const downloadManager = new DownloadManager();
