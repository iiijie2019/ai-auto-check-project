import { BadRequestException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { extname } from 'node:path';
import type { VideoFile } from './video-review.types';

const EXTENSIONS = new Set(['.mp4', '.mov', '.m4v', '.mkv', '.avi', '.webm', '.mts', '.m2ts']);
const CAMERAS = ['vst_left', 'vst_right', 'cv_upper', 'cv_lower'];

interface Chunk {
  session: string;
  number: number;
  cameras: Map<string, VideoFile[]>;
}

export function createInventory(manifest: unknown): { files: VideoFile[]; tails: Set<string> } {
  if (!Array.isArray(manifest) || !manifest.length) {
    throw new BadRequestException('请选择包含视频的文件夹。');
  }
  const files: VideoFile[] = [];
  const tails = new Set<string>();
  const paths = new Set<string>();
  const chunks = new Map<string, Chunk>();
  for (const entry of manifest) {
    if (typeof entry?.path !== 'string' || !Number.isSafeInteger(entry.size) || entry.size < 0) {
      throw new BadRequestException('视频清单中有无效的文件名或大小。');
    }
    const path = entry.path.replace(/\\/g, '/');
    const parts = path.split('/');
    const name = parts.at(-1);
    if (
      !name || path.includes('\0') || /^[a-z]:/i.test(path) ||
      parts.some((part) => !part || part === '.' || part === '..') ||
      !EXTENSIONS.has(extname(name).toLowerCase()) || paths.has(path)
    ) {
      throw new BadRequestException(`无法使用该视频路径：${path}`);
    }
    paths.add(path);
    const file: VideoFile = {
      id: randomUUID(),
      path,
      name,
      size: entry.size,
      status: 'awaiting_file',
      mode: 'standalone',
      issues: [],
    };
    files.push(file);
    addToChunk(file, parts, chunks);
  }
  const lastChunks = new Map<string, number>();
  for (const chunk of chunks.values()) {
    const last = lastChunks.get(chunk.session) ?? -1;
    lastChunks.set(chunk.session, Math.max(last, chunk.number));
  }
  for (const chunk of chunks.values()) {
    const primary = chunk.cameras.get('vst_left') ?? [];
    const inventory = [...chunk.cameras.values()].flat();
    const missing = CAMERAS.filter((camera) =>
      !chunk.cameras.get(camera)?.some((video) => video.size > 0),
    );
    if (missing.length) {
      (primary[0] ?? inventory[0]).issues.push({
        type: 'camera_missing',
        label: '机位缺失或文件为空',
        severity: 'review',
        evidence: `未找到可用的 ${missing.join('、')}`,
        source: 'inventory',
      });
    }
    if (chunk.number === lastChunks.get(chunk.session)) {
      for (const file of primary) tails.add(file.id);
    }
  }
  for (const file of files) {
    if (file.size === 0) {
      file.status = 'failed';
      file.error = '视频文件为零字节。';
    } else if (file.mode === 'inventory') {
      file.status = 'skipped';
    }
    if (file.status !== 'awaiting_file') file.auditedAt = new Date().toISOString();
  }
  return { files, tails };
}

function addToChunk(file: VideoFile, parts: string[], chunks: Map<string, Chunk>): void {
  const index = parts.map((part) => /^chunk_\d+$/i.test(part)).lastIndexOf(true);
  if (index < 0) return;
  const camera = parts
    .slice(index + 1)
    .map((part) => /^(vst_left|vst_right|cv_upper|cv_lower)(?:[._ -]|$)/i.exec(part)?.[1])
    .find(Boolean)?.toLowerCase();
  if (!camera) return;

  const chunkPath = parts.slice(0, index + 1).join('/');
  const chunk = chunks.get(chunkPath) ?? {
    session: parts.slice(0, index).join('/'),
    number: Number(parts[index].split('_')[1]),
    cameras: new Map<string, VideoFile[]>(),
  };
  const cameraFiles = chunk.cameras.get(camera) ?? [];
  cameraFiles.push(file);
  chunk.cameras.set(camera, cameraFiles);
  chunks.set(chunkPath, chunk);
  file.mode = camera === 'vst_left' ? 'left' : 'inventory';
}
