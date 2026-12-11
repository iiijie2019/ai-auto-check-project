# Ollama 部署与视觉模型接入指南

> 面向本项目（ai-auto-check-project）的视频审核场景。涵盖 Ollama 的安装、服务化、视觉模型选择，以及如何接进 `VideoVisionService`。
> 核对时间：2026-12-10。

---

## 0. 先明确：你什么时候需要 Ollama

本项目的视觉复核层有三种形态：

| 场景 | 视觉层 | 是否需要 Ollama |
|---|---|---|
| 本机 macOS（当前） | Apple Vision（系统自带，零显存） | ❌ 不需要 |
| Linux / Windows 服务器，不配视觉 | 自动降级为纯 FFmpeg 规则 | ❌ 不需要 |
| Linux / Windows 服务器，要保留视觉复核 | 本机 Ollama 视觉模型 | ✅ 需要 |

**只有第三种情况才需要部署 Ollama。** 如果你的服务跑在 Mac 上，或接受纯规则模式，可以跳过本文档。

Ollama 的定位：把大模型量化、推理引擎、REST API 打包成一个工具，一条命令拉模型、一个 HTTP 接口调用。它不适合大规模并发（那是 vLLM 的活），但对中小规模、数据不离机的场景是最省心的方案。

---

## 1. 硬件要求

视觉模型比同尺寸纯文本模型更吃资源（多一个图像编码器，额外 1~3GB 显存）。

| 模型 | 下载体积 | 显存（Q4 量化） | 内存 | 适用 |
|---|---|---|---|---|
| `qwen3-vl:2b` | ~1.9 GB | ~3 GB | 8 GB | 低配验证，效果一般 |
| `qwen3-vl:4b` | ~3.3 GB | ~5 GB | 12 GB | 轻量可用 |
| **`qwen3-vl:8b`** | **~6.1 GB** | **8~10 GB** | **16 GB+** | **推荐，中文/OCR 强** |
| `qwen3-vl:32b` | ~20 GB | ~24 GB+ | 32 GB+ | 高配，效果最好但慢 |

推荐配置：**一张 12~16GB 显存的卡（RTX 3060/4060 及以上）+ 16GB 内存 + 20GB 磁盘余量**。没有独显也能跑（CPU 模式 7B 约 5~8 token/s），但会很慢，不适合批量审核。

Apple Silicon 用户：M 系列统一内存跑 8B 很顺畅，但 Mac 上直接用 Apple Vision 更轻，没必要再装 Ollama（除非要对比效果）。

---

## 2. 安装

### 2.1 Linux（重点）

官方一键脚本（联网环境）：

```bash
curl -fsSL https://ollama.com/install.sh | sh
ollama --version        # 验证，如 ollama version is 0.32.x
```

脚本会自动创建 `ollama` 系统用户、systemd 服务，并设置开机自启。默认监听 `127.0.0.1:11434`。

**离线/内网服务器**：在有网的机器下载二进制包，拷贝到服务器解压到 `/usr/local/bin/ollama`，再手动建 systemd 服务（见 3.2）。

### 2.2 macOS

从 https://ollama.com/download 下载 `.dmg` 安装，或 `brew install ollama`。安装后后台服务自动运行。

> 再次提醒：Mac 上本项目默认用 Apple Vision，装 Ollama 只在你想测试/对比视觉模型时才需要。

### 2.3 Docker（可选）

```bash
docker run -d --gpus all -v ollama:/root/.ollama -p 11434:11434 \
  --name ollama ollama/ollama
```

无 GPU 时去掉 `--gpus all`。

---

## 3. 服务配置（systemd）

### 3.1 验证默认服务

```bash
sudo systemctl status ollama --no-pager
curl http://127.0.0.1:11434/api/tags      # 返回 JSON 即服务正常
```

### 3.2 常用环境变量

用 `sudo systemctl edit ollama` 打开 override 配置（不要直接改主 unit 文件，升级会被覆盖）：

```ini
[Service]
Environment="OLLAMA_HOST=127.0.0.1:11434"
Environment="OLLAMA_MODELS=/data/ollama/models"
Environment="OLLAMA_KEEP_ALIVE=30m"
Environment="OLLAMA_CONTEXT_LENGTH=65536"
```

改完执行：

```bash
sudo systemctl daemon-reload
sudo systemctl restart ollama
```

各变量说明：

| 变量 | 作用 | 建议 |
|---|---|---|
| `OLLAMA_HOST` | 监听地址 | **保持 `127.0.0.1`**（见下方安全警告）；仅当其他机器要访问才改 `0.0.0.0` |
| `OLLAMA_MODELS` | 模型存储目录 | 指向大容量磁盘，默认 `/root/.ollama` 或 `/usr/share/ollama/.ollama` |
| `OLLAMA_KEEP_ALIVE` | 模型常驻时间 | `30m`；`-1` 表示永不卸载（占显存但免重复加载） |
| `OLLAMA_CONTEXT_LENGTH` | 上下文长度 | 视觉复核用默认即可，不必调大 |

> ⚠️ **安全警告**：Ollama **没有内置鉴权**。把 `OLLAMA_HOST` 设为 `0.0.0.0` 等于把模型服务裸奔在局域网，任何人都能调用、消耗你的算力，甚至通过它访问模型文件。本项目代码里已经强制只允许连本机地址——**请保持 `127.0.0.1`，不要图省事开外网**。如果确实需要远程访问，必须放在反向代理后面并加认证。

### 3.3 GPU 验证

装好 NVIDIA 驱动后 Ollama 自动检测 GPU。验证：

```bash
ollama run qwen3-vl:8b "你好"     # 观察加载日志是否显示 GPU
ollama ps                          # 查看模型占用的显存与处理器
```

日志出现 `library=cuda` 表示用了 GPU；`library=cpu` 表示退回 CPU。

---

## 4. 拉取视觉模型

```bash
# 需要 Ollama 0.12.7+（qwen3-vl 系列要求）
ollama pull qwen3-vl:8b

ollama list          # 查看已安装模型
ollama ps            # 查看当前加载的模型
ollama stop qwen3-vl:8b    # 卸载模型释放显存
```

模型下载按层进行，支持断点续传，中断后重跑同一命令即可续传。

**许可证提醒**：Qwen3-VL 官方模型卡标注 Apache 2.0,但第三方站点提示部分尺寸可能有商用限制。**商用前请自行核对 Ollama 模型页与通义官方的最新许可条款**，本文档不构成法律意见。

---

## 5. API 调用

Ollama 提供原生 API 和 OpenAI 兼容 API 两套。本项目用的是原生 `/api/chat`。

### 5.1 文本对话

```bash
curl http://127.0.0.1:11434/api/chat -d '{
  "model": "qwen3-vl:8b",
  "messages": [{"role": "user", "content": "你好"}],
  "stream": false
}'
```

### 5.2 图片输入（视觉模型）

图片以 base64 数组传入，**不要带 `data:image/jpeg;base64,` 前缀**：

```bash
curl http://127.0.0.1:11434/api/chat -d '{
  "model": "qwen3-vl:8b",
  "messages": [{
    "role": "user",
    "content": "描述这张图里发生了什么",
    "images": ["<纯 base64 字符串>"]
  }],
  "stream": false
}'
```

关键参数：

| 参数 | 说明 |
|---|---|
| `stream` | `false` 一次返回完整结果，本项目用这个 |
| `format` | 可传 JSON Schema 强制结构化输出，本项目用它约束 findings 格式 |
| `options.temperature` | `0` 最确定，本项目视觉复核用 0 |
| `options.num_predict` | 限制输出 token，本项目设 480 |

### 5.3 OpenAI 兼容接口

Ollama 也提供 `/v1/chat/completions`，可用 OpenAI SDK 直接接入：

```python
from openai import OpenAI
client = OpenAI(base_url="http://127.0.0.1:11434/v1", api_key="ollama")
resp = client.chat.completions.create(
    model="qwen3-vl:8b",
    messages=[{"role": "user", "content": "你好"}],
)
```

---

## 6. 接入本项目（视频审核）

### 6.1 代码里的安全约束（务必先理解）

`src/video-review/video-vision.service.ts` 的 `localModel()` 对 Ollama 连接做了严格限制：

1. 只允许 `http:` / `https:` 协议
2. **只允许 `127.0.0.1`、`[::1]`、`localhost` 三个本机地址**
3. 禁止 URL 里带用户名密码、路径、查询参数
4. **禁止模型名里出现 `cloud` 字样**（防止误用云端模型）
5. 调用 `/api/show` 校验模型必须有 `vision` 能力

这些限制是为了守住"素材不外传"的底线。**不要为了图方便去改这些限制**。

### 6.2 配置步骤

在 `.env` 里加两行：

```ini
VIDEO_VISION_MODEL=qwen3-vl:8b
# 默认就是 http://127.0.0.1:11434，非默认端口才需要显式写
VIDEO_VISION_BASE_URL=http://127.0.0.1:11434
```

重启 NestJS 服务：

```bash
pnpm run build && pnpm run start:prod
```

### 6.3 验证接入是否生效

```bash
# 1. 确认 Ollama 在跑且模型已加载
curl http://127.0.0.1:11434/api/tags | grep qwen3-vl

# 2. 调用项目配置接口
curl http://localhost:3000/api/video-review/config
```

返回里应包含：

```json
{
  "visionEnabled": true,
  "visionLabel": "本机视觉模型 · qwen3-vl:8b"
}
```

如果显示 `visionEnabled: false` 或 `本机检测规则`，说明配置没读到或模型校验失败——检查 `.env` 路径、Ollama 是否在本机、`ollama list` 里模型名是否完全一致（含 `:8b` 标签）。

### 6.4 与 Apple Vision 的行为差异

| 项 | Apple Vision | Ollama 视觉模型 |
|---|---|---|
| 输出 | 手部关键点数量（确定性数字） | 文字描述（JSON findings，"疑似/需复核"） |
| 判定逻辑 | 无手 → 标 `hands_not_detected` | 模型按 prompt 标 `vision_*` 类问题 |
| 速度 | 毫秒级 | 每张图数秒，6 帧约十几秒 |
| 显存 | 零 | 8~10GB |

两者都只输出"疑似/需复核"级别的问题，不直接判合格——最终结论仍由规则层 + 人工目视决定。切换后建议用几段已知素材对比一下结果，确认口径没有明显漂移再正式使用。

---

## 7. 部署模式建议

结合前面的讨论，再次强调部署形态的选择：

- **集中式（服务器跑审核）**：视频要从代理商电脑上传到服务器，先把"素材保密"的合规问题解决了再谈视觉模型。配 Ollama 是可行方案，但要配 GPU。
- **分布式（每个代理商本机跑）**：Mac 用 Apple Vision，Windows 用 Ollama（需要每台机器有显卡，门槛高）。素材完全不出本机，最符合话术要求。

对多数情况，我建议**先用纯规则模式（不配视觉）跑一段时间**，看 `review` 档的比例和实际误判情况。如果人工复核压力确实大，再上 Ollama——避免为了一个可能用不上的能力先投入硬件。

---

## 8. 常见坑

**1. `qwen3-vl` 拉取失败 / 模型不存在**
需要 Ollama 0.12.7+。老版本用不了，先 `ollama --version` 确认，升级后再拉。另外注意模型名是 `qwen3-vl:8b`（带冒号标签），不是 `qwen3-vl8b`。

**2. 显存不够被挤爆**
`ollama ps` 看当前占用。同时加载多个模型会叠加显存，用 `ollama stop <模型名>` 卸载不用的。`OLLAMA_KEEP_ALIVE=5m` 可以缩短驻留时间。

**3. 图片 base64 带了前缀**
API 的 `images` 数组里必须是纯 base64，不能带 `data:image/jpeg;base64,`，否则模型读不到。

**4. 模型输出不符合 JSON Schema**
本项目用 `format: findingsSchema` 强制结构化。如果模型版本变了导致输出漂移，检查和调整 `video-vision.service.ts` 里的 `findingsSchema` 与 `visualReviewPrompt`。

**5. 服务器重启后模型没加载**
systemd 服务会自启，但模型要等第一次请求才加载（除非设 `OLLAMA_KEEP_ALIVE=-1`）。首次调用会慢一些，属正常。

**6. 把 Ollama 暴露到公网**
再次强调：Ollama 无鉴权。**永远不要 `OLLAMA_HOST=0.0.0.0` 直接对公网开放**。本项目代码也只连本机，配了外网地址反而连不上——检查一下就知道白忙一场。

---

## 9. 附：模型商用许可核对清单

上线前自行确认（本文档不给法律结论）：

- [ ] 在 https://ollama.com/library/qwen3-vl 查看模型页的 License 字段
- [ ] 到 Qwen 官方仓库核对对应尺寸的 Model Card
- [ ] 确认你的使用场景（内部自用 / 对外服务）是否在许可范围内
- [ ] 如有限制，联系版权方获取商用授权或更换模型

---

## 10. 一条命令速查

```bash
# 安装
curl -fsSL https://ollama.com/install.sh | sh
# 拉模型
ollama pull qwen3-vl:8b
# 验证服务
curl http://127.0.0.1:11434/api/tags
# 接入项目：.env 加 VIDEO_VISION_MODEL=qwen3-vl:8b 后重启 NestJS
```
