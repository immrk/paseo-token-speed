「Token 实时速率」在 Agent 输入框上方实时展示模型生成速度（tok/s）与首字延迟（TTFT）。插件不通过前端可见字符数估算，而是由守护进程只读解析本地真实会话库，默认展示最新一步模型调用的纯生成速率。

## 工作原理

打开 Agent 会话标签页时，前端通过 `speed.read` RPC 向宿主守护进程请求速率数据，服务端基于文件指纹（`dev:ino:size:mtimeNs:ctimeNs`）缓存解析结果：

- Antigravity：使用 Node 内置 `node:sqlite`（`DatabaseSync`）只读打开 `~/.gemini/antigravity-cli/conversations/<uuid>.db`，通过零依赖 protobuf 解码器解析 `steps` 与 `gen_metadata` 表，准确拆分 TTFT 与纯生成耗时。
- Claude Code：读取 `~/.claude/projects/*/<sessionId>.jsonl`，按 `message.id` 去重流式分片，提取输出、思考、输入与缓存 Token 及相邻时间戳差。
- Codex：读取 `~/.codex/sessions/**/rollout-*<sessionId>.jsonl`（支持通过 `node:zlib` 的 `zstdDecompressSync` 解压 `.jsonl.zst`），根据 `task_started` 与 `token_count` 增量计算每步速率。
- Pi：读取 `~/.pi/agent/sessions/*/*_<sessionId>.jsonl` 中助手消息的 `usage`（`output`、`reasoning`、`input`、`cacheRead`、`cacheWrite`）及耗时。
- 其他 Provider：降级使用 Paseo `agent.lastUsage` 的输出 Token 增量兜底。

Agent 运行中时，输入框胶囊每 1000 ms 轮询一次并可选按 500 ms 刷新本步已耗时；空闲时自动停止轮询，仅在状态或活跃时间变化时立刻刷新一次。

## 使用条件与要求

无需额外账号、API Key 或外部命令行工具。

- 守护进程与客户端均为 Paseo 0.20.3 或更高版本。
- 支持 macOS、Linux、Windows 守护进程宿主，前端兼容桌面端、Web、iOS 与 Android。
- 零第三方运行时依赖，无需额外构建步骤。

## 界面与设置

点击输入框上方胶囊可打开详情弹窗，顶部可直接切换展示维度（最新一步 / 本轮 / 会话均值）与计算口径（纯生成 / 含首字）并持久化，展示大号 tok/s、TTFT、纯生成耗时、输出 Token（标注含思考 Token）、缓存命中率、三口径对比卡以及最近 8 步速度柱状条明细。

在「设置 → 插件 → Token 实时速率」中可配置以下宿主级选项：

- 胶囊默认展示维度：最新一步（默认）、本轮或会话均值。
- 速率计算口径：纯生成（默认，`outputTokens * 1000 / streamMs`）或含首字（`outputTokens * 1000 / (ttftMs + streamMs)`）。
- 胶囊内附带显示 TTFT：默认关闭。
- 生成时显示实时耗时：默认开启。

界面支持简体中文与英文，自动跟随 Paseo 应用语言切换。

## 数据访问与隐私说明

- 仅本地只读：仅只读访问上述 Provider 既定本地会话目录，并通过 `realpathSync` 防止路径穿越。
- 不写入或修改任何本地文件，不执行外部命令或子进程，不发起任何外部网络请求。
- 不提取或回传聊天正文、提示词与凭证，仅在宿主守护进程与已连接 Paseo 客户端之间传输 Token 计数、耗时与模型名称。

## 已知限制

- 是否能拆分准确 TTFT 与纯生成耗时取决于 Provider 日志字段。Antigravity 提供精确 TTFT 与生成流时长；Claude Code、Codex、Pi 与兜底模式仅计算单步总耗时，不单独拆分 TTFT。
- 单步耗时小于 100 ms 或计算速率超过 10,000 tok/s 时会置空过滤，以防异常尖刺干扰。
- Antigravity SQLite 数据库短暂锁表（`SQLITE_BUSY` 或 `SQLITE_LOCKED`）时会自动回退返回上一次缓存数据，待下次刷新恢复。
