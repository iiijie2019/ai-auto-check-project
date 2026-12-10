# ai-auto-check-project

基于 NestJS 的 AI 应用网关，支持多模型接入（混元 Hy4 Flash / DeepSeek / 自定义 OpenAI 兼容端点）、提示词模板版本化管理、调用日志与配额统计。

## 技术栈

- NestJS 10 + TypeScript
- MySQL 8（TypeORM）+ Redis 7（ioredis）—— 见 `docs/NestJS-MySQL-Redis-部署指南.md`
- 大模型：hy4-flash（腾讯云 TokenHub）/ DeepSeek / 自定义端点

## 快速开始

```bash
pnpm install
cp .env.example .env    # 然后填入你的 API Key
pnpm run start:dev
```

服务启动后访问 `http://localhost:3000`：

- `GET /api/features` —— 列出所有功能
- `GET /api/models` —— 列出可用模型及配置状态
- `GET /api/stats` —— 调用统计
- `POST /api/invoke` —— 调用功能，body 示例：

```json
{
  "feature": "api-error-explain",
  "input": { "method": "POST", "url": "https://api.example.com/order", "status": 401, "response": "{\"code\":401}" },
  "model": "hy4-flash"
}
```

## 环境变量

核心配置项（完整列表见 `.env.example`）：

| 变量 | 说明 |
|---|---|
| `LLM_DEFAULT_MODEL` | 默认模型 id |
| `HUNYUAN_API_KEY` | 腾讯 TokenHub Key（hy4-flash 用） |
| `DEEPSEEK_API_KEY` | DeepSeek Key |
| `PORT` | 服务端口，默认 3000 |

> `.env` 含真实凭证，已加入 `.gitignore`，请勿提交。

## 注意事项

本项目为内部商业项目，代码包含提示词资产与业务逻辑，仓库设为 Private。未经授权不得外传。
