# Pi Partner (`pi-partner`)

[English](./README.md)

**Pi Partner** 是一个 Google Antigravity 插件：由 Antigravity 原生 Gemini 模型担任 **主控规划与验收（Planner & Reviewer）**，由本项目内嵌的 **Pi Coding Agent**（`@earendil-works/pi-coding-agent`）调用你本机 `~/.pi/agent/` 配置的自有/本地模型担任 **执行器（Executor）**。

## 核心特性

- **逐轮结构化等价上下文同步**：增量解析 Antigravity 的 `transcript.jsonl` / `transcript_full.jsonl` 与 Markdown Artifacts，将 Antigravity 的文件/命令/检索工具（`read_file`、`write_file`、`edit_file`、`multi_replace_file_content`、`run_command`、`grep_search`、`find_by_name`、`list_dir`）等价映射为 Pi 原生工具（`read`、`write`、`edit`、`bash`、`grep`、`find`、`ls`），自动跳过 `pi-partner` 自身回声调用，并按对话 ID 1:1 追加写入持久化 Pi `SessionManager`。
- **零配置复用本机模型 + 数据完全隔离**：**严格只读**宿主机 `~/.pi/agent/models.json` 与 `auth.json`（不加锁、不回写），所有插件运行态数据、凭据覆盖、隔离策略配置、热分叉记录、Worktree、Session JSONL 与运行日志均保存在 `${PLUGIN_DATA}`（默认回退 `~/.pi-partner/data`）。
- **防上下文爆炸剪枝与按需分页**：对 `execute` / `status` 输出自动执行 Markdown 代码块围栏安全截断（默认 `6000` 字符，完整原文落盘日志目录）并剔除默认结构化载荷中的重型 Patch，需要全文时通过 `status(runId, offset, limit)` 无损分页续读。
- **零污染净增量 Diff 与上下文水位条**：运行前通过 `git stash create` 建立只读零提交基线（不改变 `HEAD`、暂存区或用户的 `stash` 列表），面板实时渲染本轮净 `+N -M` 文件胶囊与红绿 Diff 查看器，并配有顶栏上下文窗口水位条（`70%` 提示 / `85%` 高危），支持空闲立即压缩或运行中排队跑完压缩。
- **热分叉与智能 Git Worktree 并发隔离**：支持在不打断现有运行的前提下从当前分支创建 `__fork_` JSONL 热记忆分叉，并在 `in_place` / `smart`（默认：单任务就地运行，同仓库并发自动建 Worktree）/ `always` 三档隔离策略下并行执行多任务；隔离改动经主控审查后调用 `apply_worktree`（干跑冲突预检，不自动提交）合入主目录。
- **原生后台任务托管 + 右侧边栏自动驻留**：`execute` 默认配置 `"background": "always"` 与 `"timeoutSeconds": -1`，阻塞执行至终态并上报 MCP `notifications/progress` 与宿主取消信号联动（`AbortSignal` -> `hub.abort()`）；发起委托后主模型顺手调用一次预加载前台工具 `monitor`（`"eager": true`, `"background": "off"`）即可自动在右侧弹开并复用 **Pi Partner** 控制面板，主对话保持清爽不阻塞，任务完成后自动唤醒并可在右侧直接通过 `steer` / `followUp` / `abort` 干预。
- **MCP Apps 实时工作台面板**：在 Antigravity App 中提供 Execution-First 侧边栏（`aux_pane`）/ 全屏（`global`）控制中心及内联卡片（支持多运行切换、可点击红绿 Diff、上下文水位条、热分叉管理、Step Card 时间轴、动态模型思考档位与 Markdown 报告渲染）；在 Antigravity CLI 与 IDE 中自动降级为清晰纯文本。

## 安装使用

前置条件：Node.js `>=22`，且本机 `~/.pi/agent/` 中已配置至少一个可用模型（`models.json` / `auth.json`）。

### 方式一：从 GitHub Release 压缩包安装（推荐）

Release 压缩包为自包含产物（已预编译 `dist/` 与生产依赖 `node_modules/`，且不含 `.git/` 目录），无需手动构建，并可直接使用**控制面板内一键升级**。

```bash
TMP_DIR=$(mktemp -d)
TAG=$(curl -fsSLI -o /dev/null -w '%{url_effective}' https://github.com/hjd-hitsz/pi_partner/releases/latest | sed 's|.*/||')
curl -fsSL "https://github.com/hjd-hitsz/pi_partner/releases/download/${TAG}/pi-partner-${TAG}.tar.gz" -o "$TMP_DIR/pi-partner.tar.gz"
tar -xzf "$TMP_DIR/pi-partner.tar.gz" -C "$TMP_DIR"
agy plugin install "$TMP_DIR/pi-partner"
rm -rf "$TMP_DIR"
```

> **无 `agy` CLI（仅使用 Antigravity App）**：可从 [GitHub Releases](https://github.com/hjd-hitsz/pi_partner/releases) 下载 `pi-partner-vX.Y.Z.tar.gz`，解压后将 `pi-partner` 目录直接拷贝/覆盖到 `~/.gemini/config/plugins/pi-partner`（`${PLUGIN_DATA}` 单独存放，不会被覆盖）。

### 方式二：从源码构建安装（本地开发）

```bash
git clone https://github.com/hjd-hitsz/pi_partner.git
cd pi_partner
npm install
npm run build
agy plugin validate --strict .
rm -rf .tmp/release
npm run package:release -- --use-existing-node-modules
tar -xzf .tmp/release/pi-partner-v*.tar.gz -C .tmp/release
agy plugin install .tmp/release/pi-partner
```

> **注意**：如需使用控制面板内一键升级，请勿在 Git 克隆目录直接执行 `agy plugin install .`。该命令会把 `.git/` 一并拷贝进 `~/.gemini/config/plugins/pi-partner/`，导致控制面板将其识别为 `dev-repo`（开发仓库）而隐藏一键升级按钮。

插件无任何变量配置弹窗，安装后即刻启用。

## 工具、专属主代理与斜杠命令

| 工具 | 预加载 (Eager) | 说明 |
|---|---|---|
| `execute` | 是 | 增量同步 Antigravity 上下文并在 Pi 中执行编码任务（`"background": "always"`，`"timeoutSeconds": -1`），支持 `fork`/`branchId`、`worktree`（`true\|"auto"\|false`）、`label`、可选定时唤醒 `waitSeconds` 与 `maxOutputChars` |
| `wait` | 是 | 以原生后台任务（`"background": "always"`）重新挂载等待运行中的 Pi 任务直至完成或下一次 `waitSeconds` 定时唤醒（若任务已结束则立即返回终态结果） |
| `monitor` | 是 | 在 Antigravity App 右侧边栏（`aux_pane`，`"background": "off"`）或左侧 Plugins 全屏（`global`）自动弹开并复用 **Pi Partner** 实时工作台，展示多运行切换、红绿 Diff、上下文水位与分支状态 |
| `status` | 是 | 按需查询运行状态（`runId`）、已同步步数、工具轨迹、净增量 Diff（`includeDiff`/`diffFile`）、`includeRuns`、上下文水位或无损分页输出（`offset`/`limit`） |
| `steer` | 是 | 运行中向 Pi 会话发送即时纠偏（`steer`）或排队追加指令（`followUp`），多任务并发时支持指定 `runId` |
| `abort` | 是 | 优雅中止当前运行（多任务并发时支持指定 `runId`，并自动响应宿主 `AbortSignal` / Overview Cancel Task） |
| `sessions` | 否 | 列出映射会话（`list`）、预览上下文/水位/分支/Worktree（`inspect`）、压缩或排队压缩（`compact` / `cancel_compact`）、热分叉管理（`branches` / `fork` / `switch_branch` / `delete_branch`）、工作树策略与合入清理（`set_worktree_mode` / `worktrees` / `apply_worktree` / `cleanup_worktree`）、界面语言持久化（`get_ui_language` / `set_ui_language`）或重置（`reset`） |
| `models` | 否 | 列出模型（`list`，支持 `includeDisabled` 与各模型实际思考档位）、设置全局默认模型与思考深度（`set_default`）、设置或清除单对话覆盖（`set` / `use_default`），或启用/停用模型（`set_enabled`） |
| `update` | 否 | 面向控制面板（`visibility: ["app"]`）：检查 GitHub Release（`check`）或下载校验 SHA-256 并原子升级插件（`install`） |

- **内置协作规划主代理（`agents/pi-partner.md`）**：可在 Antigravity App 会话代理选择器、CLI `/agents` 或 `agy --agent pi-partner` 中选为对话主代理；采用提示词优先分流策略——纯问答及 1–3 步可直出的短改动直接本地完成（不拿执行器当写文件代理），实质性多文件实现、重构与编译测试闭环按契约委派给 `mcp_pi-partner_pi_execute`，并由 `hooks.json`（`PostToolUse` + `PreInvocation`）在陷入多轮直改/试错循环时发出非阻塞软提醒。
- **斜杠命令**：`/pi-delegate`、`/pi-monitor`。

## 在 Antigravity 中升级与发版

Antigravity 宿主的 **Customizations > Installed** 界面仅对官方 Marketplace 插件提供自动更新（本地安装的插件只有启用/停用/卸载菜单，且 `agy plugin` CLI 也无 `update` 子命令）。请通过 Pi Partner 控制面板或重新执行 `agy plugin install` 完成更新。

- **控制面板内一键升级（推荐）**：打开 **Pi Partner** 控制面板（`/pi-monitor`），面板启动时会自动静默检查更新，也可随时点击 **Check Update / 检查更新** 手动检查。检测到新版本后点击 **Upgrade to vX.Y.Z / 升级到 vX.Y.Z**，服务端会自动下载自包含压缩包、校验 `SHA256SUMS.txt`，并优先通过 `agy plugin install`（或同磁盘原子目录切换）完成替换，不影响 `${PLUGIN_DATA}` 中保存的会话与配置。
- **排查：只能看到「检查更新 / 查看发布」，看不到「升级到 vX.Y.Z」按钮**：
  - 若此前在 Git 克隆目录执行过 `agy plugin install .`，`.git/` 会被一并拷入 `~/.gemini/config/plugins/pi-partner/`。删除已安装目录中的 `.git`（`rm -rf ~/.gemini/config/plugins/pi-partner/.git`）或改用 GitHub Release 压缩包重新安装，然后重新点击 **Check Update / 检查更新** 即可。
  - 仅当 GitHub 最新 Release 版本严格高于当前已安装版本时，才会显示升级按钮。
- **命令行 / 手动目录覆盖升级**：重新执行上方 GitHub Release 安装命令（`agy plugin install` 会原子替换 `~/.gemini/config/plugins/pi-partner/` 并保留 `${PLUGIN_DATA}`），或在无 `agy` CLI 时手动替换 `~/.gemini/config/plugins/pi-partner/` 目录。若从本地源码更新，请先 `git pull && npm install && npm run build`，再按方式二打包安装。
- **让新版本生效（必做）**：升级写盘完成后，在 Antigravity App 中进入 **Customizations > Installed > Pi Partner > MCP > ⋮ > Restart** 重启 MCP Server 即可生效；若新版本包含 `skills/`、`rules/`、`agents/`、`mcp_config.json` 或 `hooks.json` 变更，请重启 Antigravity App（CLI 用户重新启动 `agy` 会话即可）。
- **发布新版本**：同步更新 `plugin.json` 和 `package.json` 中的 `version` 并推送 `vX.Y.Z` tag，`.github/workflows/release.yml` 会自动执行类型检查、构建、测试、插件校验并发布 `pi-partner-vX.Y.Z.tar.gz` 与 `SHA256SUMS.txt`。

## 数据隔离

| 资源 | 宿主机 `~/.pi/agent/` | Pi Partner `${PLUGIN_DATA}` |
|---|---|---|
| `models.json` | 仅只读 | 可选 `${PLUGIN_DATA}/agent/models.json` 覆盖 |
| `auth.json` | 仅只读（不加锁） | 仅写入 `${PLUGIN_DATA}/agent/auth-overlay.json` |
| `settings.json` | 首次运行时只读导入 | `${PLUGIN_DATA}/agent/settings.json` |
| `model-config.json` | 不触碰 | `${PLUGIN_DATA}/model-config.json`（全局默认模型、启用模型列表、单对话覆盖） |
| `runtime-config.json` | 不触碰 | `${PLUGIN_DATA}/runtime-config.json`（全局 Worktree 隔离策略：`in_place` \| `smart` \| `always`，及界面语言：`en` \| `zh`） |
| `branches/` | 不触碰 | `${PLUGIN_DATA}/branches/<conversationId>.json`（热分叉注册表与活跃分支指针） |
| `worktrees/` | 不触碰 | `${PLUGIN_DATA}/worktrees/`（隔离 Git Worktree 工作区与状态注册表） |
| `sessions/` | 不触碰 | `${PLUGIN_DATA}/sessions/<conversationId>.jsonl`（含 `__fork_<branchId>.jsonl`） |

## 安全说明

本插件完全透传 Pi 原生编码工具能力（`read`、`bash`、`edit`、`write`、`grep`、`find`、`ls`），不做额外的路径或命令拦截。处理不可信仓库或任务时请在容器或虚拟机内运行。
