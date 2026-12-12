import { Injectable } from '@nestjs/common';
import { execFile } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { VideoAnalysis, VideoFrameSample, VideoIssue } from './video-review.types';

const exec = promisify(execFile);
const tailThresholdSeconds = 180;
const mediaInputOptions = [
  '-protocol_whitelist', 'file,pipe',
  '-format_whitelist', 'mov,mp4,m4a,3gp,3g2,mj2,m4v,matroska,webm,avi,mpeg,mpegts',
];

interface VideoInfo {
  width: number;
  height: number;
  durationSeconds: number;
}

export class VideoDecodeError extends Error {
  constructor(message: string, readonly durationSeconds?: number) {
    super(message);
    this.name = 'VideoDecodeError';
  }
}

function bundledPath(moduleName: string): string | undefined {
  try {
    const executable: unknown = require(moduleName).path;
    if (typeof executable !== 'string') return undefined;
    accessSync(executable, constants.X_OK);
    return executable;
  } catch {
    return undefined;
  }
}

function sampledDimensions(width: number, height: number) {
  const scale = Math.min(1, 640 / width, 854 / height);
  return { width: Math.max(1, Math.floor(width * scale)), height: Math.max(1, Math.floor(height * scale)) };
}

@Injectable()
export class VideoAnalysisService {
  private readonly ffmpeg = process.env.VIDEO_FFMPEG_PATH?.trim() || bundledPath('@ffmpeg-installer/ffmpeg') || 'ffmpeg';
  private readonly ffprobe = process.env.VIDEO_FFPROBE_PATH?.trim() || bundledPath('@ffprobe-installer/ffprobe') || 'ffprobe';

  async checkAvailability(): Promise<void> {
    try {
      await Promise.all([
        exec(this.ffmpeg, ['-version'], { timeout: 5_000, windowsHide: true }),
        exec(this.ffprobe, ['-version'], { timeout: 5_000, windowsHide: true }),
      ]);
    } catch {
      throw new Error('无法启动 FFmpeg 或 FFprobe。请安装这两个程序，或检查 VIDEO_FFMPEG_PATH 和 VIDEO_FFPROBE_PATH。');
    }
  }

  async analyze(filePath: string, options: { isTail?: boolean; signal?: AbortSignal; evidenceDirectory?: string } = {}): Promise<VideoAnalysis> {
    const { signal, evidenceDirectory } = options;
    const info = await this.probe(filePath, signal);
    const frames = await this.decode(filePath, info, signal, evidenceDirectory);

    const issues: VideoIssue[] = [];
    const short = info.durationSeconds < tailThresholdSeconds;
    if (short) {
      issues.push({
        type: 'short_tail',
        label: options.isTail ? '短尾片' : '分片时长不足',
        evidence: options.isTail
          ? '场次尾片不足 180 秒，有效时长按话术记为 0，建议单列。'
          : '视频不足 180 秒，有效时长按话术记为 0。',
        source: 'rule',
        severity: options.isTail ? 'info' : 'review',
        startSeconds: 0,
        endSeconds: info.durationSeconds,
      });
    }
    return {
      durationSeconds: info.durationSeconds,
      issues,
      frames,
    };
  }

  private async probe(filePath: string, signal?: AbortSignal): Promise<VideoInfo> {
    try {
      const { stdout } = await exec(this.ffprobe, [
        '-v', 'error', ...mediaInputOptions, '-select_streams', 'V:0',
        '-show_entries', 'stream=width,height,duration:format=duration', '-of', 'json', filePath,
      ], { timeout: 15_000, maxBuffer: 512 * 1024, windowsHide: true, signal });
      const metadata = JSON.parse(stdout);
      const stream = metadata.streams?.[0];
      const width = Number(stream?.width);
      const height = Number(stream?.height);
      const durationSeconds = [stream?.duration, metadata.format?.duration]
        .map(Number)
        .find((duration) => Number.isFinite(duration) && duration > 0);
      if (Number.isSafeInteger(width) && width > 0 && Number.isSafeInteger(height) && height > 0 && durationSeconds) {
        return { width, height, durationSeconds };
      }
    } catch (error) {
      signal?.throwIfAborted();
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new Error('无法启动 FFprobe，请检查视频检测环境。');
      }
    }
    throw new Error('无法读取视频轨道和时长，文件可能损坏或格式不受支持。');
  }

  private async decode(
    filePath: string, info: VideoInfo, signal?: AbortSignal, evidenceDirectory?: string,
  ): Promise<VideoFrameSample[] | undefined> {
    const { width, height } = sampledDimensions(info.width, info.height);
    const output = evidenceDirectory ? [
      '-vf', `setpts=PTS-STARTPTS,fps=1:start_time=0:eof_action=pass,scale=${width}:${height}:flags=area`,
      '-threads', '1', '-c:v', 'mjpeg', '-q:v', '4', '-f', 'image2', '-start_number', '0',
      join(evidenceDirectory, 'review-frame-%08d.jpg'),
    ] : ['-f', 'null', '-'];
    try {
      await exec(this.ffmpeg, [
        '-hide_banner', '-nostdin', '-loglevel', 'error', '-xerror', ...mediaInputOptions,
        '-threads', '2', '-err_detect', 'explode', '-noautorotate', '-i', filePath,
        '-map', '0:V:0', '-an', '-sn', '-dn', '-filter_threads', '1', ...output,
      ], { timeout: 15 * 60_000, maxBuffer: 512 * 1024, windowsHide: true, signal, killSignal: 'SIGKILL' });
    } catch (error) {
      signal?.throwIfAborted();
      const failure = error as NodeJS.ErrnoException & { killed?: boolean };
      const note = failure.code === 'ENOENT' ? '无法启动 FFmpeg，请检查视频检测环境。'
        : failure.killed ? '视频解码超时，请单独重试此文件。' : '视频解码或抽帧失败，文件可能损坏或编码不受支持。';
      throw new VideoDecodeError(note, info.durationSeconds);
    }
    if (!evidenceDirectory) return;

    const maximum = Math.ceil(info.durationSeconds);
    const names = await readdir(evidenceDirectory);
    signal?.throwIfAborted();
    return names.flatMap((name) => {
      const match = /^review-frame-(\d{8})\.jpg$/.exec(name);
      if (!match) return [];
      const second = Number(match[1]);
      return second < maximum ? [{ path: join(evidenceDirectory, name), second }] : [];
    }).sort((a, b) => a.second - b.second);
  }
}
