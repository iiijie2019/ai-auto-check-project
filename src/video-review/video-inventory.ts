import { BadRequestException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { extname } from 'node:path';
import type { VideoCamera, VideoChunkInventory, VideoFile } from './video-review.types';

const EXTENSIONS = new Set(['.mp4', '.mov', '.m4v', '.mkv', '.avi', '.webm', '.mts', '.m2ts']);
const CAMERAS: readonly VideoCamera[] = ['vst_left', 'vst_right', 'cv_upper', 'cv_lower'];
const CHUNK_PREFIX = /^chunk/i;
const chunkOrder = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

interface Chunk {
  session: string;
  order: string;
  files: VideoFile[];
  availableCameras: Set<VideoCamera>;
}

function normalizePath(value: string): string {
  const path = value.replace(/\\/g, '/');
  if (path.includes('\0') || /^[a-z]:/i.test(path) ||
      path.split('/').some((part) => !part || part === '.' || part === '..')) {
    throw new BadRequestException('采集清单中有无效的相对路径。');
  }
  return path;
}

export function createInventory(manifest: unknown, chunkPaths: unknown = []): {
  files: VideoFile[];
  tails: Set<string>;
  chunks: VideoChunkInventory[];
} {
  if (!Array.isArray(manifest)) {
    throw new BadRequestException('请选择最外层采集文件夹。');
  }
  if (!Array.isArray(chunkPaths)) {
    throw new BadRequestException('采集分片清单格式无效。');
  }
  if (!manifest.length && !chunkPaths.length) {
    throw new BadRequestException('请选择最外层采集文件夹。');
  }

  const files: VideoFile[] = [];
  const tails = new Set<string>();
  const paths = new Set<string>();
  const byPath = new Map<string, Chunk>();
  const lastChunkOrder = new Map<string, string>();
  const registerChunk = (session: string, chunkName: string): Chunk => {
    const path = session + '/' + chunkName;
    let chunk = byPath.get(path);
    if (!chunk) {
      const order = chunkName.replace(CHUNK_PREFIX, '').replace(/^[_ -]+/, '');
      chunk = { session, order, files: [], availableCameras: new Set() };
      byPath.set(path, chunk);
      const lastOrder = lastChunkOrder.get(session);
      if (lastOrder === undefined || chunkOrder.compare(order, lastOrder) > 0) {
        lastChunkOrder.set(session, order);
      }
    }
    return chunk;
  };

  // A chunk may contain timestamp metadata but no video files.
  for (const value of chunkPaths) {
    if (typeof value !== 'string') {
      throw new BadRequestException('采集分片清单中有无效的分片路径。');
    }
    const parts = normalizePath(value).split('/');
    if (parts.length !== 2 || !CHUNK_PREFIX.test(parts[1])) {
      throw new BadRequestException('采集分片清单中有无效的分片路径。');
    }
    registerChunk(parts[0], parts[1]);
  }

  for (const entry of manifest) {
    if (typeof entry?.path !== 'string' || !Number.isSafeInteger(entry.size) || entry.size < 0) {
      throw new BadRequestException('视频清单中有无效的文件名或大小。');
    }
    const path = normalizePath(entry.path);
    const parts = path.split('/');
    if (parts.length !== 4) continue;

    const [session, chunkName, cameraName, name] = parts;
    const camera = CAMERAS.find((value) => value === cameraName.toLowerCase());
    if (!CHUNK_PREFIX.test(chunkName) || !camera || !EXTENSIONS.has(extname(name).toLowerCase())) continue;
    if (paths.has(path)) {
      throw new BadRequestException(`视频路径重复：${path}`);
    }
    paths.add(path);

    const empty = entry.size === 0;
    const primary = camera === 'vst_left';
    const file: VideoFile = {
      id: randomUUID(),
      path,
      name,
      camera,
      size: entry.size,
      status: primary ? (empty ? 'failed' : 'awaiting_file') : 'inventory_only',
      mode: primary ? 'left' : 'camera',
      issues: [],
      ...(empty && { error: '视频文件为零字节。' }),
      ...(primary && empty && { auditedAt: new Date().toISOString() }),
    };
    files.push(file);

    const chunk = registerChunk(session, chunkName);
    chunk.files.push(file);
    if (!empty) chunk.availableCameras.add(camera);
  }

  if (!byPath.size) {
    throw new BadRequestException('未找到分片目录中的四机位视频，请选择最外层采集文件夹。');
  }

  const chunks: VideoChunkInventory[] = [];
  for (const [path, chunk] of [...byPath].sort(([left], [right]) => chunkOrder.compare(left, right))) {
    const missingCameras = CAMERAS.filter((camera) => !chunk.availableCameras.has(camera));
    chunks.push({ path, videoCount: chunk.files.length, missingCameras });
    if (missingCameras.length && chunk.files.length) {
      const representative = chunk.files.find((file) => file.camera === 'vst_left' && file.size > 0)
        ?? chunk.files.find((file) => file.size > 0)
        ?? chunk.files[0];
      representative.issues.push({
        type: 'camera_missing',
        label: '机位缺失或文件为空',
        severity: 'review',
        evidence: `未找到可用的 ${missingCameras.join('、')}`,
        source: 'inventory',
      });
    }
    if (chunkOrder.compare(chunk.order, lastChunkOrder.get(chunk.session)!) === 0) {
      for (const file of chunk.files) {
        if (file.mode === 'left') tails.add(file.id);
      }
    }
  }
  return { files, tails, chunks };
}
