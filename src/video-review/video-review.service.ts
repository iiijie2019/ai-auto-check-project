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
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { VideoAnalysisService } from './video-analysis.service';
import { createInventory } from './video-inventory';
import { VideoVisionService } from './video-vision.service';
import type { VideoBatchSnapshot, VideoFile } from './video-review.types';

interface Batch {
  id: string;
  createdAt: string;
  finishedAt?: string;
  files: VideoFile[];
  tails: Set<string>;
}

interface ScanJob {
  batch: Batch;
  file: VideoFile;
  directory: string;
  path: string;
}

@Injectable()
export class VideoReviewService {
  private readonly logger = new Logger(VideoReviewService.name);
  private readonly batches = new Map<string, Batch>();
  private readonly receiving = new Set<string>();
  private readonly queue: ScanJob[] = [];
  private running = false;

  constructor(
    private readonly analysis: VideoAnalysisService,
    private readonly vision: VideoVisionService,
  ) {}

  async config() {
    const vision = await this.vision.info();
    try {
      await this.analysis.checkAvailability();
      return { mediaAvailable: true, ...vision };
    } catch {
      return {
        mediaAvailable: false,
        mediaError: '本机 FFmpeg 或 ffprobe 无法启动。请检查依赖或在 .env 中配置可执行文件路径。',
        ...vision,
      };
    }
  }

  async createBatch(manifest: unknown): Promise<VideoBatchSnapshot> {
    try {
      await this.analysis.checkAvailability();
    } catch {
      throw new ServiceUnavailableException('本机 FFmpeg 或 ffprobe 无法启动。');
    }
    const batch: Batch = {
      id: randomUUID(),
      createdAt: new Date().toISOString(),
      ...createInventory(manifest),
    };
    this.batches.set(batch.id, batch);
    return this.snapshot(batch);
  }

  getBatch(id: string): VideoBatchSnapshot {
    return this.snapshot(this.resolveBatch(id));
  }

  async receive(id: string, fileId: string, request: IncomingMessage): Promise<VideoBatchSnapshot> {
    const batch = this.resolveBatch(id);
    const file = this.resolveFile(batch, fileId);
    if (file.status !== 'awaiting_file' || this.receiving.has(fileId)) {
      throw new ConflictException('这个视频已收到或正在读取。');
    }
    if (request.headers['content-type']?.split(';')[0].trim() !== 'application/octet-stream') {
      throw new BadRequestException('请以视频文件流提交。');
    }
    const length = request.headers['content-length'];
    if (length !== undefined && Number(length) !== file.size) {
      throw new BadRequestException('视频大小与所选文件不一致。');
    }

    this.receiving.add(fileId);
    let directory: string | undefined;
    try {
      directory = await mkdtemp(join(tmpdir(), 'gateway-video-review-'));
      const path = join(directory, 'video');
      await this.writeVideo(request, path, file.size);
      file.status = 'queued';
      this.queue.push({ batch, file, directory, path });
      directory = undefined;
      void this.drain();
    } catch {
      this.fail(file, '读取文件失败，视频可能已被移动、不完整或本机暂存空间不足。');
      throw new BadRequestException(file.error);
    } finally {
      this.receiving.delete(fileId);
      if (directory) await this.cleanup(directory);
    }
    return this.snapshot(batch);
  }

  markUploadFailure(id: string, fileId: string): VideoBatchSnapshot {
    const batch = this.resolveBatch(id);
    const file = this.resolveFile(batch, fileId);
    if (file.status === 'awaiting_file' && !this.receiving.has(file.id)) {
      this.fail(file, '浏览器未能完整读取并提交该视频。');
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

  private async writeVideo(request: IncomingMessage, path: string, expectedBytes: number): Promise<void> {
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
    await pipeline(request, count, createWriteStream(path, { flags: 'wx', mode: 0o600 }));
    if (bytes !== expectedBytes) throw new Error('视频流不完整');
  }

  private async drain(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      while (this.queue.length) {
        await this.scan(this.queue.shift()!);
      }
    } finally {
      this.running = false;
    }
  }

  private async scan({ batch, file, directory, path }: ScanJob): Promise<void> {
    file.status = 'running';
    try {
      const result = await this.analysis.analyze(path, { isTail: batch.tails.has(file.id) });
      file.durationSeconds = result.durationSeconds;
      file.estimatedValidSeconds = result.estimatedValidSeconds;
      file.longestInvalidSeconds = result.longestInvalidSeconds;
      file.issues.push(...result.issues);
      const review = await this.vision.review(path, result);
      file.issues.push(...review.issues);
      file.reviewCoverage = review.coverage;
      file.reviewNote = review.note;
      file.conclusion = file.issues.some((issue) => issue.severity === 'critical')
        ? 'rerecord'
        : file.issues.some((issue) => issue.severity === 'review') || review.coverage === 'vision_failed'
          ? 'review'
          : 'clear';
      file.status = 'completed';
    } catch (error) {
      const failure = error as Error & { durationSeconds?: number };
      file.durationSeconds = failure.durationSeconds;
      this.fail(file, failure.message || '视频无法读取或解码。');
    } finally {
      file.auditedAt = new Date().toISOString();
      await this.cleanup(directory);
      this.snapshot(batch);
    }
  }

  private fail(file: VideoFile, error: string): void {
    file.status = 'failed';
    file.error = error;
    file.auditedAt = new Date().toISOString();
  }

  private async cleanup(directory: string): Promise<void> {
    await rm(directory, { recursive: true, force: true }).catch(() => {
      this.logger.warn('预审暂存文件清理失败。');
    });
  }

  private snapshot(batch: Batch): VideoBatchSnapshot {
    const summary = {
      total: batch.files.length, completed: 0, failed: 0, skipped: 0, pending: 0, active: 0, issues: 0,
      estimatedDurationSeconds: 0, estimatedValidSeconds: 0,
    };
    for (const file of batch.files) {
      switch (file.status) {
        case 'awaiting_file':
        case 'queued':
          summary.pending++;
          break;
        case 'running':
          summary.active++;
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
    const complete = summary.pending + summary.active === 0;
    if (complete) batch.finishedAt ??= new Date().toISOString();
    return {
      id: batch.id,
      createdAt: batch.createdAt,
      finishedAt: batch.finishedAt,
      phase: complete ? 'completed' : summary.active || summary.completed ? 'running' : 'preparing',
      files: batch.files,
      summary,
    };
  }
}
