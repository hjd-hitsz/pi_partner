# Pi Partner (`pi-partner`)

[English](./README.md)

**Pi Partner** 是一个 Google Antigravity 插件：由 Antigravity 原生 Gemini 模型担任 **主控规划与验收（Planner & Reviewer）**，由本项目内嵌的 **Pi Coding Agent**（`@earendil-works/pi-coding-agent`）调用你本机 `~/.pi/agent/` 配置的自有/本地模型担任 **执行器（Executor）**。

## 核心特性

- **逐轮结构化等价上下文同步**：增量解析 Antigravity 的 `transcript.jsonl` / `transcript_full.jsonl` 与 Markdown Artifacts，将 Antigravity 的文件/命令/检索工具（`read_file`、`write_file`、`edit_file`、`multi_replace_file_content`、`run_command`、`grep_search`、`find_by_name`、`list_dir`）等价映射为 Pi 原生工具（`read`、`write`、`edit`、`bash`、`grep`、`find`、`ls`），自动跳过 `pi-partner` 自身回声调用，并按对话 ID 1:1 追加写入持久化 Pi `SessionManager`。
- **零配置复用本机模型 + 数据完全隔离**：**严格只读**宿主机 `~/.pi/agent/models.json` 与 `auth.json`（不加锁、不回写），所有插件运行态数据、凭据覆盖、Session JSONL 与运行日志均保存在 `${PLUGIN_DATA}`（默认回退 `~/.pi-partner/data`）。
- **长任务平滑后台化与实时干预**：`execute` 默认等待 `waitSeconds`（`240s`），超时前自动转为 `running` 返回 `runId`，可通过 `status`、`steer`（`steer` / `followUp`）和 `abort` 实时查看或纠偏。
- **MCP Apps 实时观测面板**：在 Antigravity App 中提供聊天内联执行卡片以及侧边栏（`aux_pane`）/ 全屏（`global`）控制中心；在 Antigravity CLI 与 IDE 中自动降级为清晰纯文本。

## 安装使用

前置条件：Node.js `>=22`，且本机 `~/.pi/agent/` 中已配置至少一个可用模型（`models.json` / `auth.json`）。

```bash
git clone https://github.com/hjd-hitsz/pi_partner.git
cd pi_partner
npm install
npm run build
agy plugin validate --strict .
agy plugin install .
```

插件无任何变量配置弹窗，安装后即刻启用。

## 工具与斜杠命令

| 工具 | 预加载 (Eager) | 说明 |
|---|---|---|
| `execute` | 是 | 增量同步 Antigravity 上下文并在 Pi 中执行编码任务（支持 `sync` / `async`），App 中展示内联卡片 |
| `status` | 是 | 查询运行状态、已同步步数、工具轨迹、改动文件、Token 用量与日志路径 |
| `steer` | 是 | 运行中向 Pi 会话发送即时纠偏（`steer`）或排队追加指令（`followUp`） |
| `abort` | 是 | 优雅中止当前运行 |
| `monitor` | 否 | 在 Antigravity App 侧边栏或左侧 Plugins 导航打开 **Pi Partner** 控制面板 |
| `sessions` | 否 | 列出映射会话（`list`）、预览翻译上下文（`inspect`）、压缩历史（`compact`）或重置（`reset`） |
| `models` | 否 | 列出模型（`list`，支持 `includeDisabled`）、设置全局默认模型与思考深度（`set_default`）、设置或清除单对话覆盖（`set` / `use_default`），或启用/停用模型列表中的模型（`set_enabled`） |
| `update` | 否 | 面向控制面板（`visibility: ["app"]`）：检查 GitHub Release（`check`）或下载校验 SHA-256 并原子升级插件（`install`） |

斜杠命令：`/pi-delegate`、`/pi-monitor`。

## 插件界面一键升级与发版

- **控制面板内直接升级**：打开 **Pi Partner** 控制面板（`/pi-monitor`），面板启动时会自动静默检查更新，也可随时点击 **Check Update** 手动检查。检测到新版本后点击 **Upgrade to vX.Y.Z**，服务端会自动下载自包含压缩包、校验 `SHA256SUMS.txt`，并优先通过 `agy plugin install`（或同磁盘原子目录切换）完成替换，不影响 `${PLUGIN_DATA}` 中保存的会话与配置。
- **让新版本生效**：升级写盘完成后，在 Antigravity 中进入 **Customizations > Installed > Pi Partner > MCP > ⋮ > Restart** 重启 MCP Server 即可生效；若新版本包含 `skills/`、`rules/` 或 `hooks.json` 变更，请重启 Antigravity App。
- **发布新版本**：同步更新 `plugin.json` 和 `package.json` 中的 `version` 并推送 `vX.Y.Z` tag，`.github/workflows/release.yml` 会自动执行类型检查、构建、测试、插件校验并发布 `pi-partner-vX.Y.Z.tar.gz` 与 `SHA256SUMS.txt`。

## 数据隔离

| 资源 | 宿主机 `~/.pi/agent/` | Pi Partner `${PLUGIN_DATA}` |
|---|---|---|
| `models.json` | 仅只读 | 可选 `${PLUGIN_DATA}/agent/models.json` 覆盖 |
| `auth.json` | 仅只读（不加锁） | 仅写入 `${PLUGIN_DATA}/agent/auth-overlay.json` |
| `settings.json` | 首次运行时只读导入 | `${PLUGIN_DATA}/agent/settings.json` |
| `model-config.json` | 不触碰 | `${PLUGIN_DATA}/model-config.json`（全局默认模型、启用模型列表、单对话覆盖） |
| `sessions/` | 不触碰 | `${PLUGIN_DATA}/sessions/<conversationId>.jsonl` |

## 安全说明

本插件完全透传 Pi 原生编码工具能力（`read`、`bash`、`edit`、`write`、`grep`、`find`、`ls`），不做额外的路径或命令拦截。处理不可信仓库或任务时请在容器或虚拟机内运行。
