import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

// The Windows launcher starts the service in its own per-user data directory.
export function saveDeepSeekKey(value: unknown): string {
  const key = typeof value === 'string' ? value.trim() : '';
  if (!/^[A-Za-z0-9._-]{8,256}$/.test(key)) {
    throw new BadRequestException('请输入完整的 DeepSeek API Key，不要包含空格或换行。');
  }

  const config = resolve('.env');
  const temporary = config + '.' + randomUUID() + '.tmp';
  try {
    const original = readFileSync(config, 'utf8').replace(/^\uFEFF/, '');
    const newline = original.includes('\r\n') ? '\r\n' : '\n';
    const line = 'DEEPSEEK_API_KEY=' + key;
    const pattern = /^[ \t]*(?:export[ \t]+)?DEEPSEEK_API_KEY[ \t]*=[^\r\n]*/gm;
    const updated = original.search(pattern) >= 0
      ? original.replace(pattern, line)
      : original + (original && !original.endsWith('\n') ? newline : '') + line + newline;
    writeFileSync(temporary, updated, { flag: 'wx', mode: 0o600 });
    renameSync(temporary, config);
    return key;
  } catch {
    rmSync(temporary, { force: true });
    throw new ServiceUnavailableException('保存失败，请检查应用数据目录是否可写。');
  }
}
