# ai-auto-check-project

基于 NestJS 的 AI 应用网关，支持多模型接入（混元 Hy4 Flash / DeepSeek / 自定义 OpenAI 兼容端点）、提示词模板版本化管理、调用日志与配额统计。

## 技术栈

- NestJS 10 + TypeScript
- MySQL 8（TypeORM）+ Redis 7（ioredis）—— 见 `docs/NestJS-MySQL-Redis-部署指南.md`
- 大模型：hy4-flash（腾讯云 TokenHub）/ DeepSeek / 自定义端点

## 视频预审

在 `.env` 配置 `DEEPSEEK_API_KEY` 后启动 Docker。默认访问 [视频预审页面](http://localhost:3001/video-review/)。

```bash
docker compose up -d --build
```

1. 选择采集目录后，浏览器从 `chunk*` 分片收集四个机位的相对路径和文件大小，并提交清单。
2. `vst_right`、`cv_upper`、`cv_lower` 在创建批次时完成完整性清点。检查项包括视频是否存在、是否为零字节。辅助机位的原视频留在采集目录。
3. 只有非空的 `vst_left` 视频进入上传和审核队列。服务端读取时长并抽取每秒一张画面，DeepSeek 判定画面问题，报告记录异常起止时间和预估合格率。
4. 确认闲置连续达到 4 秒，计入整段不合格时长。合格率按实录时长减去合并后的不合格时长计算。不足 3 分钟标记「碎片」，满 3 分钟且不足 5 分钟标记「尾片」，满 5 分钟不标注。片段标注与扣减时长分别记录。
5. 主机位均已完成或失败时，批次进入「审核结束」。仅有辅助机位或缺失记录时，清点完成后即结束。停止审核后，已处理的结果仍可随时导出。

若页面提示「当前连接旧版审核服务」，可以查看旧批次记录。新批次从 [新版视频预审](http://localhost:3001/video-review/) 发起。

## 在 Mac 上打包 Windows x64 安装程序

打包机需要 Node.js、pnpm、`zip` 和 NSIS（`makensis`）。首次使用时在项目根目录运行 `pnpm install`，若缺少 NSIS，可用 `brew install nsis` 安装。

要将安装包直接生成到桌面，在项目根目录运行以下命令。脚本会自动编译当前代码。

```bash
pnpm package:windows "$HOME/Desktop/VideoReview-Windows-x64"
```

省略输出目录时，`pnpm package:windows` 会将安装包、免安装 ZIP 和 `SHA256SUMS.txt` 写入项目的 `release/windows-x64/`。重复打包会更新指定目录中的同名文件。

两个版本都适用于 Windows 10/11 x64，内含 Node.js、FFmpeg 和 ffprobe，同时审核数固定为 3。首次使用时，在浏览器弹窗填写 DeepSeek API Key，点击「保存密钥」。右上角的「密钥未配置」会变成「密钥已配置」。点击这个按钮可查看或更换密钥，点击输入框旁的眼睛可显示或隐藏密钥。保存后新请求立即使用新密钥，无需重启，已有批次和结果会保留。

- 安装版 `VideoReview-Setup-x64.exe` 默认装到 `%LOCALAPPDATA%\Programs\VideoReview`，配置和日志保存在 `%LOCALAPPDATA%\VideoReview`。从开始菜单运行「配置 AI 密钥」或「重启预审」。覆盖安装前请先导出已有结果，升级会停止旧服务并保留密钥配置。
- 免安装版 `VideoReview-Portable-x64.zip` 完整解压到可写目录后运行 `VideoReview.exe`，例如 `D:\VideoReview\VideoReview.exe`。请保留 `portable.flag`。配置和日志在旁边的 `userdata` 中，独立于安装版。双击 `Restart.cmd` 重启，移动文件夹前先运行 `Stop.cmd`。

启动异常时可查看数据目录中的 `startup.log`。也可以双击程序目录下的 `Start.cmd`，按命令窗口提示访问本机地址。这种方式直接运行前台服务，关闭窗口即停止。修改配置后重新运行即可。

## 本机 API 开发

```bash
pnpm install
cp .env.example .env    # 然后填入你的 API Key
pnpm run start:dev
```

本机开发服务默认监听 `http://localhost:3000`。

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
| `DOCKER_PORT` | Docker 对本机公开的页面端口，默认 3001 |
| `VIDEO_REVIEW_CONCURRENCY` | 主机位并发审核数 |

> `.env` 含真实凭证，已加入 `.gitignore`，请勿提交。

## 注意事项

本项目为内部商业项目，代码包含提示词资产与业务逻辑，仓库设为 Private。未经授权不得外传。
