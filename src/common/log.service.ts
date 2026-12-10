import { Injectable, Logger } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';

export interface UsageRecord {
  ts: string;
  feature: string;
  version: string;
  ok: boolean;
  durationMs: number;
  promptTokens?: number;
  completionTokens?: number;
  cacheHit?: boolean;
  retries?: number;
  error?: string;
  modelId?: string;
}

@Injectable()
export class LogService {
  private readonly logger = new Logger(LogService.name);
  private readonly dir = path.resolve(process.env.LOG_DIR || path.join(process.cwd(), 'logs'));
  private counters = {
    total: 0,
    success: 0,
    failed: 0,
    cacheHits: 0,
    retries: 0,
    promptTokens: 0,
    completionTokens: 0,
  };

  constructor() {
    try {
      fs.mkdirSync(this.dir, { recursive: true });
    } catch (e) {
      this.logger.warn(`无法创建日志目录 ${this.dir}: ${(e as Error).message}`);
    }
  }

  record(r: UsageRecord): void {
    const c = this.counters;
    c.total++;
    if (r.ok) c.success++;
    else c.failed++;
    if (r.cacheHit) c.cacheHits++;
    c.retries += r.retries || 0;
    c.promptTokens += r.promptTokens || 0;
    c.completionTokens += r.completionTokens || 0;

    const day = r.ts.slice(0, 10);
    const file = path.join(this.dir, `usage-${day}.jsonl`);
    try {
      fs.appendFileSync(file, JSON.stringify(r) + '\n', 'utf8');
    } catch (e) {
      this.logger.warn(`写日志失败: ${(e as Error).message}`);
    }
  }

  getStats() {
    return { ...this.counters, logDir: this.dir };
  }
}
