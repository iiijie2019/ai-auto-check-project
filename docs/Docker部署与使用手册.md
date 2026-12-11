# 视频预审项目 Docker 部署与使用手册

用 Docker 可以一次启动视频预审服务和它的本机访问入口。默认打开 [http://localhost:3001/](http://localhost:3001/) 登录。容器内已准备好 Node.js 和 FFmpeg，宿主机需要启动 Docker。

## 第一次部署

1. **准备 Docker。** macOS 和 Windows 安装并启动 Docker Desktop。Linux 安装 Docker Engine 和 Compose 插件。项目使用 Compose 2.24 或更新版本。 [Docker Desktop](https://docs.docker.com/desktop/) [Docker Engine](https://docs.docker.com/engine/install/) [Linux Compose 插件](https://docs.docker.com/compose/install/linux/)
2. **打开终端并进入项目根目录。** 使用 Finder 或资源管理器定位含有 `compose.yaml` 的目录。在该目录执行下方命令。看到 `docker version` 同时输出 Client 和 Server，说明命令行已经连上 Docker 引擎。

   ```bash
   docker version
   docker compose version
   ```

3. **配置 DeepSeek。** 项目已有 `.env` 时继续使用。第一次配置时可以照下面的命令生成它，再用编辑器填写 `DEEPSEEK_API_KEY`。该值留空时，页面仍能使用本机规则检测，并会提示 DeepSeek 未配置。 [Compose 环境变量](https://docs.docker.com/compose/how-tos/environment-variables/set-environment-variables/)

   macOS 或 Linux

   ```bash
   [ -f .env ] || cp .env.example .env
   ```

   Windows PowerShell

   ```powershell
   if (-not (Test-Path .env)) { Copy-Item .env.example .env }
   ```

4. **构建并启动。** 首次构建会拉取镜像并安装依赖，等待命令完成。随后确认 `app` 的状态为 `healthy`，`proxy` 正在运行。 [docker compose up](https://docs.docker.com/reference/cli/docker/compose/up/)

   ```bash
   docker compose config --quiet
   docker compose up -d --build --wait
   docker compose ps
   ```

5. **打开页面并练习一次流程。** 访问 [本机视频预审](http://localhost:3001/)，用项目原来的账号登录。先选一个仅含少量短测试视频的目录，点击「开始审核」，在「审核结束」后下载 XLSX。

## 用这个项目理解 Docker

| 概念 | 在这个项目里怎样看 |
| --- | --- |
| Dockerfile | 镜像的构建说明。构建阶段编译 NestJS，运行阶段复制构建产物、运行依赖和固定版本的 FFmpeg、FFprobe。 |
| 镜像 | 容器的启动模板。运行 `docker compose images` 查看项目使用的镜像。 |
| 容器 | 由镜像启动的运行实例。`app` 运行项目，`proxy` 运行 Nginx。用 `docker compose ps` 查看。 |
| 端口映射 | 把宿主机的 `127.0.0.1:3001` 接到容器里的 `8080`。Nginx 再把请求转给同一网络空间内的 NestJS `127.0.0.1:3000`。 |
| 数据卷 | 独立于容器生命周期的磁盘空间。`data` 存提示词工作台数据，`logs` 存应用写出的日志。 |
| Compose | 从 `compose.yaml` 读取两个服务及其端口、环境变量和数据卷，按配置一起管理。 |

本项目的 Nginx 和 NestJS 共享网络空间。这样 NestJS 仍通过回环地址接收请求，兼容项目的本机访问校验。对外入口由 Compose 绑定到宿主机的 `127.0.0.1`，浏览器使用默认端口 3001。 [多阶段构建](https://docs.docker.com/build/building/multi-stage/) [端口映射](https://docs.docker.com/engine/network/port-publishing/) [Docker 数据卷](https://docs.docker.com/engine/storage/volumes/)

[Dockerfile](../Dockerfile) · [Compose 配置](../compose.yaml) · [Nginx 配置](../docker/nginx.conf) · [FFmpeg 二进制来源](https://github.com/wader/static-ffmpeg)

## 常用命令与练习

在项目根目录执行。先查看状态和日志，再进入应用容器验证依赖。

```bash
docker compose ps
docker compose logs --tail=80 app proxy
docker compose exec app node -v
docker compose exec app ffmpeg -version
docker compose exec app ffprobe -version
docker compose exec app ls -lah /app/data /app/logs
```

用浏览器打开登录页，或用终端检查入口。Windows PowerShell 可将下面的 `curl` 写成 `curl.exe`。

```bash
curl -I http://localhost:3001/login/
```

返回 `200 OK` 表示浏览器入口可用。持续查看日志可运行 `docker compose logs -f app proxy`，按 Ctrl+C 结束日志跟踪。

| 要做的事 | 命令 |
| --- | --- |
| 临时停止整个项目 | `docker compose stop` |
| 启动刚才停止的容器 | `docker compose start` |
| 重启现有容器 | `docker compose restart` |
| 修改了代码并重新部署 | `docker compose up -d --build --force-recreate` |
| 修改了 `.env` 并应用新配置 | `docker compose up -d --force-recreate` |
| 移除容器和网络，保留数据卷 | `docker compose down` |
| 查看现有数据卷 | `docker volume ls` |

Docker 数据卷和应用内存保存的内容不同。提示词工作台数据写入 `/app/data`，应用日志目录为 `/app/logs`。登录会话和审核批次状态在应用进程内。重启前先下载需要保留的 XLSX，重启后重新登录。已经下载的 XLSX 保存在浏览器指定的宿主机目录。日常清理使用 `docker compose down`，附加 `-v` 会删除这套部署声明的数据卷。 [docker compose down](https://docs.docker.com/reference/cli/docker/compose/down/)

## 改端口和排查问题

- **端口被占用。** 在本项目的 `.env` 中设置 `DOCKER_PORT=3002`，执行 `docker compose up -d --force-recreate`，然后打开 [新端口的页面](http://localhost:3002/)。容器内部端口由 Compose 固定。
- **提示无法连接 Docker 引擎。** 在 macOS 或 Windows 打开 Docker Desktop，等引擎启动后再运行 `docker version`。Linux 下检查 Docker 服务是否处于运行状态。
- **网页打不开或返回 502。** 用 `docker compose ps -a` 查看进程状态，再用 `docker compose logs --tail=100 app proxy` 看启动报错。首次构建仍在运行时，等构建完成后再访问。
- **同时运行 Docker 和原生服务。** Docker 版用 `http://localhost:3001/`，原生版用 `http://127.0.0.1:3000/`。使用不同的主机名可避免两个实例共用登录 Cookie。
- **模型复核未启用。** 在 `.env` 中确认 `DEEPSEEK_API_KEY` 已填写，运行 `docker compose up -d --force-recreate`，重新打开页面查看检测能力。
- **登录或审核请求返回 403。** 用 `http://localhost:3001/` 访问。如果改过主机端口，使用修改后的地址。登录和视频审核接口要求使用本机地址。
- **构建时下载失败。** 看报错属于拉取基础镜像还是安装 npm 包，再检查 Docker 的网络连通性。用 `docker compose build app` 单独观察构建输出。 [Docker Desktop 排查](https://docs.docker.com/desktop/troubleshoot-and-support/troubleshoot/)

## 从自己的电脑访问远程容器

需要在远程机器上运行时，使用当前受支持的 Docker Engine 并保留服务器的回环绑定，再通过 SSH 把浏览器入口转到自己的电脑。Docker 官方文档记录了 28.0.0 之前回环端口可能被同一二层网络访问的情况。 [Docker 端口映射说明](https://docs.docker.com/engine/network/port-publishing/#publishing-ports)

在自己的电脑上运行下面的命令，将 `user@server` 替换为实际 SSH 地址。保持终端开启，然后访问 [http://localhost:3001/](http://localhost:3001/)。

```bash
ssh -N -L 127.0.0.1:3001:127.0.0.1:3001 user@server
```

视频在运行容器的机器上解码。远程部署时，浏览器所选的原视频会沿 SSH 隧道传到远程机器。配置了 DeepSeek 时，复核使用抽取的关键帧。按素材的使用权限选择部署位置。
