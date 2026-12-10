import { Injectable, Logger } from '@nestjs/common';

interface Entry {
  value: unknown;
  expiresAt: number;
  hits: number;
}

@Injectable()
export class CacheService {
  private readonly logger = new Logger(CacheService.name);
  private readonly store = new Map<string, Entry>();
  private readonly ttlMs = Math.max(0, Number(process.env.CACHE_TTL_SECONDS ?? 600)) * 1000;
  private readonly maxEntries = Math.max(1, Number(process.env.CACHE_MAX_ENTRIES ?? 200));

  get(key: string): unknown | undefined {
    const item = this.store.get(key);
    if (!item) return undefined;
    if (item.expiresAt < Date.now()) {
      this.store.delete(key);
      return undefined;
    }
    item.hits++;
    return item.value;
  }

  set(key: string, value: unknown): void {
    if (this.ttlMs <= 0) return;
    if (this.store.size >= this.maxEntries) {
      const oldest = this.store.keys().next().value;
      if (oldest) this.store.delete(oldest);
    }
    this.store.set(key, { value, expiresAt: Date.now() + this.ttlMs, hits: 0 });
  }

  clear(): void {
    this.store.clear();
  }

  stats() {
    return {
      size: this.store.size,
      ttlSeconds: this.ttlMs / 1000,
      maxEntries: this.maxEntries,
    };
  }
}
