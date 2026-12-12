import { Injectable } from '@nestjs/common';
import { execFile, spawn } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { promisify } from 'node:util';
import { VideoAnalysis, VideoIssue } from './video-review.types';

const exec = promisify(execFile);
const samplesPerSecond = 1;
const sampleInterval = 1 / samplesPerSecond;
const minimumStaticSeconds = 3;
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

type FrameIssueCode = 'black' | 'dark' | 'blur' | 'static';

interface TimeRange {
  startSeconds: number;
  endSeconds: number;
}

type AnalysisIssue = VideoIssue & TimeRange;

interface FrameMetrics {
  brightness: number;
  sharpness?: number;
  motion?: number;
  skin: number;
  highlight?: number;   // 显著亮于平均值的像素占比（手机屏、灯光等高光）
  contrast?: number;    // 亮度跨度：最亮 - 最暗
  centeredAperture: boolean;
}

interface PixelBounds {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export class VideoDecodeError extends Error {
  constructor(message: string, readonly durationSeconds?: number) {
    super(message);
    this.name = 'VideoDecodeError';
  }
}

const findingRules: Record<FrameIssueCode, { label: string; evidence: string }> = {
  black: { label: '黑屏', evidence: '采样画面灰度均值低于 15，且缺少画面内容（对比度/高光均不足）。' },
  dark: { label: '欠曝', evidence: '采样画面整体偏暗（灰度均值低于 30），但仍可辨识画面内容。' },
  blur: { label: '疑似遮挡或失焦', evidence: '采样画面拉普拉斯方差低于 40，需结合画面复核。' },
  static: {
    label: '疑似长时间静止',
    evidence: '采样画面连续低运动且肤色信号较少，需复核实际作业状态。',
  },
};
const ruleCodes = Object.keys(findingRules) as FrameIssueCode[];

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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
  const scale = Math.min(1, 480 / width, 854 / height);
  return { width: Math.max(1, Math.floor(width * scale)), height: Math.max(1, Math.floor(height * scale)) };
}

function findCenteredAperture(gray: Uint8Array, width: number, height: number): PixelBounds | undefined {
  const darkEdge = 16;
  const middleColumn = Math.floor(width / 2);
  const middleRow = Math.floor(height / 2) * width;
  if (gray[middleColumn] > darkEdge || gray[(height - 1) * width + middleColumn] > darkEdge ||
      gray[middleRow] > darkEdge || gray[middleRow + width - 1] > darkEdge) return;

  const step = Math.max(1, Math.floor(Math.min(width, height) / 100));
  let left = width;
  let right = -1;
  let top = height;
  let bottom = -1;
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      if (gray[y * width + x] <= darkEdge) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = y;
    }
  }

  const radiusX = (right - left) / 2;
  const radiusY = (bottom - top) / 2;
  const centerX = (left + right) / 2;
  const centerY = (top + bottom) / 2;
  if (Math.min(radiusX, radiusY) < 5 * step ||
      radiusX < 0.6 * radiusY || radiusY < 0.6 * radiusX ||
      left < 0.035 * width || right >= 0.965 * width ||
      top < 0.035 * height || bottom >= 0.965 * height ||
      Math.abs(centerX - width / 2) > 0.1 * width ||
      Math.abs(centerY - height / 2) > 0.1 * height ||
      4 * radiusX * radiusY > 0.72 * width * height) {
    return;
  }

  // 圆形开口外接矩形的四角应仍是黑色，矩形画中画和单侧遮挡走普通检测。
  for (const dx of [-0.86, 0.86]) {
    for (const dy of [-0.86, 0.86]) {
      const x = Math.round(centerX + dx * radiusX);
      const y = Math.round(centerY + dy * radiusY);
      if (gray[y * width + x] > darkEdge) return;
    }
  }

  // 使用内接区域，避免黑边及其高反差轮廓影响亮度、清晰度和活动量。
  return {
    left: Math.ceil(centerX - 0.65 * radiusX),
    right: Math.floor(centerX + 0.65 * radiusX) + 1,
    top: Math.ceil(centerY - 0.65 * radiusY),
    bottom: Math.floor(centerY + 0.65 * radiusY) + 1,
  };
}

function classifyFrame(
  rgb: Buffer,
  gray: Uint8Array,
  previous: Uint8Array | undefined,
  width: number,
  height: number,
): { active: Set<FrameIssueCode>; metrics: FrameMetrics } {
  for (let pixel = 0, channel = 0; pixel < gray.length; pixel++, channel += 3) {
    gray[pixel] = (77 * rgb[channel] + 150 * rgb[channel + 1] + 29 * rgb[channel + 2] + 128) >> 8;
  }
  const aperture = findCenteredAperture(gray, width, height);
  const bounds = aperture ?? { left: 0, right: width, top: 0, bottom: height };
  const pixelCount = (bounds.right - bounds.left) * (bounds.bottom - bounds.top);
  let brightness = 0;
  let motion = 0;
  let skinPixels = 0;
  let minLuma = 255;
  let maxLuma = 0;
  for (let y = bounds.top; y < bounds.bottom; y++) {
    for (let pixel = y * width + bounds.left; pixel < y * width + bounds.right; pixel++) {
      const luma = gray[pixel];
      brightness += luma;
      if (luma < minLuma) minLuma = luma;
      if (luma > maxLuma) maxLuma = luma;
      if (previous) motion += Math.abs(luma - previous[pixel]);
      const channel = pixel * 3;
      const red = rgb[channel];
      const green = rgb[channel + 1];
      const blue = rgb[channel + 2];
      if (red > 95 && green > 40 && blue > 20 && red > green && red > blue &&
          red - green > 15 && red - Math.min(green, blue) > 15) {
        skinPixels++;
      }
    }
  }

  const mean = brightness / pixelCount;
  // 高光像素：亮度明显高于均值（+40）的点，手机屏/灯光/反光都算
  let highlightPixels = 0;
  for (let y = bounds.top; y < bounds.bottom; y++) {
    for (let pixel = y * width + bounds.left; pixel < y * width + bounds.right; pixel++) {
      if (gray[pixel] > mean + 40) highlightPixels++;
    }
  }

  const active = new Set<FrameIssueCode>();
  const metrics: FrameMetrics = {
    brightness: mean,
    sharpness: laplacianVariance(gray, width, bounds),
    motion: previous ? motion / pixelCount : undefined,
    skin: skinPixels / pixelCount,
    highlight: highlightPixels / pixelCount,
    contrast: maxLuma - minLuma,
    centeredAperture: Boolean(aperture),
  };

  // 黑屏判定：亮度低「且」画面缺少内容。
  // 真正的黑屏：对比度极小、几乎没有高光；昏暗但有作业（手机屏、手部反光）不该算黑屏。
  const hasContent = (metrics.contrast ?? 0) >= 45 && (metrics.highlight ?? 0) >= 0.001;
  if (metrics.brightness < 15 && !hasContent) {
    active.add('black');
    return { active, metrics };
  }
  if (metrics.brightness <= 30) active.add('dark');
  // 暗光下拉普拉斯方差天然偏低，降低失焦判定阈值；对比度高说明画面有细节，进一步豁免
  const richContrast = (metrics.contrast ?? 0) >= 60 && (metrics.highlight ?? 0) >= 0.003;
  const blurThreshold = metrics.brightness < 30 ? (richContrast ? 12 : 18) : 40;
  if (metrics.sharpness !== undefined && metrics.sharpness < blurThreshold) active.add('blur');
  // 暗光下肤色 RGB 阈值难触发，静帧判定改看「有高光 or 有运动」，不强制肤色
  const hasSignal = (metrics.highlight ?? 0) >= 0.001 || (metrics.skin ?? 0) >= 0.03;
  if (metrics.brightness > 30 && metrics.motion !== undefined && metrics.motion < 1.2 && !hasSignal) {
    active.add('static');
  }
  return { active, metrics };
}

function laplacianVariance(gray: Uint8Array, width: number, bounds: PixelBounds): number | undefined {
  const innerWidth = bounds.right - bounds.left - 2;
  const innerHeight = bounds.bottom - bounds.top - 2;
  if (innerWidth <= 0 || innerHeight <= 0) return;
  let sum = 0;
  let squares = 0;
  for (let y = bounds.top + 1; y < bounds.bottom - 1; y++) {
    for (let pixel = y * width + bounds.left + 1; pixel < y * width + bounds.right - 1; pixel++) {
      const value = gray[pixel - 1] + gray[pixel + 1] + gray[pixel - width] + gray[pixel + width] - 4 * gray[pixel];
      sum += value;
      squares += value * value;
    }
  }
  const count = innerWidth * innerHeight;
  return squares / count - (sum / count) ** 2;
}

class Findings {
  readonly issues: AnalysisIssue[] = [];
  private readonly open = new Map<FrameIssueCode, TimeRange & { sample: FrameMetrics }>();

  sample(
    active: Set<FrameIssueCode>,
    startSeconds: number,
    endSeconds: number,
    metrics: FrameMetrics,
  ): void {
    for (const code of ruleCodes) {
      if (!active.has(code)) {
        this.finish(code);
        continue;
      }
      const current = this.open.get(code);
      if (current) current.endSeconds = endSeconds;
      else this.open.set(code, { startSeconds, endSeconds, sample: metrics });
    }
  }

  complete(): AnalysisIssue[] {
    for (const code of ruleCodes) this.finish(code);
    return this.issues.sort((a, b) => a.startSeconds - b.startSeconds);
  }

  private finish(code: FrameIssueCode) {
    const range = this.open.get(code);
    if (!range) return;
    this.open.delete(code);
    if (code === 'static' && range.endSeconds - range.startSeconds < minimumStaticSeconds) return;

    const { startSeconds, endSeconds, sample } = range;
    const metrics = [
      `亮度 ${sample.brightness.toFixed(1)}`,
      sample.contrast === undefined ? undefined : `亮度跨度 ${sample.contrast}`,
      sample.highlight === undefined ? undefined : `高光占比 ${(sample.highlight * 100).toFixed(2)}%`,
      sample.sharpness === undefined ? undefined : `清晰度方差 ${sample.sharpness.toFixed(1)}`,
      sample.motion === undefined ? undefined : `灰度帧差 ${sample.motion.toFixed(2)}`,
      `肤色像素 ${(sample.skin * 100).toFixed(1)}%`,
    ].filter(Boolean);
    const rule = findingRules[code];
    this.issues.push({
      type: code,
      label: rule.label,
      evidence: `${rule.evidence}${sample.centeredAperture ? '已排除正常圆形黑边。' : ''}片段起点采样 ${metrics.join('，')}。`,
      source: 'rule',
      severity: 'review',
      startSeconds,
      endSeconds,
    });
  }
}

function measureIssues(issues: AnalysisIssue[]): { invalidSeconds: number; longestInvalidSeconds: number } {
  const ranges: TimeRange[] = [];
  for (const issue of issues) {
    const recent = ranges.at(-1);
    if (recent && issue.startSeconds <= recent.endSeconds) {
      recent.endSeconds = Math.max(recent.endSeconds, issue.endSeconds);
    } else {
      ranges.push({ startSeconds: issue.startSeconds, endSeconds: issue.endSeconds });
    }
  }
  let invalidSeconds = 0;
  let longestInvalidSeconds = 0;
  for (const range of ranges) {
    const seconds = range.endSeconds - range.startSeconds;
    invalidSeconds += seconds;
    longestInvalidSeconds = Math.max(longestInvalidSeconds, seconds);
  }
  return { invalidSeconds, longestInvalidSeconds };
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

  async analyze(filePath: string, options: { isTail?: boolean } = {}): Promise<VideoAnalysis> {
    const info = await this.probe(filePath);
    let issues: AnalysisIssue[];
    try {
      issues = await this.inspectFrames(filePath, info);
    } catch (error) {
      throw new VideoDecodeError(message(error), info.durationSeconds);
    }
    const { invalidSeconds, longestInvalidSeconds } = measureIssues(issues);
    const short = info.durationSeconds < tailThresholdSeconds;
    for (const issue of issues) {
      if (issue.type === 'black' && issue.startSeconds === 0 && issue.endSeconds === info.durationSeconds) {
        issue.severity = 'critical';
      }
    }
    if (short) {
      issues.unshift({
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
      estimatedValidSeconds: short ? 0 : Math.max(0, info.durationSeconds - invalidSeconds),
      longestInvalidSeconds,
      issues,
    };
  }

  async evidence(filePath: string, seconds: number[]): Promise<Array<{ seconds: number; jpeg: Buffer }>> {
    const frames: Array<{ seconds: number; jpeg: Buffer }> = [];
    for (const timestamp of new Set(seconds)) {
      if (!Number.isFinite(timestamp) || timestamp < 0) continue;
      const { stdout } = await exec(this.ffmpeg, [
        '-hide_banner', '-loglevel', 'error', ...mediaInputOptions,
        '-ss', String(timestamp), '-i', filePath, '-map', '0:V:0', '-frames:v', '1',
        '-vf', "scale=w='min(640,iw)':h='min(640,ih)':force_original_aspect_ratio=decrease",
        '-c:v', 'mjpeg', '-f', 'image2pipe', 'pipe:1',
      ], { encoding: 'buffer', timeout: 20_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true });
      if (stdout.length) frames.push({ seconds: timestamp, jpeg: stdout });
    }
    return frames;
  }

  private async probe(filePath: string): Promise<VideoInfo> {
    try {
      const { stdout } = await exec(this.ffprobe, [
        '-v', 'error', ...mediaInputOptions, '-select_streams', 'V:0',
        '-show_entries', 'stream=width,height,duration:format=duration', '-of', 'json', filePath,
      ], { timeout: 15_000, maxBuffer: 512 * 1024, windowsHide: true });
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
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new Error('无法启动 FFprobe，请检查视频检测环境。');
      }
    }
    throw new Error('无法读取视频轨道和时长，文件可能损坏或格式不受支持。');
  }

  private async inspectFrames(filePath: string, info: VideoInfo): Promise<AnalysisIssue[]> {
    const { width, height } = sampledDimensions(info.width, info.height);
    const child = spawn(this.ffmpeg, [
      '-hide_banner', '-nostdin', '-loglevel', 'error', '-xerror', ...mediaInputOptions,
      '-threads', '2', '-err_detect', 'explode', '-noautorotate', '-i', filePath,
      '-map', '0:V:0', '-an', '-sn', '-dn', '-filter_threads', '1',
      '-vf', `setpts=PTS-STARTPTS,fps=${samplesPerSecond}:start_time=0:eof_action=pass,scale=${width}:${height}:flags=area`,
      '-threads', '1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1',
    ], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });

    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, 15 * 60 * 1_000);
    timeout.unref();
    child.stderr.resume();
    const finished = new Promise<Error | undefined>((resolve) => {
      child.once('error', (error) => resolve(new Error(`无法启动 FFmpeg：${message(error)}`)));
      child.once('close', (code) => {
        if (timedOut) resolve(new Error('视频解码超时，请单独重试此文件。'));
        else if (code !== 0) resolve(new Error('视频解码失败，文件可能损坏或编码不受支持。'));
        else resolve(undefined);
      });
    });

    const frame = Buffer.allocUnsafe(width * height * 3);
    let gray = new Uint8Array(width * height);
    let previous = new Uint8Array(width * height);
    let frameBytes = 0;
    let samples = 0;
    const findings = new Findings();

    try {
      for await (const chunk of child.stdout) {
        for (let offset = 0; offset < chunk.length;) {
          const copied = chunk.copy(frame, frameBytes, offset);
          frameBytes += copied;
          offset += copied;
          if (frameBytes < frame.length) continue;

          const startSeconds = samples * sampleInterval;
          if (startSeconds < info.durationSeconds) {
            const { active, metrics } = classifyFrame(frame, gray, samples ? previous : undefined, width, height);
            findings.sample(active, startSeconds, Math.min(startSeconds + sampleInterval, info.durationSeconds), metrics);
            [gray, previous] = [previous, gray];
          }
          samples++;
          frameBytes = 0;
        }
      }
      const failure = await finished;
      if (failure) throw failure;
      if (!samples || frameBytes > 0 || samples * sampleInterval < info.durationSeconds - sampleInterval) {
        throw new Error('视频解码提前结束，无法完成全片检查。');
      }
      return findings.complete();
    } finally {
      clearTimeout(timeout);
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await finished;
    }
  }
}
