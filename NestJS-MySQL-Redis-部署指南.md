# NestJS + MySQL + Redis 实战与部署指南

> 面向本项目（AI 网关）的落地文档。所有代码基于 NestJS 10 + TypeORM 0.3 + ioredis 5 编写，可直接复制改造。
> 版本信息核对时间：2026-12-10。

---

## 目录

1. [整体架构](#1-整体架构)
2. [MySQL 接入](#2-mysql-接入)
3. [Redis 接入](#3-redis-接入)
4. [两者如何配合](#4-两者如何配合)
5. [部署方案](#5-部署方案)
6. [上线检查清单](#6-上线检查清单)
7. [常见坑](#7-常见坑)

---

## 1. 整体架构

```
App 客户端
    │ HTTPS
    ▼
Nginx（反向代理 + SSL 终结 + 静态资源）
    ▼
NestJS 服务（HTTP API）
    ├── MySQL 8  ← 持久化：用户、提示词模板、调用日志、配额、计费
    ├── Redis 7  ← 缓存 / 限流计数 / 会话 / 分布式锁
    └── 大模型 API（hy4-flash / DeepSeek）
```

**分工原则**：MySQL 存「不能丢的」，Redis 存「丢了能重建的」。缓存、限流计数、验证码这类数据放 Redis；用户数据、账单、日志放 MySQL。

---

## 2. MySQL 接入

### 2.1 安装依赖

```bash
pnpm add @nestjs/typeorm typeorm mysql2
pnpm add -D @types/node
```

版本说明：TypeORM 用 0.3.x（API 与 0.2 差异很大，网上老教程注意甄别），mysql2 用 3.x。

### 2.2 环境变量

在 `.env` 和 `.env.example` 中增加：

```ini
# MySQL
DB_HOST=127.0.0.1
DB_PORT=3306
DB_USER=ai_gateway
DB_PASSWORD=换成强密码
DB_NAME=ai_gateway
# 连接池：单实例 10~20，实例数 × 连接数 ≤ MySQL max_connections(默认151)×0.8
DB_POOL_SIZE=10
# 生产环境必须为 false
DB_SYNC=false
```

### 2.3 异步配置（生产正确姿势）

不要用静态 `forRoot()` 写死配置，用 `forRootAsync()` 配合 `ConfigModule`：

```ts
// src/database/database.module.ts
import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { User } from './entities/user.entity';
import { PromptTemplate } from './entities/prompt-template.entity';
import { InvokeLog } from './entities/invoke-log.entity';
import { Quota } from './entities/quota.entity';

@Module({
  imports: [
    TypeOrmModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        type: 'mysql',
        host: config.get<string>('DB_HOST', '127.0.0.1'),
        port: config.get<number>('DB_PORT', 3306),
        username: config.get<string>('DB_USER'),
        password: config.get<string>('DB_PASSWORD'),
        database: config.get<string>('DB_NAME'),
        // 显式声明实体，不用通配符（编译成 js 后通配符容易失效）
        entities: [User, PromptTemplate, InvokeLog, Quota],
        // 生产严禁 synchronize=true，否则一次重启可能删表
        synchronize: config.get<string>('DB_SYNC') === 'true',
        logging: config.get<string>('NODE_ENV') === 'development',
        poolSize: config.get<number>('DB_POOL_SIZE', 10),
        charset: 'utf8mb4',
        timezone: '+08:00',
        retryAttempts: 5,
        retryDelay: 3000,
      }),
    }),
  ],
})
export class DatabaseModule {}
```

> 注意：`ConfigService.get<number>()` 返回的是字符串数字，TypeORM 能接受，但涉及计算时记得 `Number()` 转换。

在 `app.module.ts` 里 import `DatabaseModule`，各业务模块用 `TypeOrmModule.forFeature([Entity])` 注册自己的 Repository。

### 2.4 实体定义（对应本项目）

```ts
// src/database/entities/user.entity.ts
import {
  Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, UpdateDateColumn, Index,
} from 'typeorm';

@Entity('users')
export class User {
  @PrimaryGeneratedColumn('bigint')
  id: string;

  @Column({ length: 64, unique: true, comment: '手机号/邮箱/第三方 unionid' })
  identity: string;

  @Column({ length: 32, default: 'free' })
  tier: string;               // free / pro / enterprise

  @Column({ type: 'tinyint', default: 1 })
  active: boolean;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;
}
```

```ts
// src/database/entities/prompt-template.entity.ts
import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, Index } from 'typeorm';

@Entity('prompt_templates')
@Index(['featureId', 'version'], { unique: true })
export class PromptTemplate {
  @PrimaryGeneratedColumn('bigint')
  id: string;

  @Column({ name: 'feature_id', length: 64 })
  featureId: string;

  @Column({ length: 20 })
  version: string;

  @Column({ type: 'varchar', length: 1024 })
  name: string;

  @Column({ type: 'text', name: 'system_prompt' })
  systemPrompt: string;

  @Column({ type: 'text', name: 'user_template' })
  userTemplate: string;

  // JSON 列：输入/输出 Schema、温度等参数
  @Column({ type: 'json', name: 'input_schema' })
  inputSchema: object;

  @Column({ type: 'json', name: 'output_schema' })
  outputSchema: object;

  @Column({ type: 'decimal', precision: 3, scale: 2, default: 0.3 })
  temperature: number;

  @Column({ type: 'tinyint', default: 1 })
  enabled: boolean;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;
}
```

```ts
// src/database/entities/invoke-log.entity.ts
import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, Index } from 'typeorm';

@Entity('invoke_logs')
// C 端最常见的查询：某用户近 30 天、按功能/模型统计
@Index(['userId', 'createdAt'])
@Index(['featureId', 'createdAt'])
@Index(['modelId', 'createdAt'])
export class InvokeLog {
  @PrimaryGeneratedColumn('bigint')
  id: string;

  @Column({ name: 'user_id', type: 'bigint', nullable: true })
  userId: string | null;

  @Column({ name: 'feature_id', length: 64 })
  featureId: string;

  @Column({ name: 'prompt_version', length: 20 })
  promptVersion: string;

  @Column({ name: 'model_id', length: 32 })
  modelId: string;

  @Column({ type: 'tinyint', default: 1 })
  ok: boolean;

  @Column({ name: 'duration_ms', type: 'int', default: 0 })
  durationMs: number;

  @Column({ name: 'prompt_tokens', type: 'int', default: 0 })
  promptTokens: number;

  @Column({ name: 'completion_tokens', type: 'int', default: 0 })
  completionTokens: number;

  @Column({ name: 'cache_hit', type: 'tinyint', default: 0 })
  cacheHit: boolean;

  @Column({ type: 'int', default: 0 })
  retries: number;

  @Column({ name: 'error_msg', type: 'varchar', length: 512, nullable: true })
  errorMsg: string | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;
}
```

```ts
// src/database/entities/quota.entity.ts
import { Entity, PrimaryGeneratedColumn, Column, UpdateDateColumn, Index } from 'typeorm';

@Entity('quotas')
@Index(['userId', 'period'], { unique: true })
export class Quota {
  @PrimaryGeneratedColumn('bigint')
  id: string;

  @Column({ name: 'user_id', type: 'bigint' })
  userId: string;

  // 账期，如 '2026-12'
  @Column({ length: 7 })
  period: string;

  @Column({ name: 'used_tokens', type: 'bigint', default: 0 })
  usedTokens: string;

  @Column({ name: 'limit_tokens', type: 'bigint', default: 1000000 })
  limitTokens: string;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;
}
```

### 2.5 迁移（Migrations）

开发期 `synchronize: true` 方便，生产必须关掉，用迁移管理 schema。

```bash
# 生成迁移（对比实体差异）
pnpm exec typeorm migration:generate ./src/database/migrations/InitSchema -d ./src/data-source.ts

# 执行迁移
pnpm exec typeorm migration:run -d ./src/data-source.ts
```

`src/data-source.ts`（供 CLI 使用，独立于 Nest）：

```ts
import 'reflect-metadata';
import { DataSource } from 'typeorm';
import * as dotenv from 'dotenv';
dotenv.config();

export default new DataSource({
  type: 'mysql',
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT || 3306),
  username: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  entities: [__dirname + '/database/entities/*.entity{.ts,.js}'],
  migrations: [__dirname + '/database/migrations/*{.ts,.js}'],
  synchronize: false,
});
```

并在 `package.json` 加脚本：

```json
"migration:generate": "typeorm migration:generate ./src/database/migrations/Change -d ./src/data-source.ts",
"migration:run": "typeorm migration:run -d ./src/data-source.ts",
"migration:revert": "typeorm migration:revert -d ./src/data-source.ts"
```

**部署时的顺序**：先跑迁移，再启动应用。Docker Compose 里可以用一个一次性的 migration 服务，或在应用启动脚本里先执行 `pnpm migration:run`。

### 2.6 Repository 与事务

```ts
// src/invoke/invoke.service.ts 片段
import { Injectable, Inject } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, DataSource } from 'typeorm';
import { InvokeLog } from '../database/entities/invoke-log.entity';
import { Quota } from '../database/entities/quota.entity';

@Injectable()
export class InvokeService {
  constructor(
    @InjectRepository(InvokeLog)
    private readonly logRepo: Repository<InvokeLog>,
    private readonly dataSource: DataSource,
  ) {}

  // 跨表原子操作：扣配额 + 写日志必须同时成功或同时失败
  async settle(userId: string, log: Partial<InvokeLog>, usedTokens: number) {
    await this.dataSource.transaction(async (manager) => {
      const result = await manager.increment(
        Quota,
        { userId, period: this.currentPeriod() },
        'usedTokens',
        () => 'used_tokens + ' + usedTokens,
      );
      if (result.affected === 0) throw new Error('配额记录不存在');
      await manager.save(InvokeLog, log);
    });
  }

  private currentPeriod(): string {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  }
}
```

> C 端一旦涉及钱/配额，**必须用事务**。`manager.increment` 的原子自增比「先查再改」安全得多，能避免并发超扣。

### 2.7 把现有 JSONL 日志迁到 MySQL

你现在的 `LogService` 写的是 `logs/usage-YYYY-MM-DD.jsonl`。迁移方案：

1. 保留 `LogService` 的接口签名不变，内部实现改为 `logRepo.save(...)`；
2. 原 JSONL 文件用一次性脚本导入：读每行 JSON → 映射成 `InvokeLog` 实体 → 批量 `save`（每批 500 条）；
3. 统计接口 `/api/stats` 改成 SQL 聚合：

```ts
async stats(days = 7) {
  const since = new Date(Date.now() - days * 86400_000);
  return this.logRepo
    .createQueryBuilder('log')
    .select('log.model_id', 'modelId')
    .addSelect('COUNT(*)', 'total')
    .addSelect('SUM(log.ok)', 'success')
    .addSelect('SUM(log.prompt_tokens + log.completion_tokens)', 'tokens')
    .addSelect('AVG(log.duration_ms)', 'avgDuration')
    .where('log.created_at >= :since', { since })
    .groupBy('log.model_id')
    .getRawMany();
}
```

---

## 3. Redis 接入

### 3.1 安装依赖

```bash
pnpm add ioredis
```

推荐直接用 `ioredis` 封装，比 `@nestjs/cache-manager` 更灵活（限流、分布式锁都能做）。ioredis 5 自带类型，不需要 `@types/ioredis`。

### 3.2 环境变量

```ini
REDIS_HOST=127.0.0.1
REDIS_PORT=6379
REDIS_PASSWORD=
REDIS_DB=0
```

### 3.3 全局模块封装

```ts
// src/redis/redis.module.ts
import { Global, Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import { RedisService } from './redis.service';

export const REDIS_CLIENT = 'REDIS_CLIENT';

@Global()
@Module({
  imports: [ConfigModule],
  providers: [
    {
      provide: REDIS_CLIENT,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        new Redis({
          host: config.get<string>('REDIS_HOST', '127.0.0.1'),
          port: config.get<number>('REDIS_PORT', 6379),
          password: config.get<string>('REDIS_PASSWORD') || undefined,
          db: config.get<number>('REDIS_DB', 0),
          // 连接断开时自动重连，避免网络抖动导致服务不可用
          retryStrategy: (times) => Math.min(times * 100, 3000),
          maxRetriesPerRequest: 3,
          enableOfflineQueue: true,
        }),
    },
    RedisService,
  ],
  exports: [RedisService, REDIS_CLIENT],
})
export class RedisModule {}
```

> `ConfigService.get<number>()` 拿到的是字符串，ioredis 的 `port` 接受字符串也能工作，但保险起见用 `Number(...)`。

在 `app.module.ts` 里 import `RedisModule`。

### 3.4 RedisService（含缓存三大问题的防护）

```ts
// src/redis/redis.service.ts
import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import Redis from 'ioredis';
import { REDIS_CLIENT } from './redis.module';

@Injectable()
export class RedisService implements OnModuleDestroy {
  constructor(@Inject(REDIS_CLIENT) private readonly client: Redis) {}

  async get<T>(key: string): Promise<T | null> {
    const raw = await this.client.get(key);
    if (raw === null) return null;
    try { return JSON.parse(raw) as T; } catch { return raw as unknown as T; }
  }

  async set(key: string, value: unknown, ttlSeconds = 600): Promise<void> {
    await this.client.set(key, JSON.stringify(value), 'EX', ttlSeconds);
  }

  async del(...keys: string[]): Promise<void> {
    if (keys.length) await this.client.del(...keys);
  }

  // 防缓存击穿：只有一个请求能重建缓存，其他请求等待并复用结果
  async getOrSet<T>(
    key: string,
    factory: () => Promise<T>,
    ttlSeconds = 600,
    lockTtlSeconds = 10,
  ): Promise<T> {
    const cached = await this.get<T>(key);
    if (cached !== null) return cached;

    const lockKey = `lock:${key}`;
    // SET NX EX：原子地加锁，只有一个人抢到
    const locked = await this.client.set(lockKey, '1', 'EX', lockTtlSeconds, 'NX');
    if (!locked) {
      // 没抢到锁：短暂等待后重读缓存，避免所有人都去打数据库/模型
      await new Promise((r) => setTimeout(r, 100));
      const retry = await this.get<T>(key);
      if (retry !== null) return retry;
      return factory(); // 兜底：锁超时仍无缓存，放行
    }

    try {
      const fresh = await factory();
      await this.set(key, fresh, ttlSeconds);
      return fresh;
    } finally {
      await this.del(lockKey);
    }
  }

  // 滑动窗口限流：比固定窗口更平滑，避免边界瞬时双倍流量
  async rateLimit(key: string, max: number, windowSeconds: number): Promise<boolean> {
    const now = Date.now();
    const pipe = this.client.pipeline();
    pipe.zremrangebyscore(key, 0, now - windowSeconds * 1000); // 清理过期
    pipe.zcard(key);                                           // 当前计数
    pipe.zadd(key, now, `${now}-${Math.random()}`);
    pipe.expire(key, windowSeconds);
    const results = await pipe.exec();
    const count = Number(results?.[1]?.[1] ?? 0);
    return count < max;
  }

  async onModuleDestroy() {
    await this.client.quit();
  }
}
```

**缓存三大问题的预案**：

| 问题 | 现象 | 本实现的对策 |
|---|---|---|
| 穿透 | 查不存在的数据，每次都打到 DB | 空结果也缓存（用 `set(key, null, 60)`），或布隆过滤器 |
| 击穿 | 热点 key 过期瞬间大量请求涌入 | `getOrSet` 里的 `SET NX` 分布式锁 |
| 雪崩 | 大量 key 同时过期 | TTL 加随机抖动：`ttl + Math.floor(Math.random()*60)` |

### 3.5 替换现有的内存缓存与限流

你现在的 `CacheService`（内存 TTL）和 `RateLimitGuard`（内存 Map）是单进程方案。换成 Redis 后：

- **CacheService**：`get/set` 内部改成调 `RedisService.get/set`，`resolve()` 里的缓存 key 逻辑不变（sha256 那套保留）。接口签名不变，业务层零改动。
- **RateLimitGuard**：`canActivate` 里改成 `await this.redis.rateLimit(...)`，Guard 支持异步返回 `Promise<boolean>`。
- **好处**：多实例部署时缓存和限流计数共享。用 PM2 cluster 或 Docker 起 4 个实例后，内存方案会变成「4 份缓存 + 限流额度放大 4 倍」，Redis 方案没有这个问题。

### 3.6 Redis 在这项目里的其他用途

- **验证码 / 登录 Token 黑名单**：`set('sms:138xxx', code, 300)`。
- **幂等控制**：`SET NX idempotent:<requestId>`，防止客户端重复提交同一笔调用。
- **配置信息缓存**：提示词模板表读多写少，缓存 `prompt:<featureId>:<version>`，后台改模板时 `del` 对应 key。
- **简单消息队列**：`LPUSH` / `BRPOP`，调用日志异步批量落库，削峰填谷。

---

## 4. 两者如何配合

一次典型的 AI 调用，数据流向：

```
1. POST /api/invoke
2. RateLimitGuard → Redis 滑动窗口计数（超限直接 429）
3. InvokeService → Redis 查缓存 → 命中则直接返回
4. 未命中 → 幂等检查（Redis SET NX）
5. 读提示词模板 → MySQL（或 Redis 缓存）
6. 调大模型 API
7. 事务写 MySQL：invoke_logs + quotas 扣减
8. 写 Redis 缓存（带随机 TTL）
9. 返回结果
```

**关键顺序**：先扣配额再调模型，调用失败要回滚配额（或用「预扣 + 结算」两阶段）。绝不能调完模型才发现用户没额度——那是在给白嫖党送钱。

---

## 5. 部署方案

### 5.1 方案对比与推荐

| 方案 | 适合 | 优点 | 缺点 |
|---|---|---|---|
| **Docker Compose** ✅ 推荐 | 个人/小团队、单台服务器 | 环境固化、一条命令起全栈、本地生产一致 | 需要学一点 Docker |
| PM2 + 本机装 MySQL/Redis | 极简场景、不想碰容器 | 上手快、无镜像构建 | 环境隔离弱、日志要自己轮转、依赖服务器网络 |
| Kubernetes | 多实例、多服务、有专职运维 | 弹性、自愈 | 对小项目严重过度工程 |

**给你的建议**：直接用 Docker Compose。理由很实际——它把 Node 版本、依赖、MySQL 版本、Redis 版本全锁在配置文件里，换服务器时 `docker compose up -d` 一条命令还原，不用重新装环境。你之前踩过 `nest` 命令找不到、依赖漏装的坑，Docker 正好根治这类问题。

### 5.2 服务器配置建议

C 端早期：

- **2 核 4G**（阿里云/腾讯云轻量应用服务器，年费几百到一千多）足够跑到日活几千。
- 系统盘 40G+，**务必加 2G swap**（2G 内存机器构建镜像时容易 OOM）：

```bash
fallocate -l 2G /swapfile
chmod 600 /swapfile
mkswap /swapfile
swapon /swapfile
echo '/swapfile none swap sw 0 0' >> /etc/fstab
```

- 安全组：只开放 22（建议改端口+密钥登录）、80、443。MySQL 3306 和 Redis 6379 **绝不要公网暴露**，只在 Docker 内网互通。

### 5.3 Dockerfile（多阶段构建）

```dockerfile
# ---------- 构建阶段 ----------
FROM node:22-alpine AS builder
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@latest --activate
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm run build

# ---------- 运行阶段 ----------
FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
RUN corepack enable && corepack prepare pnpm@latest --activate
COPY --from=builder /app/package.json /app/pnpm-lock.yaml ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
# 迁移文件需要带到运行环境
COPY --from=builder /app/src/data-source.ts ./src/data-source.ts
COPY --from=builder /app/src/database/migrations ./src/database/migrations

EXPOSE 3000
CMD ["node", "dist/main.js"]
```

> 提示：如果 `pnpm install --frozen-lockfile` 因为之前那个 `pnpm-workspace.yaml` 的 `allowBuilds` 报错，确认它已设为 `false`（你已改好）。Alpine 镜像里编译原生模块可能需要 `apk add --no-cache python3 make g++`，mysql2 是纯 JS 通常不需要。

### 5.4 docker-compose.yml（核心文件）

```yaml
services:
  api:
    build: .
    container_name: ai-gateway-api
    restart: always
    env_file: .env
    environment:
      NODE_ENV: production
      DB_HOST: mysql
      REDIS_HOST: redis
    ports:
      - "127.0.0.1:3000:3000"   # 只绑本地，由 Nginx 转发
    depends_on:
      mysql:
        condition: service_healthy
      redis:
        condition: service_healthy
    command: sh -c "pnpm migration:run && node dist/main.js"
    deploy:
      resources:
        limits:
          memory: 1G

  mysql:
    image: mysql:8.0
    container_name: ai-gateway-mysql
    restart: always
    environment:
      MYSQL_ROOT_PASSWORD: ${DB_ROOT_PASSWORD}
      MYSQL_DATABASE: ${DB_NAME}
      MYSQL_USER: ${DB_USER}
      MYSQL_PASSWORD: ${DB_PASSWORD}
      TZ: Asia/Shanghai
    volumes:
      - mysql_data:/var/lib/mysql
    ports:
      - "127.0.0.1:3306:3306"   # 仅本地可访问，方便你用客户端连
    healthcheck:
      test: ["CMD", "mysqladmin", "ping", "-h", "localhost", "-p${MYSQL_ROOT_PASSWORD}"]
      interval: 10s
      timeout: 5s
      retries: 10
    command: --character-set-server=utf8mb4 --collation-server=utf8mb4_unicode_ci

  redis:
    image: redis:7-alpine
    container_name: ai-gateway-redis
    restart: always
    command: redis-server --appendonly yes --requirepass ${REDIS_PASSWORD}
    volumes:
      - redis_data:/data
    healthcheck:
      test: ["CMD", "redis-cli", "-a", "${REDIS_PASSWORD}", "ping"]
      interval: 10s
      timeout: 5s
      retries: 10

volumes:
  mysql_data:
  redis_data:
```

**日常运维命令**：

```bash
docker compose up -d --build     # 构建并启动
docker compose ps                # 看状态
docker compose logs -f api       # 看应用日志
docker compose restart api       # 重启应用
docker compose down              # 停止（数据卷保留）
```

### 5.5 Nginx 反代 + HTTPS

```nginx
server {
    listen 80;
    server_name api.example.com;
    # certbot 会自动处理 acme 验证
    location /.well-known/acme-challenge/ { root /var/www/html; }
    location / { return 301 https://$host$request_uri; }
}

server {
    listen 443 ssl http2;
    server_name api.example.com;

    ssl_certificate     /etc/letsencrypt/live/api.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/api.example.com/privkey.pem;

    client_max_body_size 10m;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        # SSE 流式输出需要关缓冲（你的 AI 网关以后可能用流式返回）
        proxy_buffering off;
    }
}
```

证书自动续期：

```bash
sudo apt install certbot python3-certbot-nginx
sudo certbot --nginx -d api.example.com
sudo certbot renew --dry-run    # 验证自动续期
```

### 5.6 密钥管理

- `.env` **绝不提交 git**。在项目里加 `.gitignore`：

```gitignore
node_modules/
dist/
.env
.env.local
logs/
*.log
```

- 生产环境的 `.env` 权限设为 `600`：`chmod 600 .env`。
- 换 Key 时改 `.env` 后 `docker compose up -d --force-recreate api`。
- 你 `.env` 里已经有真实的 DeepSeek Key，特别注意别把它贴到聊天、截图或提交到任何仓库。

### 5.7 备份

```bash
# 每天凌晨 3 点备份 MySQL，保留 14 天
0 3 * * * docker exec ai-gateway-mysql mysqldump -uroot -p${DB_ROOT_PASSWORD} \
  --single-transaction --routines --triggers ai_gateway \
  | gzip > /backup/mysql/ai_gateway_$(date +\%Y\%m\%d).sql.gz && \
  find /backup/mysql -name "*.sql.gz" -mtime +14 -delete
```

Redis 开了 `appendonly yes`，数据文件在 `redis_data` 卷里。但 Redis 主要是缓存，丢了能重建，备份优先级低于 MySQL。

**重要**：备份文件要放到**另一台机器或对象存储**（比如腾讯云 COS），只存在本机硬盘上，机器丢了就全没了。

### 5.8 健康检查与监控

在 NestJS 里加一个健康检查接口（main.ts）：

```ts
import { registerAs } from '@nestjs/config';

// 用 @nestjs/terminus 更完整：pnpm add @nestjs/terminus
// 简单版可以直接在 controller 里实现：
@Get('health')
async health() {
  const dbOk = await this.dataSource.query('SELECT 1').then(() => true).catch(() => false);
  const redisOk = (await this.redis.client.ping()) === 'PONG';
  return {
    status: dbOk && redisOk ? 'ok' : 'degraded',
    db: dbOk, redis: redisOk, uptime: process.uptime(),
  };
}
```

- **日志**：用 `docker compose logs` 先看，量大了接 Loki+Grafana 或云厂商的日志服务。Docker 日志防膨胀：在 compose 里给每个服务加

```yaml
logging:
  driver: "json-file"
  options:
    max-size: "10m"
    max-file: "3"
```

- **告警**：最低成本方案是云厂商的「服务器 CPU/内存告警」+ 健康检查接口巡检（如 UptimeRobot 免费版），异常时发邮件/企微。

---

## 6. 上线检查清单

按顺序逐条确认：

- [ ] `synchronize: false`，迁移脚本已在生产库跑过
- [ ] `.env` 里所有密码是强密码，且不在 git 仓库里
- [ ] MySQL / Redis 端口没有公网暴露（只绑 127.0.0.1）
- [ ] Nginx HTTPS 配好，证书能自动续期
- [ ] `/api/health` 返回 ok，DB 和 Redis 都通
- [ ] 数据库连接池大小 × 实例数 < MySQL `max_connections` × 0.8
- [ ] 限流从内存版换成 Redis 版（多实例必需）
- [ ] 日志加了轮转限制（max-size/max-file）
- [ ] MySQL 自动备份已配置，且备份文件异地存储
- [ ] 大模型 API Key 有额度告警，防止一夜刷爆账单
- [ ] 服务器加了 swap（2G 内存机器）
- [ ] 用压测工具（如 `ab` 或 `wrk`）打一轮 `/api/health`，确认不会被限流误伤

---

## 7. 常见坑

**1. `nest: command not found` / 依赖漏装**
用 Docker 多阶段构建 + `--frozen-lockfile` 根治。本机开发时如果 `pnpm install` 提示 `ERR_PNPM_IGNORED_BUILDS`，在 `pnpm-workspace.yaml` 的 `allowBuilds` 里把对应包显式设为 `false`（或 `true`），不要用占位符。

**2. 生产环境 `synchronize: true`**
这是最危险的一条。一次重启可能因为字段改名导致数据丢失。用 migration。

**3. 实体用通配符导致打包后找不到**
`entities: [__dirname + '/**/*.entity{.ts,.js}']` 在 ts-node 下正常，编译成 js 后路径变了容易失效。生产用显式实体数组（如 2.3 示例）。

**4. `Too many connections`**
连接池公式：`实例数 × poolSize × 1.2 < max_connections`。PM2 起 4 实例、每个 poolSize 20，就是 96，加上其他服务很容易撞到 MySQL 默认的 151。

**5. 时区差 8 小时**
连接串显式加 `timezone: '+08:00'`（TypeORM 配置里），容器里加 `TZ: Asia/Shanghai`。

**6. Redis 限流计数在集群下失效**
内存版 Guard 在每个实例各算各的，4 实例等于额度放大 4 倍。换 Redis 版。

**7. 大字段放 MySQL JSON 列却没建索引**
JSON 列适合存整块模板（读出来整体用），如果要按 JSON 内字段查询，MySQL 8 用「生成列 + 索引」：

```sql
ALTER TABLE prompt_templates
  ADD COLUMN feature_name VARCHAR(64)
    GENERATED ALWAYS AS (JSON_UNQUOTE(JSON_EXTRACT(output_schema, '$.name'))) STORED,
  ADD INDEX idx_feature_name (feature_name);
```

**8. 日志表无限增长**
`invoke_logs` 是高频写入表，上线后按月分区，或写定时任务把 90 天前的数据归档到冷存储再删除。不要等到磁盘满了才处理。

---

## 附：后续演进路径

当你的日活上来后，按这个顺序优化，不要提前做：

1. **读多写少的配置**（提示词模板、用户配额）→ 全量缓存到 Redis，MySQL 只在后台修改时写。
2. **调用日志异步化** → 写 Redis List，后台 worker 批量落 MySQL，削峰填谷。
3. **多实例部署** → Docker Compose 里加 `deploy.replicas` 或起多个容器，前面挂 Nginx 负载均衡。
4. **读写分离** → MySQL 加只读副本，统计查询走副本。
5. **分库分表** → 日活十万级以后再考虑，那时候你已经有运维团队了。
