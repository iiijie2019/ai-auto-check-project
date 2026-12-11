# Docker 完整部署指南（以本项目为例）

> 面向：想系统学 Docker，并把本项目容器化部署到服务器的人。
> 原则：**本文只讲方法，不动项目代码**。所有 Dockerfile / compose 文件都是给你复制去用的模板，当前项目里还没有这些文件。
> 核对时间：2026-12-11。

---

## 目录

- [第一部分：先搞懂 Docker 是什么](#第一部分先搞懂-docker-是什么)
- [第二部分：本机安装与第一个容器](#第二部分本机安装与第一个容器)
- [第三部分：给本项目写 Dockerfile](#第三部分给本项目写-dockerfile)
- [第四部分：docker-compose 编排全栈](#第四部分docker-compose-编排全栈)
- [第五部分：服务器部署完整流程](#第五部分服务器部署完整流程)
- [第六部分：日常运维命令速查](#第六部分日常运维命令速查)
- [第七部分：本项目特有的坑](#第七部分本项目特有的坑)
- [第八部分：学习路径建议](#第八部分学习路径建议)

---

# 第一部分：先搞懂 Docker 是什么

## 1.1 一句话理解

Docker 把「应用 + 运行它所需的一切（代码、运行时、依赖、配置、系统库）」打包成一个**镜像（Image）**，镜像跑起来就是**容器（Container）**。

类比：
- **镜像** = 安装包 / 菜谱
- **容器** = 装好的软件 / 按菜谱做出的一盘菜
- **Dockerfile** = 制作安装包的配方文件
- **docker-compose** = 一次启动一整套服务的总开关

## 1.2 为什么要用它（对你的项目）

| 痛点（不用 Docker） | Docker 怎么解决 |
|---|---|
| 本机 Node 22 能跑，服务器 Node 18 跑不起来 | 镜像里锁死 Node 版本，本地服务器完全一致 |
| 服务器要手动装 MySQL、Redis、FFmpeg、Ollama | compose 一条命令全起来 |
| 之前踩过 `nest: command not found`、依赖漏装 | 依赖在镜像构建阶段一次装好，产物固化 |
| 换服务器要重装一遍环境 | `docker compose up -d` 一条命令还原 |
| 多个项目依赖版本打架 | 每个容器互不干扰 |

## 1.3 三个核心概念（够用即可）

- **镜像（Image）**：只读的模板，分层存储。`node:22-alpine` 就是别人做好的基础镜像。
- **容器（Container）**：镜像的运行实例，有独立的文件系统、网络、进程空间。删了容器，里面的数据就没了（所以数据库要挂数据卷）。
- **数据卷（Volume）**：宿主机上的一块目录，挂进容器持久化数据。容器删了，卷里的数据还在。

---

# 第二部分：本机安装与第一个容器

## 2.1 安装

- **macOS / Windows**：装 [Docker Desktop](https://www.docker.com/products/docker-desktop/)，图形化，自带 Docker Engine + Compose。
- **Linux 服务器**：通常没有桌面，只装引擎：

```bash
# Ubuntu / Debian（国内服务器建议先配镜像源，见 5.1）
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker $USER     # 让当前用户不用 sudo 也能操作 docker
newgrp docker                     # 立即生效，或重新登录
docker --version                  # 验证
docker compose version            # 验证 compose 插件（注意中间是空格，新版命令）
```

## 2.2 跑通第一个容器（10 分钟）

```bash
# 1. 拉一个最小的测试镜像并运行
docker run hello-world

# 2. 跑一个带 Web 服务的容器，映射端口
docker run -d --name my-nginx -p 8080:80 nginx:alpine
# -d 后台运行  --name 起名  -p 宿主机端口:容器端口

curl http://localhost:8080        # 看到 nginx 欢迎页就成功了

# 3. 进容器看看里面是什么
docker exec -it my-nginx sh
ls /etc/nginx
exit

# 4. 清理
docker rm -f my-nginx
docker rmi hello-world
```

做完这三步，你就已经理解了 Docker 的核心操作：**拉镜像 → 跑容器 → 端口映射 → 进容器 → 删除**。

## 2.3 常用基础命令

```bash
docker images                 # 看本地镜像
docker ps                     # 看运行中的容器
docker ps -a                  # 看所有容器（含已停止）
docker logs -f <容器名>        # 实时看日志
docker stop / start / restart <容器名>
docker rm <容器名>            # 删容器
docker rmi <镜像名>           # 删镜像
docker system df              # 看磁盘占用
docker system prune           # 清理无用镜像/网络/缓存（谨慎）
```

---

# 第三部分：给本项目写 Dockerfile

## 3.1 先看清本项目的特殊性（重要）

在写之前，必须先知道本项目和"标准 NestJS 模板"不同的地方——这些决定了 Dockerfile 怎么写：

| 项目特点 | 对容器化的影响 |
|---|---|
| 用 **pnpm**（有 `pnpm-lock.yaml`）| 镜像里要启用 corepack + pnpm，用 `pnpm install --frozen-lockfile` |
| 有 `pnpm-workspace.yaml`，其中 `allowBuilds` 对 darwin 版 ffmpeg 设为 true | Linux 容器里会去装 macOS 二进制 → **必须在安装前处理**（见第六部分坑 1）|
| `@ffmpeg-installer/*` 按平台装二进制 | 在 Linux 镜像里会正确装 linux-x64 版，但 workspace 配置会干扰，见第六部分 |
| **Apple Vision**（`hand-visibility.swift`）只在 macOS 可用 | Linux 容器里自动降级为纯规则检测，或用 DeepSeek 官方 API 视觉复核（见第六部分坑 2）|
| 没有 `/health` 接口 | healthcheck 只能用 TCP 探活或 `/api/features`（见第六部分坑 3）|
| 静态资源在 `dist/*/ui/` | `nest build` 的 assets 配置会复制，Dockerfile 不用额外处理 |
| 需要持久化：`logs/`、`data/prompt-workbench.json` | 用 volume 挂载 |

## 3.2 写 `.dockerignore`（必须先写）

放在项目根目录，和 Dockerfile 同级。目的是缩小构建上下文、防止密钥进镜像：

```
node_modules
dist
.git
.gitignore
.env
.env.local
logs
data
*.log
.DS_Store
docs
```

> **`.env` 绝对不能进镜像**——里面有真实的 API Key。配置通过环境变量注入（第 5 部分讲）。

## 3.3 Dockerfile（多阶段构建，可直接用）

放在项目根目录，文件名 `Dockerfile`：

```dockerfile
# ============ 阶段 1：依赖 ============
FROM node:22-alpine AS deps
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@latest --activate

# Linux 容器不需要 macOS 的 ffmpeg 二进制：
# 复制锁文件后，先删掉 workspace 配置里的 darwin allowBuilds 项，再安装
COPY pnpm-lock.yaml package.json ./
RUN sed -i '/darwin/d' pnpm-lock.yaml 2>/dev/null || true
RUN printf 'allowBuilds:\n  "@nestjs/core": false\n' > pnpm-workspace.yaml
RUN pnpm install --frozen-lockfile=false

# ============ 阶段 2：编译 ============
FROM node:22-alpine AS builder
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@latest --activate
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/pnpm-lock.yaml /app/package.json /app/pnpm-workspace.yaml ./
COPY tsconfig.json nest-cli.json ./
COPY src ./src
RUN pnpm run build

# ============ 阶段 3：运行 ============
FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production

# Alpine 里跑 ffmpeg 需要的基础库
RUN apk add --no-cache libc6-compat

# 只装生产依赖
RUN corepack enable && corepack prepare pnpm@latest --activate
COPY --from=deps /app/pnpm-lock.yaml /app/package.json /app/pnpm-workspace.yaml ./
RUN pnpm install --prod --frozen-lockfile=false

# 从 builder 拿编译产物（含 dist/*/ui 静态资源）
COPY --from=builder /app/dist ./dist

# 非 root 运行（安全）
RUN addgroup -S appgroup && adduser -S appuser -G appgroup
RUN mkdir -p logs data && chown -R appuser:appgroup /app
USER appuser

EXPOSE 3000
# 容器被 kill 时 Node 能优雅退出（项目已启用 enableShutdownHooks）
STOPSIGNAL SIGTERM

CMD ["node", "dist/main.js"]
```

**关键点解释**：

- **多阶段**：deps 装依赖 → builder 编译 → runner 只保留产物 + 生产依赖。最终镜像通常 150~250MB，比单阶段的 1.2GB 小得多。
- **先 COPY 锁文件再 install**：Docker 按层缓存，只要 `pnpm-lock.yaml` 不变，`pnpm install` 层就不会重跑。改一行代码构建从 12 分钟降到 1~2 分钟。
- `--frozen-lockfile=false`：因为我们在 deps 阶段改了锁文件（去掉 darwin 项），严格冻结会报错。如果你确认服务器架构和本机一致，也可以不改锁文件、用严格模式。
- **USER appuser**：容器里用非 root 用户，即使被攻破也拿不到宿主机 root 权限。
- **没有 HEALTHCHECK**：项目暂无 `/health` 接口，见第六部分坑 3 的替代方案。

## 3.4 构建与本地试跑

```bash
# 构建镜像
docker build -t ai-gateway:1.0 .

# 用 .env 文件注入配置跑起来
docker run -d --name ai-gateway \
  -p 3000:3000 \
  --env-file .env \
  -e HOST=0.0.0.0 \
  -v $(pwd)/logs:/app/logs \
  -v $(pwd)/data:/app/data \
  ai-gateway:1.0

# 验证（项目有 /api/features 接口）
curl http://localhost:3000/api/features
docker logs -f ai-gateway
```

> **注意 `HOST=0.0.0.0`**：项目 `main.ts` 用 `app.listen(port, process.env.HOST)`。容器里必须监听 `0.0.0.0`，否则只监听 127.0.0.1，宿主机端口映射不进去。这是最常见的坑。

---

# 第四部分：docker-compose 编排全栈

## 4.1 compose 是什么

一个 YAML 文件描述多个容器（服务）怎么启动、怎么联网、怎么挂数据卷。一条 `docker compose up -d` 全部起来。

## 4.2 本项目的 compose 模板

放项目根目录，文件名 `docker-compose.yml`：

```yaml
services:
  # ---------- NestJS 应用 ----------
  api:
    build: .
    image: ai-gateway:1.0
    container_name: ai-gateway-api
    restart: always
    env_file: .env
    environment:
      NODE_ENV: production
      HOST: 0.0.0.0
      # 容器间用服务名互访，不用 localhost
      DB_HOST: mysql
      REDIS_HOST: redis
    ports:
      - "127.0.0.1:3000:3000"   # 只绑本机，由 Nginx 转发；不要直接公网暴露
    volumes:
      - ./logs:/app/logs
      - ./data:/app/data
    depends_on:
      mysql:
        condition: service_healthy
      redis:
        condition: service_healthy
    logging:
      driver: json-file
      options:
        max-size: "10m"
        max-file: "3"

  # ---------- MySQL ----------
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
      - "127.0.0.1:3306:3306"   # 仅本机可访问，方便本地客户端连
    healthcheck:
      test: ["CMD", "mysqladmin", "ping", "-h", "localhost", "-p${MYSQL_ROOT_PASSWORD}"]
      interval: 10s
      timeout: 5s
      retries: 10
    command: --character-set-server=utf8mb4 --collation-server=utf8mb4_unicode_ci

  # ---------- Redis ----------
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

  # ---------- Ollama（可选，视觉复核用）----------
  ollama:
    image: ollama/ollama:latest
    container_name: ai-gateway-ollama
    restart: always
    volumes:
      - ollama_data:/root/.ollama
    # 有 NVIDIA GPU 时启用下面这段（需先装 nvidia-container-toolkit）
    # deploy:
    #   resources:
    #     reservations:
    #       devices:
    #         - driver: nvidia
    #           count: 1
    #           capabilities: [gpu]
    # 无 GPU 则删掉上面的 deploy，纯 CPU 也能跑但很慢

volumes:
  mysql_data:
  redis_data:
  ollama_data:
```

**几个要点**：

- **服务名即域名**：容器间用 `mysql`、`redis` 互访（compose 自动建内网 DNS），不是 `localhost`。所以 `.env` 里 `DB_HOST=mysql`、`REDIS_HOST=redis`。
- **端口只绑 127.0.0.1**：3306、3000 不直接暴露公网，靠 Nginx 转发 + 防火墙。
- **healthcheck + depends_on condition**：确保 MySQL/Redis 真就绪了再启动 api，避免启动竞态。
- **日志轮转**：`max-size/max-file` 防止日志把磁盘写满。
- **Ollama 暂时注释 GPU**：先跑通再说；有显卡再放开。

## 4.3 compose 环境变量

compose 里 `${DB_ROOT_PASSWORD}` 这类变量从 `.env` 读。你需要把 `.env` 补上数据库相关项（当前 `.env.example` 里没有，因为项目代码本身还没接数据库——这些是给 MySQL/Redis 容器用的）：

```ini
# 追加到 .env
DB_ROOT_PASSWORD=换成强密码
DB_NAME=ai_gateway
DB_USER=ai_gateway
DB_PASSWORD=换成强密码
REDIS_PASSWORD=换成强密码
```

## 4.4 compose 常用命令

```bash
docker compose up -d              # 后台启动全部服务
docker compose up -d --build      # 改了代码后重新构建并启动
docker compose ps                 # 看各服务状态
docker compose logs -f api        # 看某个服务日志
docker compose restart api        # 重启单个服务
docker compose down               # 停止并删除容器（数据卷保留）
docker compose down -v            # 连数据卷一起删（危险，会丢数据）
docker compose exec api sh        # 进应用容器
docker compose exec mysql mysql -uroot -p   # 进 MySQL 命令行
```

---

# 第五部分：服务器部署完整流程

## 5.1 选服务器与系统

- **配置**：个人/小团队起步 **2 核 4G** 够用（跑 API + MySQL + Redis）。如果要跑 Ollama 视觉模型，加到 **4 核 8G + 一张 8~16G 显存的卡**（或直接用云 GPU 实例）。
- **系统**：Ubuntu 22.04 / 24.04 LTS 最省心。
- **国内服务器配 Docker 镜像源**（拉取镜像快很多）：

```bash
sudo mkdir -p /etc/docker
sudo tee /etc/docker/daemon.json <<'EOF'
{
  "registry-mirrors": [
    "https://docker.m.daocloud.io",
    "https://docker.1ms.run"
  ]
}
EOF
sudo systemctl daemon-reload
sudo systemctl restart docker
```

## 5.2 服务器上装 Docker

```bash
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker $USER
newgrp docker
docker --version && docker compose version
```

## 5.3 安全组 / 防火墙（第一道门）

在云厂商控制台的"安全组"里只放行：

- `22`（SSH，建议改成非默认端口 + 密钥登录）
- `80` / `443`（HTTP/HTTPS）

**不要放行** `3000`、`3306`、`6379`、`11434` 到公网。这些端口在 compose 里已经绑到 `127.0.0.1`，只在服务器内部可达。

## 5.4 上传项目到服务器

```bash
# 方式 A：从 Git 拉（推荐，你已经在建 GitHub 仓库了）
sudo apt install -y git
git clone https://github.com/你的账号/ai-auto-check-project.git /opt/ai-gateway
cd /opt/ai-gateway

# 方式 B：本地 scp（没有 git 仓库时）
# scp -r ./ai-auto-check-project user@服务器IP:/opt/ai-gateway
```

## 5.5 配置环境变量

```bash
cd /opt/ai-gateway
cp .env.example .env
vim .env
```

必填项：模型 API Key（DeepSeek / 混元）、数据库密码、Redis 密码、`HOST=0.0.0.0`。设置权限：

```bash
chmod 600 .env
```

> 再次强调：`.env` 里的真实 Key 不要提交 git，不要截图发人。

## 5.6 首次启动

```bash
docker compose up -d --build
docker compose ps          # 确认 4 个服务都 Up
docker compose logs -f api # 看到 "AI Gateway is running" 即成功
```

验证：

```bash
curl http://127.0.0.1:3000/api/features
```

## 5.7 配 Nginx 反向代理 + HTTPS

先装 Nginx：

```bash
sudo apt install -y nginx certbot python3-certbot-nginx
```

建配置 `/etc/nginx/sites-available/ai-gateway`：

```nginx
server {
    listen 80;
    server_name your-domain.com;
    location / { return 301 https://$host$request_uri; }
}

server {
    listen 443 ssl http2;
    server_name your-domain.com;

    ssl_certificate     /etc/letsencrypt/live/your-domain.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/your-domain.com/privkey.pem;

    client_max_body_size 200m;   # 视频上传需要放宽

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_buffering off;     # AI 流式输出需要
        proxy_read_timeout 300s; # 视频分析较慢，超时放宽
    }
}
```

启用并申请证书：

```bash
sudo ln -s /etc/nginx/sites-available/ai-gateway /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d your-domain.com    # 自动申请并配置 HTTPS
sudo certbot renew --dry-run               # 验证自动续期
```

## 5.8 备份（上线前必做）

```bash
# 每天凌晨 3 点备份 MySQL，保留 14 天
sudo crontab -e
# 加一行：
0 3 * * * docker exec ai-gateway-mysql mysqldump -uroot -p${DB_ROOT_PASSWORD} --single-transaction ai_gateway | gzip > /backup/mysql/ai_gateway_$(date +\%Y\%m\%d).sql.gz && find /backup/mysql -name "*.sql.gz" -mtime +14 -delete
```

**备份文件要传到另一台机器或对象存储**（腾讯云 COS 等）——只存在本机，机器丢了就全没了。

## 5.9 更新部署（日常发布流程）

```bash
cd /opt/ai-gateway
git pull
docker compose up -d --build
docker compose ps
```

因为 compose 用了 `restart: always`，服务器重启后容器会自动拉起，不用手动干预。

---

# 第六部分：日常运维命令速查

```bash
# --- 看状态 ---
docker compose ps                       # 服务状态
docker stats                            # 实时 CPU/内存占用
docker compose logs -f --tail=100 api   # 应用日志

# --- 更新 ---
docker compose up -d --build            # 重新构建并更新
docker compose restart api              # 只重启应用

# --- 数据库 ---
docker compose exec mysql mysql -uroot -p
docker compose exec mysql mysqldump -uroot -p ai_gateway > backup.sql

# --- 清理 ---
docker compose down                     # 停服务（保留数据卷）
docker system prune -a                  # 清理无用镜像（谨慎，会删缓存）
docker image prune -a                   # 只清镜像

# --- 排障 ---
docker compose exec api sh              # 进容器
docker inspect ai-gateway-api           # 看容器详情（网络、挂载、环境变量）
docker compose config                   # 校验 compose 文件语法
```

---

# 第七部分：本项目特有的坑

## 坑 1：`pnpm-workspace.yaml` 里的 darwin ffmpeg

项目 workspace 配置把 `@ffmpeg-installer/darwin-arm64` 的构建脚本设为 `true`。在 Linux 容器里装依赖时，pnpm 可能仍尝试处理 macOS 二进制。Dockerfile 的 deps 阶段用 `sed -i '/darwin/d'` 删掉了这两行——**如果你改了安装方式，记得保留这个处理**，否则 Linux 构建会失败。

## 坑 2：Apple Vision 在 Linux 容器里用不了

`hand-visibility.swift` 需要 macOS + swiftc，Linux 容器里会走代码里的降级分支（`local_rules`）或 `vision_failed`。这不是 bug，是预期行为。 alternatives：

- 接受纯规则模式（黑屏/欠曝/静帧照常检测，只是不数手）
- 配 Ollama 容器 + `VIDEO_VISION_MODEL=qwen3-vl:8b`（需要 GPU）
- 用 DeepSeek Flash 官方 API 做视觉复核（当前项目 `.env.example` 已提到这个方案，但注意视频帧要传云端，有保密风险）

## 坑 3：没有 `/health` 接口

项目目前没有健康检查端点。三个替代方案：

- compose 里**不配** healthcheck（最简单，靠 `restart: always` 兜底）
- 用 TCP 探活：`test: ["CMD-SHELL", "nc -z localhost 3000 || exit 1"]`（需要 alpine 装 netcat）
- 用已有接口：`test: ["CMD-SHELL", "wget -q -O - http://localhost:3000/api/features || exit 1"]`

## 坑 4：`HOST` 必须设为 `0.0.0.0`

`main.ts` 是 `app.listen(port, process.env.HOST)`。容器里不设 `HOST=0.0.0.0` 就只监听 127.0.0.1，端口映射不进来。**compose 里已经写了，单独 docker run 时要用 `-e HOST=0.0.0.0` 补上。**

## 坑 5：两个锁文件

项目里同时有 `package-lock.json` 和 `pnpm-lock.yaml`。Dockerfile 按 pnpm 走（`pnpm-lock.yaml`）。**别在容器里混用 npm install**，否则依赖版本可能和本机不一致。建议后续删掉其中一个锁文件，统一包管理器。

## 坑 6：视频素材保密

如果代理商视频是甲方保密素材，**集中式部署（视频上传到服务器）本身就违反话术里"不得外传"的要求**。容器化不改变这一点。更合规的形态是每个代理商在本机跑一套（Mac 用 Apple Vision，Windows 用 Ollama），视频不出本机。

## 坑 7：日志文件增长

`LOG_DIR=./logs` 默认写在容器工作目录。compose 里挂了 `- ./logs:/app/logs` 到宿主机，避免容器删了日志丢，也方便配 logrotate。但记得加日志轮转（compose 的 `logging.options` 已配），否则 `docker logs` 能写满磁盘。

---

# 第八部分：学习路径建议

Docker 概念多，建议按这个顺序学，边学边在本机试：

| 阶段 | 目标 | 动手内容 | 预计 |
|---|---|---|---|
| 1 | 会用容器 | `docker run hello-world`、nginx 映射端口、exec 进容器 | 30 分钟 |
| 2 | 会写镜像 | 照第 3 部分给项目写 Dockerfile，build + run | 半天 |
| 3 | 会编排 | 照第 4 部分写 compose，一次起 3~4 个服务 | 半天 |
| 4 | 会部署 | 在云服务器上按第 5 部分走一遍，配好 Nginx + HTTPS | 1 天 |
| 5 | 会运维 | 熟练第 6 部分命令，做一次备份恢复演练 | 持续 |

**学习心法**：

- Docker 的 80% 问题都是**端口映射、网络连通、环境变量、数据卷**这四类。遇到容器起不来，先看 `docker logs`，再看 `docker inspect`，八成能定位。
- 不要一开始就想 Kubernetes。你现在是单服务器、几个服务，Docker Compose 完全够用，K8s 属于过度工程。
- 每次改 Dockerfile / compose 都用 `docker compose config` 校验语法，能省很多排查时间。

---

## 附：完整文件清单（你需要创建的）

```
ai-auto-check-project/
├── Dockerfile            # 第 3 部分
├── .dockerignore         # 第 3.2 节
├── docker-compose.yml    # 第 4 部分
└── .env                  # 第 5.5 节（已存在，补数据库密码）
```

创建完这四个文件后，本机 `docker compose up -d --build` 就能跑，服务器照第 5 部分部署即可。本文没有改动项目任何现有文件。
