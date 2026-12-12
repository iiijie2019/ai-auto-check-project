import {
  BadRequestException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { DEEPSEEK_PROFILE_ID, loadModelConfiguration, ModelProfile } from './llm.config';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export type VisionContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string; detail: 'high' } };

interface VisionMessage {
  role: 'user';
  content: VisionContentPart[];
}

export interface ChatResult {
  content: string;
  promptTokens: number;
  completionTokens: number;
  modelId: string;
  model: string;
  provider: string;
}

export interface ChatOptions {
  model?: string;
  temperature?: number;
  timeoutMs?: number;
  maxTokens?: number;
  signal?: AbortSignal;
}

@Injectable()
export class LlmService {
  private readonly logger = new Logger(LlmService.name);
  private config = loadModelConfiguration();

  setDeepSeekKey(apiKey: string): void {
    process.env.DEEPSEEK_API_KEY = apiKey;
    // Rebuild the profiles as well as the default model on first configuration.
    this.config = loadModelConfiguration();
  }

  getDeepSeekKey(): string {
    return this.config.profiles.find((profile) => profile.id === DEEPSEEK_PROFILE_ID)?.apiKey ?? '';
  }

  listModels() {
    return {
      defaultModel: this.config.defaultModel,
      models: this.config.profiles.map((p) => ({
        id: p.id,
        name: p.name,
        provider: p.provider,
        model: p.model,
        baseUrl: p.baseUrl,
        configured: Boolean(p.apiKey),
        jsonMode: p.jsonMode,
      })),
    };
  }

  private resolve(modelId?: string): ModelProfile {
    const id = modelId || this.config.defaultModel;
    const profile = this.config.profiles.find((p) => p.id === id);
    if (!profile) {
      throw new BadRequestException({
        code: 'UNKNOWN_MODEL',
        message: `未知模型「${id}」。可用模型: ${this.config.profiles.map((p) => p.id).join(', ')}`,
      });
    }
    if (!profile.apiKey) {
      throw new ServiceUnavailableException(
        `模型「${id}」未配置 API Key。请在 .env 中设置 ${profile.provider === 'tencent-hunyuan' ? 'HUNYUAN_API_KEY' : profile.provider === 'deepseek' ? 'DEEPSEEK_API_KEY' : 'CUSTOM_API_KEY'} 后重启服务。`,
      );
    }
    return profile;
  }

  async chat(messages: ChatMessage[], opts: ChatOptions = {}): Promise<ChatResult> {
    return this.complete(this.resolve(opts.model), messages, opts);
  }

  async chatDeepSeekVision(system: string, content: VisionContentPart[], signal?: AbortSignal): Promise<ChatResult> {
    const profile: ModelProfile = {
      ...this.resolve(DEEPSEEK_PROFILE_ID),
      baseUrl: 'https://api.deepseek.com',
      model: 'deepseek-flash',
      thinking: false,
    };
    return this.complete(
      profile,
      [{ role: 'system', content: system }, { role: 'user', content }],
      { temperature: 0.1, maxTokens: 2_000, signal },
      'error',
    );
  }

  private async complete(
    profile: ModelProfile,
    messages: Array<ChatMessage | VisionMessage>,
    opts: ChatOptions,
    redirect?: RequestRedirect,
  ): Promise<ChatResult> {
    const timeoutMs = opts.timeoutMs ?? 60000;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    const body: Record<string, unknown> = {
      model: profile.model,
      messages,
      temperature: opts.temperature ?? 0.3,
      stream: false,
    };
    if (profile.jsonMode) body.response_format = { type: 'json_object' };
    if (opts.maxTokens !== undefined) body.max_tokens = opts.maxTokens;
    if (profile.thinking !== undefined) {
      body.thinking = { type: profile.thinking ? 'enabled' : 'disabled' };
    }

    try {
      const res = await fetch(`${profile.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${profile.apiKey}`,
        },
        body: JSON.stringify(body),
        signal: opts.signal ? AbortSignal.any([controller.signal, opts.signal]) : controller.signal,
        redirect,
      });

      if (!res.ok) {
        this.logger.error(`${profile.id} HTTP ${res.status}`);
        await res.body?.cancel().catch(() => undefined);
        throw new ServiceUnavailableException(
          `模型「${profile.id}」调用失败: HTTP ${res.status}`,
        );
      }

      const json = await res.json();
      const content = json?.choices?.[0]?.message?.content;
      if (typeof content !== 'string') throw new Error(`模型「${profile.id}」返回内容为空`);

      return {
        content,
        promptTokens: json?.usage?.prompt_tokens || 0,
        completionTokens: json?.usage?.completion_tokens || 0,
        modelId: profile.id,
        model: profile.model,
        provider: profile.provider,
      };
    } catch (e) {
      opts.signal?.throwIfAborted();
      if ((e as Error).name === 'AbortError') {
        throw new ServiceUnavailableException(`模型「${profile.id}」调用超时，请稍后重试`);
      }
      if (e instanceof TypeError) {
        throw new ServiceUnavailableException(`无法连接模型「${profile.id}」，请检查服务端网络和模型地址`);
      }
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }
}
