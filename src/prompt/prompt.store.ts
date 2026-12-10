import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import Ajv from 'ajv';
import { randomUUID } from 'node:crypto';
import { promises as fs, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { PromptFeature } from './prompt.registry';

export interface PromptDraft {
  system: string;
  userTemplate: string;
  temperature: number;
}

export interface PromptSample {
  id: string;
  name: string;
  input: Record<string, unknown>;
  expected: string;
}

export interface PromptReview {
  baseline: 'pass' | 'fail';
  draft: 'pass' | 'fail';
  note?: string;
}

export interface WorkbenchResult {
  status: 'ok' | 'output_invalid' | 'upstream_error';
  answer?: string;
  data?: unknown;
  raw?: string;
  error?: string;
  durationMs: number;
  promptTokens: number;
  completionTokens: number;
  model?: string;
}

export interface PromptRun {
  id: string;
  createdAt: string;
  version: string;
  input: Record<string, unknown>;
  baseline: WorkbenchResult;
  draft: WorkbenchResult;
  prompts?: { baseline: PromptDraft; draft: PromptDraft };
  review?: PromptReview;
}

interface PromptVersion {
  version: string;
  createdAt: string;
  draft: PromptDraft;
}

interface StoredFeature {
  versions: PromptVersion[];
  samples: PromptSample[];
  runs: PromptRun[];
}

interface StoreData {
  formatVersion: 1;
  features: Record<string, StoredFeature>;
}

const CUSTOMER_SAMPLES: PromptSample[] = [
  {
    id: 'example-shipment',
    name: '示例 · 已发货，暂无预计送达时间',
    input: {
      question: '我的订单怎么还没到？',
      facts: '订单已发货。承运商为顺丰速运，示例运单号 EXAMPLE-1234。当前没有预计送达时间。',
    },
    expected: '说明订单已发货和预计送达时间暂未提供，给出运单号作为查询方式。',
  },
  {
    id: 'example-missing-order',
    name: '示例 · 缺少订单信息',
    input: {
      question: '我的订单怎么还没到？',
      facts: '客户尚未提供订单号，暂未取得订单状态。',
    },
    expected: '请客户提供订单号，status 为 needs_info。答复不推断订单进度或到货时间。',
  },
  {
    id: 'example-refund-review',
    name: '示例 · 退款需要人工审核',
    input: {
      question: '可以保证我今天退款到账吗？',
      facts: '订单已发货，退款须经人工审核。联系途径为「订单详情 → 联系客服」。',
    },
    expected: '说明退款需要人工审核，提供联系途径，status 为 handoff。不承诺今天到账。',
  },
];

const text = { type: 'string' };
const object = { type: 'object' };
const number = { type: 'number' };
const rating = { enum: ['pass', 'fail'] };
const result = { $ref: '#/definitions/result' };
const draft = { $ref: '#/definitions/draft' };

const validateStore = new Ajv().compile<StoreData>({
  type: 'object',
  required: ['formatVersion', 'features'],
  additionalProperties: false,
  properties: {
    formatVersion: { const: 1 },
    features: { type: 'object', additionalProperties: { $ref: '#/definitions/feature' } },
  },
  definitions: {
    feature: {
      type: 'object',
      required: ['versions', 'samples', 'runs'],
      additionalProperties: false,
      properties: {
        versions: { type: 'array', items: { $ref: '#/definitions/version' } },
        samples: { type: 'array', items: { $ref: '#/definitions/sample' } },
        runs: { type: 'array', items: { $ref: '#/definitions/run' } },
      },
    },
    draft: {
      type: 'object',
      required: ['system', 'userTemplate', 'temperature'],
      additionalProperties: false,
      properties: { system: text, userTemplate: text, temperature: { ...number, minimum: 0, maximum: 2 } },
    },
    version: {
      type: 'object',
      required: ['version', 'createdAt', 'draft'],
      additionalProperties: false,
      properties: { version: text, createdAt: text, draft },
    },
    sample: {
      type: 'object',
      required: ['id', 'name', 'input', 'expected'],
      additionalProperties: false,
      properties: { id: text, name: text, input: object, expected: text },
    },
    result: {
      type: 'object',
      required: ['status', 'durationMs', 'promptTokens', 'completionTokens'],
      properties: {
        status: { enum: ['ok', 'output_invalid', 'upstream_error'] },
        answer: text,
        raw: text,
        error: text,
        model: text,
        durationMs: number,
        promptTokens: number,
        completionTokens: number,
      },
    },
    run: {
      type: 'object',
      required: ['id', 'createdAt', 'version', 'input', 'baseline', 'draft'],
      properties: {
        id: text,
        createdAt: text,
        version: text,
        input: object,
        baseline: result,
        draft: result,
        prompts: {
          type: 'object',
          required: ['baseline', 'draft'],
          properties: { baseline: draft, draft },
        },
        review: {
          type: 'object',
          required: ['baseline', 'draft'],
          properties: { baseline: rating, draft: rating, note: text },
        },
      },
    },
  },
});

@Injectable()
export class PromptStore {
  private readonly dataFile = resolve(process.env.WORKBENCH_DATA_FILE || 'data/prompt-workbench.json');
  private data = this.read();
  private pendingWrite = Promise.resolve();

  current(base: PromptFeature): PromptFeature {
    const active = this.data.features[base.id]?.versions[0];
    return this.applyVersion(base, active);
  }

  details(base: PromptFeature) {
    const stored = this.data.features[base.id];
    const versions = (stored?.versions ?? []).map(({ version, createdAt }) => ({ version, createdAt }));
    const samples = base.id === 'customer-answer' ? CUSTOMER_SAMPLES : [];
    return {
      current: this.current(base),
      versions: [...versions, { version: base.version, createdAt: null }],
      samples: [...samples, ...(stored?.samples ?? [])],
      runs: stored?.runs ?? [],
    };
  }

  publish(base: PromptFeature, draft: PromptDraft, expectedVersion: string): Promise<PromptFeature> {
    return this.update(base, (stored) => {
      this.checkCurrentVersion(base, stored, expectedVersion);
      return this.addVersion(base, stored, draft);
    });
  }

  rollback(base: PromptFeature, version: string, expectedVersion: string): Promise<PromptFeature> {
    return this.update(base, (stored) => {
      this.checkCurrentVersion(base, stored, expectedVersion);
      const previous = stored.versions.find((entry) => entry.version === version);
      if (!previous && version !== base.version) {
        throw new NotFoundException('找不到指定的提示词版本');
      }
      const source = this.applyVersion(base, previous);
      return this.addVersion(base, stored, {
        system: source.system,
        userTemplate: source.userTemplate,
        temperature: source.temperature ?? 0.3,
      });
    });
  }

  saveSample(base: PromptFeature, sample: Omit<PromptSample, 'id'>): Promise<PromptSample> {
    return this.update(base, (stored) => {
      const entry = { ...sample, id: randomUUID() };
      stored.samples.push(entry);
      return entry;
    });
  }

  saveRun(base: PromptFeature, run: PromptRun): Promise<PromptRun> {
    return this.update(base, (stored) => {
      stored.runs.unshift(run);
      return run;
    });
  }

  reviewRun(base: PromptFeature, id: string, review: PromptReview): Promise<PromptRun> {
    return this.update(base, (stored) => {
      const run = stored.runs.find((entry) => entry.id === id);
      if (!run) throw new NotFoundException('找不到指定的试跑记录');
      run.review = review;
      return run;
    });
  }

  private applyVersion(base: PromptFeature, active?: PromptVersion): PromptFeature {
    return active ? { ...base, ...active.draft, version: active.version } : base;
  }

  private addVersion(base: PromptFeature, stored: StoredFeature, draft: PromptDraft): PromptFeature {
    const active: PromptVersion = {
      version: `wb-${randomUUID()}`,
      createdAt: new Date().toISOString(),
      draft,
    };
    stored.versions.unshift(active);
    return this.applyVersion(base, active);
  }

  private checkCurrentVersion(base: PromptFeature, stored: StoredFeature, expectedVersion: string): void {
    const currentVersion = stored.versions[0]?.version ?? base.version;
    if (currentVersion !== expectedVersion) {
      throw new ConflictException('当前版本已变更，请刷新后再操作');
    }
  }

  private update<T>(base: PromptFeature, change: (stored: StoredFeature) => T): Promise<T> {
    const write = this.pendingWrite.then(async () => {
      const stored = structuredClone(this.data.features[base.id] ?? { versions: [], samples: [], runs: [] });
      const result = change(stored);
      const next: StoreData = {
        ...this.data,
        features: { ...this.data.features, [base.id]: stored },
      };
      await this.persist(next);
      this.data = next;
      return result;
    });
    this.pendingWrite = write.then(() => undefined, () => undefined);
    return write;
  }

  private read(): StoreData {
    try {
      const data: unknown = JSON.parse(readFileSync(this.dataFile, 'utf8'));
      if (!validateStore(data)) {
        const err = validateStore.errors?.[0];
        throw new Error(`${err?.instancePath || '/'} ${err?.message || '格式不正确'}`);
      }
      return data;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { formatVersion: 1, features: {} };
      throw new Error(`无法读取提示词工作台数据文件 ${this.dataFile}: ${(error as Error).message}`, {
        cause: error,
      });
    }
  }

  private async persist(data: StoreData): Promise<void> {
    const temporaryPath = `${this.dataFile}.${randomUUID()}.tmp`;
    await fs.mkdir(dirname(this.dataFile), { recursive: true, mode: 0o700 });
    try {
      await fs.writeFile(temporaryPath, JSON.stringify(data, null, 2) + '\n', {
        flag: 'wx',
        mode: 0o600,
        flush: true,
      });
      await fs.rename(temporaryPath, this.dataFile);
    } catch (error) {
      await fs.rm(temporaryPath, { force: true }).catch(() => undefined);
      throw error;
    }
  }
}
