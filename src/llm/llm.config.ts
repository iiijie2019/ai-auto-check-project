/**
 * 模型配置层：所有模型接入集中在这里，业务层不感知具体厂商。
 * 新增模型：在 buildProfiles 里加一项，或在 .env 里配置 CUSTOM_*。
 */
export const DEEPSEEK_PROFILE_ID = 'deepseek-chat';

export interface ModelProfile {
  id: string;
  name: string;
  provider: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  jsonMode: boolean;
  thinking?: boolean;
}

function cleanUrl(url: string): string {
  const base = url.replace(/\/$/, '').replace(/\/chat\/completions$/, '');
  return base;
}

function buildProfiles(): ModelProfile[] {
  const profiles: ModelProfile[] = [];

  // 腾讯混元 Hy4（WorkBuddy 同款），走 TokenHub 的 OpenAI 兼容端点
  const hyKey = process.env.HUNYUAN_API_KEY || process.env.TOKENHUB_API_KEY || '';
  const hyBase = cleanUrl(process.env.HUNYUAN_BASE_URL || 'https://api.hunyuan.cloud.tencent.com/v1');
  const hyFlashModel = process.env.HY4_FLASH_MODEL || 'hy4-flash';
  const hyModel = process.env.HY4_MODEL || 'hy4';
  const hyJsonMode = String(process.env.HUNYUAN_JSON_MODE || 'false').toLowerCase() === 'true';

  profiles.push({
    id: 'hy4-flash',
    name: '混元 Hy4 Flash（WorkBuddy 同款）',
    provider: 'tencent-hunyuan',
    baseUrl: hyBase,
    apiKey: hyKey,
    model: hyFlashModel,
    jsonMode: hyJsonMode,
  });
  profiles.push({
    id: 'hy4',
    name: '混元 Hy4（旗舰）',
    provider: 'tencent-hunyuan',
    baseUrl: hyBase,
    apiKey: hyKey,
    model: hyModel,
    jsonMode: hyJsonMode,
  });

  // DeepSeek（保留，兼容旧配置）
  const dsKey = process.env.DEEPSEEK_API_KEY || '';
  if (dsKey) {
    const baseUrl = cleanUrl(process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com');
    const official = /^https:\/\/api\.deepseek\.com(?:\/|$)/i.test(baseUrl);
    const configuredModel = process.env.DEEPSEEK_MODEL || (official ? 'deepseek-flash' : 'deepseek-chat');
    const legacyModel = configuredModel === 'deepseek-chat' || configuredModel === 'deepseek-reasoner';
    profiles.push({
      id: DEEPSEEK_PROFILE_ID,
      name: 'DeepSeek Chat',
      provider: 'deepseek',
      baseUrl,
      apiKey: dsKey,
      model: official && legacyModel ? 'deepseek-flash' : configuredModel,
      jsonMode: true,
      thinking: official ? configuredModel === 'deepseek-reasoner' : undefined,
    });
  }

  // 任意 OpenAI 兼容端点（第三方聚合、自建网关都走这里）
  const customKey = process.env.CUSTOM_API_KEY || '';
  const customBase = process.env.CUSTOM_BASE_URL || '';
  if (customKey && customBase) {
    profiles.push({
      id: 'custom',
      name: process.env.CUSTOM_MODEL_NAME || '自定义模型',
      provider: 'custom',
      baseUrl: cleanUrl(customBase),
      apiKey: customKey,
      model: process.env.CUSTOM_MODEL || 'gpt-4o-mini',
      jsonMode: String(process.env.CUSTOM_JSON_MODE || 'true').toLowerCase() === 'true',
    });
  }

  return profiles;
}

export function loadModelConfiguration() {
  const profiles = buildProfiles();
  const defaultModel =
    process.env.LLM_DEFAULT_MODEL || (profiles.find((p) => p.apiKey)?.id ?? 'hy4-flash');
  return { profiles, defaultModel };
}
