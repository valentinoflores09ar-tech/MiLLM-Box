import * as FileSystem from 'expo-file-system';
import { getHfToken } from '../engine/remoteApi';
import { validateHttpsDownloadUrl } from '../sync/deepLinkHandler';
import { isValidSha256Hex, verifyFileSha256 } from '../sync/integrity';
import { upsertModel, type ModelOrigin, type ModelRow } from './database';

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

type Listener = (tasks: DownloadTaskState[]) => void;

const MODELS_DIR = `${FileSystem.documentDirectory ?? ''}models/`;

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
 * Resumable download queue with HTTPS-only enforcement, pause/resume support,
 * companion `mmproj` download, and automatic SHA-256 verification that deletes
 * corrupt files immediately on mismatch.
 */
class DownloadManager {
  private tasks = new Map<string, DownloadTaskState>();
  private activeResumables = new Map<string, FileSystem.DownloadResumable>();
  private cancelledTaskIds = new Set<string>();
  private listeners = new Set<Listener>();
  private queue: string[] = [];
  private isProcessing = false;

  private isCancelled(taskId: string): boolean {
    return this.cancelledTaskIds.has(taskId) || this.tasks.get(taskId)?.status === 'cancelled';
  }

  public subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.getTasks());
    return () => {
      this.listeners.delete(listener);
    };
  }

  public getTasks(): DownloadTaskState[] {
    return Array.from(this.tasks.values()).sort((a, b) => b.startedAt - a.startedAt);
  }

  private emit(): void {
    const snapshot = this.getTasks();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }

  private updateTask(id: string, patch: Partial<DownloadTaskState>): void {
    const prev = this.tasks.get(id);
    if (!prev) return;
    this.tasks.set(id, { ...prev, ...patch });
    this.emit();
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
    if (!this.queue.includes(id)) {
      this.queue.push(id);
    }
    this.emit();
    void this.processQueue();
    return state;
  }

  public async pause(taskId: string): Promise<void> {
    const resumable = this.activeResumables.get(taskId);
    const task = this.tasks.get(taskId);
    if (!resumable || !task || task.status !== 'downloading') return;

    try {
      await resumable.pauseAsync();
      this.updateTask(taskId, {
        status: 'paused',
        phaseLabel: 'Descarga en pausa',
        speedBytesPerSec: 0,
      });
    } catch (err) {
      this.updateTask(taskId, {
        status: 'failed',
        error: err instanceof Error ? err.message : 'No se pudo pausar la descarga.',
      });
    }
  }

  public async resume(taskId: string): Promise<void> {
    const resumable = this.activeResumables.get(taskId);
    const task = this.tasks.get(taskId);
    if (!task || task.status !== 'paused') return;

    if (!resumable) {
      this.updateTask(taskId, { status: 'queued', phaseLabel: 'Reanudando en cola...' });
      this.queue.push(taskId);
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
      const latest = this.tasks.get(taskId);
      if (latest?.status !== 'paused' && latest?.status !== 'cancelled') {
        this.updateTask(taskId, {
          status: 'failed',
          error: err instanceof Error ? err.message : 'Error al reanudar la descarga.',
        });
      }
    }
  }

  public async cancel(taskId: string): Promise<void> {
    this.cancelledTaskIds.add(taskId);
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
    this.cancelledTaskIds.delete(taskId);
    this.tasks.delete(taskId);
    this.emit();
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

    await ensureModelsDir();
    const safeName = sanitizeFileSegment(`${task.request.modelId}_${task.request.quant}.gguf`);
    const destUri = `${MODELS_DIR}${safeName}`;

    const headers: Record<string, string> = {};
    if (isTrustedHuggingFaceUrl(task.request.url)) {
      const hfToken = await getHfToken();
      if (hfToken) {
        headers.Authorization = `Bearer ${hfToken}`;
      }
    }

    let lastTickTime = Date.now();
    let lastTickBytes = 0;

    const resumable = FileSystem.createDownloadResumable(
      task.request.url,
      destUri,
      { headers },
      (progressData) => {
        const now = Date.now();
        const dtSec = (now - lastTickTime) / 1000;
        const totalBytes =
          progressData.totalBytesExpectedToWrite > 0
            ? progressData.totalBytesExpectedToWrite
            : task.request.sizeBytes;
        const progress =
          totalBytes > 0
            ? Math.min(1, progressData.totalBytesWritten / totalBytes)
            : 0;

        let speedBytesPerSec = this.tasks.get(taskId)?.speedBytesPerSec ?? 0;
        if (dtSec >= 0.4) {
          speedBytesPerSec = Math.max(
            0,
            (progressData.totalBytesWritten - lastTickBytes) / dtSec
          );
          lastTickTime = now;
          lastTickBytes = progressData.totalBytesWritten;
        }

        this.updateTask(taskId, {
          bytesWritten: progressData.totalBytesWritten,
          totalBytes,
          progress,
          speedBytesPerSec,
        });
      }
    );

    this.activeResumables.set(taskId, resumable);
    this.updateTask(taskId, {
      status: 'downloading',
      phaseLabel: 'Descargando GGUF...',
      fileUri: destUri,
    });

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
      this.updateTask(taskId, {
        status: 'failed',
        phaseLabel: 'Error en descarga',
        speedBytesPerSec: 0,
        error: err instanceof Error ? err.message : 'Error de red durante la descarga.',
      });
    }
  }

  private async finalizeDownloadedFile(taskId: string, fileUri: string): Promise<void> {
    const task = this.tasks.get(taskId);
    if (!task) return;

    this.activeResumables.delete(taskId);

    if (this.isCancelled(taskId)) {
      await FileSystem.deleteAsync(fileUri, { idempotent: true }).catch(() => undefined);
      return;
    }

    // SPEC §7 Security Rule 3: Mandatory SHA-256 verification when hash is provided
    let verifiedSha = task.request.sha256?.trim().toLowerCase() ?? '';
    if (isValidSha256Hex(verifiedSha)) {
      this.updateTask(taskId, {
        status: 'verifying',
        phaseLabel: 'Verificando integridad SHA-256...',
        progress: 0,
        speedBytesPerSec: 0,
      });

      const check = await verifyFileSha256(fileUri, verifiedSha, (frac) => {
        if (!this.isCancelled(taskId)) {
          this.updateTask(taskId, { progress: frac });
        }
      });

      if (this.isCancelled(taskId)) {
        await FileSystem.deleteAsync(fileUri, { idempotent: true }).catch(() => undefined);
        return;
      }

      if (!check.ok) {
        this.updateTask(taskId, {
          status: 'failed',
          phaseLabel: 'SHA-256 inválido (archivo eliminado)',
          error:
            check.error ??
            `SHA-256 no coincide. Esperado ${check.expectedSha256.slice(0, 12)}…, obtenido ${check.actualSha256.slice(0, 12)}….`,
        });
        return;
      }
      verifiedSha = check.actualSha256;
    }

    // Download optional companion mmproj projector (Vision VL)
    let mmprojLocalUri: string | null = null;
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

      const headers: Record<string, string> = {};
      if (isTrustedHuggingFaceUrl(task.request.mmprojUrl)) {
        const hfToken = await getHfToken();
        if (hfToken) headers.Authorization = `Bearer ${hfToken}`;
      }

      const mmResumable = FileSystem.createDownloadResumable(
        task.request.mmprojUrl,
        mmprojDest,
        { headers },
        (p) => {
          if (this.isCancelled(taskId)) return;
          const frac =
            p.totalBytesExpectedToWrite > 0
              ? Math.min(1, p.totalBytesWritten / p.totalBytesExpectedToWrite)
              : 0;
          this.updateTask(taskId, { progress: frac });
        }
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

      if (isValidSha256Hex(task.request.mmprojSha256)) {
        this.updateTask(taskId, {
          status: 'verifying',
          phaseLabel: 'Verificando SHA-256 de mmproj...',
          progress: 0,
        });
        const mmCheck = await verifyFileSha256(
          mmResult.uri,
          task.request.mmprojSha256 as string,
          (frac) => {
            if (!this.isCancelled(taskId)) {
              this.updateTask(taskId, { progress: frac });
            }
          }
        );
        if (this.isCancelled(taskId)) {
          await FileSystem.deleteAsync(mmResult.uri, { idempotent: true }).catch(() => undefined);
          await FileSystem.deleteAsync(fileUri, { idempotent: true }).catch(() => undefined);
          return;
        }
        if (!mmCheck.ok) {
          await FileSystem.deleteAsync(fileUri, { idempotent: true }).catch(() => undefined);
          this.updateTask(taskId, {
            status: 'failed',
            phaseLabel: 'SHA-256 de mmproj inválido',
            error: mmCheck.error ?? 'Archivo mmproj corrupto eliminado automáticamente.',
          });
          return;
        }
      }

      mmprojLocalUri = mmResult.uri;
    }

    if (this.isCancelled(taskId)) {
      await FileSystem.deleteAsync(fileUri, { idempotent: true }).catch(() => undefined);
      if (mmprojLocalUri) {
        await FileSystem.deleteAsync(mmprojLocalUri, { idempotent: true }).catch(() => undefined);
      }
      return;
    }

    const fileInfo = await FileSystem.getInfoAsync(fileUri);
    const actualSize =
      fileInfo.exists && typeof fileInfo.size === 'number' && fileInfo.size > 0
        ? fileInfo.size
        : task.request.sizeBytes;

    const modelRow: ModelRow = {
      id: task.request.modelId,
      name: task.request.name,
      version: task.request.version || '1.0.0',
      origin: task.request.origin,
      quant: task.request.quant,
      file_path: fileUri,
      mmproj_path: mmprojLocalUri,
      size_bytes: actualSize,
      sha256: verifiedSha || null,
      chat_template: task.request.chatTemplate || 'chatml',
      recommended_params_json: task.request.recommendedParamsJson ?? null,
      created_at: Date.now(),
    };

    if (this.isCancelled(taskId)) {
      await FileSystem.deleteAsync(fileUri, { idempotent: true }).catch(() => undefined);
      if (mmprojLocalUri) {
        await FileSystem.deleteAsync(mmprojLocalUri, { idempotent: true }).catch(() => undefined);
      }
      return;
    }

    await upsertModel(modelRow);

    this.updateTask(taskId, {
      status: 'completed',
      phaseLabel: 'Verificado y listo en Modelos',
      progress: 1,
      speedBytesPerSec: 0,
      fileUri,
      mmprojUri: mmprojLocalUri ?? undefined,
    });
  }
}

export const downloadManager = new DownloadManager();
