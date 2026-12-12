import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import { availableParallelism, tmpdir } from 'node:os';
import { join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { VideoAnalysisService } from './video-analysis.service';
import { createInventory } from './video-inventory';
import { VideoVisionService } from './video-vision.service';
import type { VideoBatchSnapshot, VideoChunkInventory, VideoFile, VideoIssue } from './video-review.types';

interface Batch {
  id: string;
  revision: number;
  createdAt: string;
  finishedAt?: string;
  files: VideoFile[];
  chunks: VideoChunkInventory[];
  abort: AbortController;
}

interface ScanJob {
  batch: Batch;
  file: VideoFile;
  directory: string;
  path: string;
}

const unfinishedStatuses = new Set<VideoFile['status']>(['awaiting_file', 'receiving_file', 'queued', 'running']);
const qualityIssueTypes = new Set([
  'vision_hands_not_visible', 'vision_occlusion', 'vision_black', 'vision_dark', 'vision_blur', 'vision_idle',
]);

interface TimeRange {
  start: number;
  end: number;
}

function issueRanges(issues: VideoIssue[], duration: number): TimeRange[] {
  const ranges: TimeRange[] = [];
  for (const { startSeconds, endSeconds } of issues) {
    if (!Number.isFinite(startSeconds) || !Number.isFinite(endSeconds)) continue;
    const start = Math.max(0, startSeconds);
    const end = Math.min(duration, endSeconds);
    if (end > start) ranges.push({ start, end });
  }
  return ranges;
}

function measureRanges(ranges: TimeRange[]): { total: number; longest: number } {
  const merged: TimeRange[] = [];
  for (const { start, end } of [...ranges].sort((a, b) => a.start - b.start)) {
    const last = merged.at(-1);
    if (last && start <= last.end) last.end = Math.max(last.end, end);
    else merged.push({ start, end });
  }
  let total = 0;
  let longest = 0;
  for (const { start, end } of merged) {
    const duration = end - start;
    total += duration;
    longest = Math.max(longest, duration);
  }
  return { total, longest };
}

function mergedQuality(durationSeconds: number, visionIssues: VideoIssue[], visionComplete: boolean) {
  const hands = issueRanges(
    visionIssues.filter((issue) => issue.source === 'vision' && issue.type === 'vision_hands_not_visible'),
    durationSeconds,
  );
  const incompleteHandsSeconds = visionComplete || hands.length ? measureRanges(hands).total : undefined;
  const invalid = measureRanges(issueRanges(
    visionIssues.filter((issue) => issue.source === 'vision' && qualityIssueTypes.has(issue.type)),
    durationSeconds,
  ));
  return {
    estimatedValidSeconds: visionComplete ? Math.max(0, durationSeconds - invalid.total) : undefined,
    longestInvalidSeconds: invalid.longest,
    incompleteHandsSeconds,
  };
}

function clipKind(durationSeconds: number): VideoFile['clipKind'] {
  if (durationSeconds < 180) return 'fragment';
  if (durationSeconds < 300) return 'tail';
}

function reviewConcurrency(): number {
  const configured = Number(process.env.VIDEO_REVIEW_CONCURRENCY);
  if (Number.isSafeInteger(configured) && configured > 0) return configured;
  return availableParallelism() >= 4 ? 2 : 1;
}

@Injectable()
export class VideoReviewService {
  private readonly logger = new Logger(VideoReviewService.name);
  private readonly batches = new Map<string, Batch>();
  private readonly queue: ScanJob[] = [];
  private readonly concurrency = reviewConcurrency();
  private running = 0;

  constructor(
    private readonly analysis: VideoAnalysisService,
    private readonly vision: VideoVisionService,
  ) {}

  visionInfo() {
    return this.vision.info();
  }

  async config() {
    const config = {
      ...this.visionInfo(),
      reviewConcurrency: this.concurrency,
      auxiliaryCameraMode: 'inventory_only' as const,
    };
    try {
      await this.analysis.checkAvailability();
      return { mediaAvailable: true, ...config };
    } catch {
      return {
        mediaAvailable: false,
        mediaError: '本机 FFmpeg 或 ffprobe 无法启动。请检查依赖或在 .env 中配置可执行文件路径。',
        ...config,
      };
    }
  }

  async createBatch(manifest: unknown, chunkPaths?: unknown): Promise<VideoBatchSnapshot> {
    const inventory = createInventory(manifest, chunkPaths);
    if (inventory.files.some((file) => file.status === 'awaiting_file')) {
      try {
        await this.analysis.checkAvailability();
      } catch {
        throw new ServiceUnavailableException('本机 FFmpeg 或 ffprobe 无法启动。');
      }
    }
    const batch: Batch = {
      id: randomUUID(),
      revision: 0,
      createdAt: new Date().toISOString(),
      abort: new AbortController(),
      ...inventory,
    };
    this.batches.set(batch.id, batch);
    return this.snapshot(batch);
  }

  getBatch(id: string): VideoBatchSnapshot {
    return this.snapshot(this.resolveBatch(id));
  }

  async stopBatch(id: string): Promise<VideoBatchSnapshot> {
    const batch = this.resolveBatch(id);
    if (batch.abort.signal.aborted ||
        !batch.files.some((file) => unfinishedStatuses.has(file.status) || file.uploadRetryable)) {
      return this.snapshot(batch);
    }

    batch.abort.abort();
    batch.finishedAt = new Date().toISOString();
    for (const file of batch.files) {
      if (unfinishedStatuses.has(file.status)) file.status = 'unreviewed';
      delete file.uploadRetryable;
    }
    batch.revision++;

    const cleanup: Promise<void>[] = [];
    for (let index = this.queue.length - 1; index >= 0; index--) {
      if (this.queue[index].batch !== batch) continue;
      const [job] = this.queue.splice(index, 1);
      cleanup.push(this.cleanup(job.directory));
    }
    await Promise.all(cleanup);
    return this.snapshot(batch);
  }

  async receive(id: string, fileId: string, request: IncomingMessage): Promise<VideoBatchSnapshot> {
    const batch = this.resolveBatch(id);
    const file = this.resolveFile(batch, fileId);
    const { signal } = batch.abort;
    if (signal.aborted) throw new ConflictException('本批审核已停止。');
    if (file.mode === 'camera') throw new ConflictException('辅助机位仅做文件清点，无需上传。');
    const retry = file.status === 'failed' && file.uploadRetryable;
    if (file.status !== 'awaiting_file' && !retry) {
      throw new ConflictException('这个视频已收到或正在读取。');
    }
    if (request.headers['content-type']?.split(';')[0].trim() !== 'application/octet-stream') {
      throw new BadRequestException('请以视频文件流提交。');
    }
    const length = request.headers['content-length'];
    if (length !== undefined && Number(length) !== file.size) {
      throw new BadRequestException('视频大小与所选文件不一致。');
    }

    file.status = 'receiving_file';
    if (retry) {
      delete file.error;
      delete file.auditedAt;
      delete file.uploadRetryable;
      delete batch.finishedAt;
    }
    batch.revision++;
    let directory: string | undefined;
    try {
      directory = await mkdtemp(join(tmpdir(), 'gateway-video-review-'));
      signal.throwIfAborted();
      const path = join(directory, 'video');
      await this.writeVideo(request, path, file.size, signal);
      signal.throwIfAborted();
      file.status = 'queued';
      batch.revision++;
      this.queue.push({ batch, file, directory, path });
      directory = undefined;
      this.drain();
    } catch {
      if (!signal.aborted) {
        this.fail(batch, file, '上传未完成或服务器暂存失败。', true);
        throw new BadRequestException(file.error);
      }
    } finally {
      if (directory) await this.cleanup(directory);
    }
    return this.snapshot(batch);
  }

  markUploadFailure(id: string, fileId: string): VideoBatchSnapshot {
    const batch = this.resolveBatch(id);
    const file = this.resolveFile(batch, fileId);
    if (!batch.abort.signal.aborted && file.status === 'awaiting_file') {
      this.fail(batch, file, '浏览器未能完整提交该视频。', true);
    }
    return this.snapshot(batch);
  }

  private resolveBatch(id: string): Batch {
    const batch = this.batches.get(id);
    if (!batch) throw new NotFoundException('找不到本次视频预审。');
    return batch;
  }

  private resolveFile(batch: Batch, id: string): VideoFile {
    const file = batch.files.find((item) => item.id === id);
    if (!file) throw new NotFoundException('找不到该视频。');
    return file;
  }

  private async writeVideo(request: IncomingMessage, path: string, expectedBytes: number, signal: AbortSignal): Promise<void> {
    let bytes = 0;
    const count = new Transform({
      transform(chunk: Buffer, _, callback) {
        bytes += chunk.length;
        if (bytes > expectedBytes) {
          callback(new Error('视频流超出声明大小'));
          return;
        }
        callback(null, chunk);
      },
    });
    await pipeline(request, count, createWriteStream(path, { flags: 'wx', mode: 0o600 }), { signal });
    if (bytes !== expectedBytes) throw new Error('视频流不完整');
  }

  private drain(): void {
    while (this.running < this.concurrency && this.queue.length) {
      const job = this.queue.shift()!;
      this.running++;
      void this.scan(job).finally(() => {
        this.running--;
        this.drain();
      });
    }
  }

  private async scan({ batch, file, directory, path }: ScanJob): Promise<void> {
    const { signal } = batch.abort;
    file.status = 'running';
    batch.revision++;
    let durationSeconds: number | undefined;
    try {
      const evidenceDirectory = this.vision.info?.()?.visionEnabled ? directory : undefined;
      const result = await this.analysis.analyze(path, { evidenceDirectory, signal });
      durationSeconds = result.durationSeconds;
      signal.throwIfAborted();
      const review = await this.vision.review(path, result, signal);
      signal.throwIfAborted();
      const quality = mergedQuality(durationSeconds, review.issues, review.coverage === 'vision');

      file.durationSeconds = durationSeconds;
      file.clipKind = clipKind(durationSeconds);
      file.estimatedValidSeconds = quality.estimatedValidSeconds;
      file.longestInvalidSeconds = quality.longestInvalidSeconds;
      file.incompleteHandsSeconds = quality.incompleteHandsSeconds;
      file.issues.push(...review.issues);
      file.reviewCoverage = review.coverage;
      file.reviewNote = review.note;
      file.conclusion = file.issues.some((issue) => issue.severity === 'critical')
        ? 'rerecord'
        : file.issues.some((issue) => issue.severity === 'review') || review.coverage === 'vision_failed'
          ? 'review'
          : 'clear';
      file.status = 'completed';
      file.auditedAt = new Date().toISOString();
      batch.revision++;
    } catch (error) {
      if (signal.aborted) return;
      const failure = error instanceof Error ? error as Error & { durationSeconds?: number } : undefined;
      durationSeconds ??= failure?.durationSeconds;
      if (durationSeconds !== undefined) {
        file.durationSeconds = durationSeconds;
        file.clipKind = clipKind(durationSeconds);
      }
      this.fail(batch, file, failure?.message || '视频无法读取或解码。');
    } finally {
      await this.cleanup(directory);
      this.snapshot(batch);
    }
  }

  private fail(batch: Batch, file: VideoFile, error: string, uploadRetryable = false): void {
    file.status = 'failed';
    file.error = error;
    if (uploadRetryable) file.uploadRetryable = true;
    file.auditedAt = new Date().toISOString();
    batch.revision++;
  }

  private async cleanup(directory: string): Promise<void> {
    await rm(directory, { recursive: true, force: true }).catch(() => {
      this.logger.warn('预审暂存文件清理失败。');
    });
  }

  private snapshot(batch: Batch): VideoBatchSnapshot {
    const files = batch.files.map((file) => ({ ...file, issues: [...file.issues] }));
    const summary = {
      total: batch.files.length, completed: 0, failed: 0, skipped: 0, pending: 0, active: 0, issues: 0,
      reviewed: 0, unreviewed: 0, inventoryOnly: 0,
      estimatedDurationSeconds: 0, estimatedValidSeconds: 0,
    };
    for (const file of files) {
      switch (file.status) {
        case 'awaiting_file':
        case 'receiving_file':
        case 'queued':
          summary.pending++;
          break;
        case 'running':
          summary.active++;
          break;
        case 'unreviewed':
          summary.unreviewed++;
          break;
        case 'inventory_only':
          summary.inventoryOnly++;
          break;
        default:
          summary[file.status]++;
      }
      summary.issues += file.issues.length;
      if (file.status === 'completed' && file.durationSeconds !== undefined && file.estimatedValidSeconds !== undefined) {
        summary.estimatedDurationSeconds += file.durationSeconds;
        summary.estimatedValidSeconds += file.estimatedValidSeconds;
      }
    }
    summary.issues += batch.chunks.filter((chunk) => !chunk.videoCount && chunk.missingCameras.length).length;
    summary.reviewed = summary.completed;
    summary.unreviewed += summary.pending + summary.active;
    const complete = summary.pending + summary.active === 0;
    if (complete) batch.finishedAt ??= new Date().toISOString();
    return {
      id: batch.id,
      revision: batch.revision,
      createdAt: batch.createdAt,
      finishedAt: batch.finishedAt,
      phase: batch.abort.signal.aborted ? 'stopped' : complete ? 'completed' :
        summary.active || summary.completed ? 'running' : 'preparing',
      files,
      chunks: batch.chunks,
      summary,
    };
  }
}
