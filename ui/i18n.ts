export type Lang = "en" | "zh";

export const LANG_STORAGE_KEY = "pi-partner:lang";

const enMessages = {
	"page.dashboardTitle": "Pi Partner",
	"page.runCardTitle": "Pi Partner Run",

	"brand.name": "Pi Partner",
	"brand.subtitle": "Local Executor Control Center",

	"lang.ariaLabel": "Interface language",
	"lang.en": "EN",
	"lang.zh": "中文",

	"controls.session": "Session",
	"controls.noSessions": "No sessions yet",
	"controls.model": "Model",
	"controls.noModels": "No models configured",
	"controls.thinking": "Thinking",
	"controls.apply": "Apply",
	"controls.applyDirty": "Apply changes",
	"controls.applying": "Applying...",
	"controls.refresh": "Refresh",
	"controls.refreshing": "Refreshing...",
	"controls.compact": "Compact",
	"controls.compacting": "Compacting...",
	"controls.reset": "Reset",
	"controls.resetting": "Resetting...",
	"controls.resetConfirmTitle": "Reset session history for {session}?",
	"controls.resetConfirmDesc": "This clears Pi's persisted context file for this conversation. Host Antigravity history stays intact.",
	"controls.confirmReset": "Confirm Reset",
	"controls.cancel": "Cancel",

	"overview.ariaLabel": "Session overview",
	"overview.status": "Status",
	"overview.activeModel": "Active Model",
	"overview.workspace": "Workspace",
	"overview.syncCursor": "Sync Cursor",
	"overview.reasoning": "Reasoning",
	"overview.reasoningOff": "Direct",
	"overview.context": "Context",
	"overview.stepN": "Step #{n}",
	"overview.notSynced": "Not synced",
	"overview.persistedCount": "{count} persisted",
	"overview.noWorkspace": "Default directory",

	"tabs.live": "Live Execution",
	"tabs.context": "Context Sync",

	"empty.loadingTitle": "Connecting to Pi Partner...",
	"empty.loadingDesc": "Fetching sessions, local models, and live execution state.",
	"empty.title": "Ready to execute",
	"empty.desc": "No Pi runs recorded for this conversation yet. Delegate a coding task from Antigravity to inspect live tool calls, token usage, and modified files here.",
	"empty.hintPrefix": "Tip: Use",
	"empty.hintSuffix": "or ask Antigravity to delegate implementation to Pi Partner.",
	"empty.inspectSync": "Inspect Context Sync",
	"empty.refreshStatus": "Refresh Status",

	"sessions.title": "Mapped Sessions",
	"sessions.count": "{count} total",
	"sessions.colWorkspace": "Workspace",
	"sessions.colModel": "Model",
	"sessions.colSync": "Sync",
	"sessions.colStatus": "Status",
	"sessions.colUpdated": "Updated",
	"sessions.currentBadge": "Active",

	"run.task": "Task",
	"run.syncedSteps": "Synced {count} steps",
	"run.translatedMessages": "{count} messages",
	"run.duration": "Duration",
	"run.tokenUsage": "Token Usage",
	"run.tokensIn": "Input",
	"run.tokensOut": "Output",
	"run.tokensCache": "Cache Read",
	"run.tokensTotal": "Total",
	"run.modifiedFiles": "Modified Files",
	"run.modifiedCount": "{count} files",
	"run.output": "Output",
	"run.error": "Error",
	"run.log": "Log",
	"run.copy": "Copy",
	"run.copied": "Copied",
	"run.toolTrace": "Tool Trace",
	"run.toolCalls": "{count} calls",
	"run.args": "Arguments",
	"run.result": "Result",
	"run.waitingCard": "Waiting for Pi Partner execution...",

	"steer.deliveryAriaLabel": "Delivery mode",
	"steer.steer": "Steer",
	"steer.followUp": "Follow-up",
	"steer.placeholder": "Send guidance or follow-up to Pi...",
	"steer.cardPlaceholder": "Steer Pi mid-run...",
	"steer.send": "Send",
	"steer.sending": "Sending...",
	"steer.abort": "Abort",
	"steer.aborting": "Aborting...",

	"context.loading": "Loading synced context...",
	"context.syncOverview": "Sync Overview",
	"context.cursorStep": "Cursor at step #{n}",
	"context.persisted": "Persisted",
	"context.pendingSteps": "Pending Steps",
	"context.mappedTools": "Mapped Tools",
	"context.artifacts": "Artifacts",
	"context.skippedEcho": "Skipped Echo",
	"context.externalNotes": "External Notes",
	"context.hostBridge": "Host Bridge",
	"context.hostModel": "Host Model",
	"context.transcriptLinked": "Transcript Linked",
	"context.transcriptMissing": "Transcript Pending",
	"context.pendingDelta": "Pending Delta",
	"context.allCaughtUp": "All caught up — no pending turns to sync.",
	"context.persistedMessages": "Persisted Pi Messages",
	"context.recentTail": "Recent {shown} of {total}",
	"context.noPersisted": "No persisted messages yet.",

	"status.running": "Running",
	"status.completed": "Completed",
	"status.failed": "Failed",
	"status.aborted": "Aborted",
	"status.ready": "Ready",
	"status.done": "Done",
	"status.error": "Error",

	"thinking.off": "Off",
	"thinking.minimal": "Minimal",
	"thinking.low": "Low",
	"thinking.medium": "Medium",
	"thinking.high": "High",
	"thinking.xhigh": "Max",

	"role.user": "User",
	"role.assistant": "Assistant",
	"role.toolResult": "Tool Result",
	"role.custom": "System Note",

	"time.liveElapsed": "Live · {elapsed}",
	"time.justNow": "Just now",
	"time.minutesAgo": "{n}m ago",
	"time.hoursAgo": "{n}h ago",
	"time.daysAgo": "{n}d ago",

	"toast.modelApplied": "Model switched to {model}",
	"toast.defaultSaved": "Global default set to {model} ({thinking})",
	"toast.defaultSavedAutoEnabled": "Global default set to {model} and enabled in model list",
	"toast.sessionUseDefault": "Conversation now follows global default ({model})",
	"toast.modelEnabled": "Enabled {model}",
	"toast.modelDisabled": "Disabled {model}",
	"toast.modelsBulkUpdated": "Updated models: {enabled}/{total} enabled",
	"toast.defaultPromoted": "Disabled previous default; default switched to {model}",
	"toast.compacted": "Compacted session ({tokens} tokens before)",
	"toast.reset": "Session reset",
	"toast.steered": "Sent {mode} message",
	"toast.aborted": "Run aborted",
	"toast.noActiveRun": "No active run to abort",
	"toast.refreshed": "Refreshed",
	"toast.error": "Action failed: {message}",

	"controls.defaultSection": "Global Default",
	"controls.defaultModel": "Default Model",
	"controls.defaultThinking": "Default Thinking",
	"controls.saveDefault": "Save Default",
	"controls.saveDefaultDirty": "Save Default",
	"controls.savingDefault": "Saving...",
	"controls.manageModels": "Models ({enabled}/{total})",
	"controls.defaultFallbackHint": "Fallback (not pinned)",
	"controls.noEnabledModels": "No enabled models",
	"controls.allDisabledWarning": "All models are currently disabled. Enable at least one model in the Models tab before running tasks.",
	"controls.openModelsTab": "Manage Models",

	"controls.sessionSection": "Conversation Override",
	"controls.followDefaultBadge": "Following Default",
	"controls.customOverrideBadge": "Custom Override",
	"controls.useDefault": "Use Default",
	"controls.followDefaultOption": "Follow Default ({model})",
	"controls.followDefaultNone": "Follow Default (none)",
	"controls.enabledGroupLabel": "Enabled Models",

	"overview.sourceDefault": "Default",
	"overview.sourceOverride": "Custom",

	"tabs.models": "Models",

	"models.summaryTitle": "Available Models",
	"models.summaryDesc": "Choose which models from ~/.pi/agent/ are enabled for Pi Partner and set your global default.",
	"models.enabledCount": "{enabled} of {total} enabled",
	"models.searchPlaceholder": "Filter by provider, model ID, or name...",
	"models.filterAll": "All ({count})",
	"models.filterEnabled": "Enabled ({count})",
	"models.filterDisabled": "Disabled ({count})",
	"models.enableAll": "Enable All",
	"models.disableAll": "Disable All",
	"models.providerCount": "{enabled}/{total} enabled",
	"models.defaultBadge": "Default",
	"models.setDefaultBtn": "Set Default",
	"models.reasoningChip": "Reasoning",
	"models.toggleAria": "Toggle {model}",
	"models.emptyConfiguredTitle": "No models configured",
	"models.emptyConfiguredDesc": "Configure providers and credentials in ~/.pi/agent/models.json and auth.json to manage models here.",
	"models.noMatches": "No models match the current search or filter.",
	"models.clearFilter": "Clear Filters",

	"update.check": "Check Update",
	"update.checking": "Checking...",
	"update.availableTitle": "Update available: v{current} → v{latest}",
	"update.releaseLink": "Release",
	"update.releaseNotes": "Release notes",
	"update.upgradeBtn": "Upgrade to v{version}",
	"update.upgradingTitle": "Installing v{version}...",
	"update.upgradingBadge": "Upgrading",
	"update.upgradingDesc": "Downloading release archive, verifying SHA-256 checksum, and staging atomic install.",
	"update.upgradedTitle": "Upgraded to v{version}",
	"update.restartBadge": "Restart Required",
	"update.restartHint": "Restart the MCP server via Customizations > Installed > Pi Partner > MCP > ⋮ > Restart (or restart Antigravity App if skills, rules, or hooks changed).",
	"update.failedTitle": "Upgrade failed",
	"update.retry": "Retry",
	"update.dismiss": "Dismiss",
	"update.busyHint": "Wait for the active Pi run to finish or abort before upgrading.",
	"update.unavailable": "Automatic upgrade is unavailable for this installation.",
	"update.upToDate": "Pi Partner v{current} is up to date (latest: v{latest}).",
	"update.noReleases": "No GitHub releases published yet (current: v{current}).",
} as const;

export type MessageKey = keyof typeof enMessages;

const zhMessages: Record<MessageKey, string> = {
	"page.dashboardTitle": "Pi Partner 控制中心",
	"page.runCardTitle": "Pi Partner 执行卡片",

	"brand.name": "Pi Partner",
	"brand.subtitle": "本地执行器控制中心",

	"lang.ariaLabel": "界面语言",
	"lang.en": "EN",
	"lang.zh": "中文",

	"controls.session": "会话",
	"controls.noSessions": "暂无会话",
	"controls.model": "模型",
	"controls.noModels": "未配置可用模型",
	"controls.thinking": "思考深度",
	"controls.apply": "应用配置",
	"controls.applyDirty": "应用更改",
	"controls.applying": "应用中...",
	"controls.refresh": "刷新",
	"controls.refreshing": "刷新中...",
	"controls.compact": "压缩",
	"controls.compacting": "压缩中...",
	"controls.reset": "重置",
	"controls.resetting": "重置中...",
	"controls.resetConfirmTitle": "确定重置会话 {session} 的历史记录？",
	"controls.resetConfirmDesc": "这将清理 Pi 为该对话持久化的上下文文件，不会影响 Antigravity 宿主历史记录。",
	"controls.confirmReset": "确认重置",
	"controls.cancel": "取消",

	"overview.ariaLabel": "会话概览",
	"overview.status": "状态",
	"overview.activeModel": "当前模型",
	"overview.workspace": "工作目录",
	"overview.syncCursor": "同步游标",
	"overview.reasoning": "推理",
	"overview.reasoningOff": "标准",
	"overview.context": "上下文",
	"overview.stepN": "第 {n} 步",
	"overview.notSynced": "未同步",
	"overview.persistedCount": "已保存 {count} 条",
	"overview.noWorkspace": "默认目录",

	"tabs.live": "实时执行",
	"tabs.context": "上下文同步",

	"empty.loadingTitle": "正在连接 Pi Partner...",
	"empty.loadingDesc": "正在加载会话列表、本地模型配置与实时执行状态。",
	"empty.title": "就绪，等待执行",
	"empty.desc": "当前对话尚未记录 Pi 运行任务。从 Antigravity 委派编码任务后，可在此实时查看工具轨迹、Token 用量与变更文件。",
	"empty.hintPrefix": "提示：使用",
	"empty.hintSuffix": "或直接让 Antigravity 将任务委派给 Pi Partner 执行。",
	"empty.inspectSync": "查看上下文同步",
	"empty.refreshStatus": "刷新状态",

	"sessions.title": "已映射会话",
	"sessions.count": "共 {count} 个",
	"sessions.colWorkspace": "工作区",
	"sessions.colModel": "模型",
	"sessions.colSync": "同步游标",
	"sessions.colStatus": "状态",
	"sessions.colUpdated": "更新时间",
	"sessions.currentBadge": "当前",

	"run.task": "任务",
	"run.syncedSteps": "已同步 {count} 步",
	"run.translatedMessages": "{count} 条消息",
	"run.duration": "耗时",
	"run.tokenUsage": "Token 用量",
	"run.tokensIn": "输入",
	"run.tokensOut": "输出",
	"run.tokensCache": "缓存读取",
	"run.tokensTotal": "总计",
	"run.modifiedFiles": "变更文件",
	"run.modifiedCount": "{count} 个文件",
	"run.output": "执行输出",
	"run.error": "错误信息",
	"run.log": "日志",
	"run.copy": "复制",
	"run.copied": "已复制",
	"run.toolTrace": "工具调用轨迹",
	"run.toolCalls": "{count} 次调用",
	"run.args": "参数",
	"run.result": "结果",
	"run.waitingCard": "等待 Pi Partner 执行...",

	"steer.deliveryAriaLabel": "发送模式",
	"steer.steer": "即时纠偏",
	"steer.followUp": "排队追加",
	"steer.placeholder": "向 Pi 会话发送实时纠偏或追加指令...",
	"steer.cardPlaceholder": "在运行中向 Pi 发送纠偏指令...",
	"steer.send": "发送",
	"steer.sending": "发送中...",
	"steer.abort": "中止",
	"steer.aborting": "中止中...",

	"context.loading": "正在加载同步上下文...",
	"context.syncOverview": "同步概览",
	"context.cursorStep": "游标位于第 {n} 步",
	"context.persisted": "已持久化",
	"context.pendingSteps": "待同步步数",
	"context.mappedTools": "映射工具",
	"context.artifacts": "产物",
	"context.skippedEcho": "跳过回声",
	"context.externalNotes": "外部备注",
	"context.hostBridge": "宿主上下文桥接",
	"context.hostModel": "宿主模型",
	"context.transcriptLinked": "已关联对话记录",
	"context.transcriptMissing": "待关联对话记录",
	"context.pendingDelta": "待同步增量",
	"context.allCaughtUp": "已全部同步，暂无待处理增量。",
	"context.persistedMessages": "已持久化的 Pi 消息",
	"context.recentTail": "最近 {shown} / 共 {total} 条",
	"context.noPersisted": "暂无持久化消息。",

	"status.running": "运行中",
	"status.completed": "已完成",
	"status.failed": "失败",
	"status.aborted": "已中止",
	"status.ready": "就绪",
	"status.done": "完成",
	"status.error": "错误",

	"thinking.off": "关闭",
	"thinking.minimal": "极简",
	"thinking.low": "低",
	"thinking.medium": "中",
	"thinking.high": "高",
	"thinking.xhigh": "极高",

	"role.user": "用户",
	"role.assistant": "助手",
	"role.toolResult": "工具结果",
	"role.custom": "系统备注",

	"time.liveElapsed": "运行中 · {elapsed}",
	"time.justNow": "刚刚",
	"time.minutesAgo": "{n} 分钟前",
	"time.hoursAgo": "{n} 小时前",
	"time.daysAgo": "{n} 天前",

	"toast.modelApplied": "已切换模型为 {model}",
	"toast.defaultSaved": "全局默认模型已设为 {model}（思考：{thinking}）",
	"toast.defaultSavedAutoEnabled": "已将 {model} 设为全局默认并自动启用",
	"toast.sessionUseDefault": "当前对话已恢复跟随全局默认（{model}）",
	"toast.modelEnabled": "已启用 {model}",
	"toast.modelDisabled": "已停用 {model}",
	"toast.modelsBulkUpdated": "已更新模型列表：当前启用 {enabled}/{total}",
	"toast.defaultPromoted": "原默认模型已停用，默认模型已自动切换为 {model}",
	"toast.compacted": "会话已压缩（压缩前 {tokens} tokens）",
	"toast.reset": "会话已重置",
	"toast.steered": "已发送{mode}消息",
	"toast.aborted": "已中止当前运行",
	"toast.noActiveRun": "当前没有正在运行的任务",
	"toast.refreshed": "已刷新",
	"toast.error": "操作失败：{message}",

	"controls.defaultSection": "全局默认配置",
	"controls.defaultModel": "默认模型",
	"controls.defaultThinking": "默认思考深度",
	"controls.saveDefault": "保存默认",
	"controls.saveDefaultDirty": "保存默认更改",
	"controls.savingDefault": "保存中...",
	"controls.manageModels": "管理模型 ({enabled}/{total})",
	"controls.defaultFallbackHint": "自动回退（未固定）",
	"controls.noEnabledModels": "无已启用模型",
	"controls.allDisabledWarning": "当前所有模型均已禁用。请先在“模型管理”标签页启用至少一个模型后再执行任务。",
	"controls.openModelsTab": "前往管理模型",

	"controls.sessionSection": "当前对话模型",
	"controls.followDefaultBadge": "跟随默认",
	"controls.customOverrideBadge": "单独指定",
	"controls.useDefault": "恢复默认",
	"controls.followDefaultOption": "跟随全局默认（{model}）",
	"controls.followDefaultNone": "跟随全局默认（未设置）",
	"controls.enabledGroupLabel": "已启用模型",

	"overview.sourceDefault": "默认",
	"overview.sourceOverride": "单独指定",

	"tabs.models": "模型管理",

	"models.summaryTitle": "可用模型列表",
	"models.summaryDesc": "选择启用或停用 ~/.pi/agent/ 中配置的模型，并设置全局默认执行模型。",
	"models.enabledCount": "已启用 {enabled} / {total}",
	"models.searchPlaceholder": "按供应商、模型 ID 或名称搜索...",
	"models.filterAll": "全部 ({count})",
	"models.filterEnabled": "已启用 ({count})",
	"models.filterDisabled": "已禁用 ({count})",
	"models.enableAll": "全部启用",
	"models.disableAll": "全部停用",
	"models.providerCount": "已启用 {enabled}/{total}",
	"models.defaultBadge": "默认",
	"models.setDefaultBtn": "设为默认",
	"models.reasoningChip": "推理",
	"models.toggleAria": "切换 {model} 启用状态",
	"models.emptyConfiguredTitle": "未配置模型",
	"models.emptyConfiguredDesc": "请先在 ~/.pi/agent/models.json 和 auth.json 中配置模型与凭据。",
	"models.noMatches": "没有符合当前搜索或筛选条件的模型。",
	"models.clearFilter": "清除筛选",

	"update.check": "检查更新",
	"update.checking": "检查中...",
	"update.availableTitle": "发现新版本：v{current} → v{latest}",
	"update.releaseLink": "查看发布",
	"update.releaseNotes": "更新说明",
	"update.upgradeBtn": "升级到 v{version}",
	"update.upgradingTitle": "正在升级到 v{version}...",
	"update.upgradingBadge": "升级中",
	"update.upgradingDesc": "正在下载发布包、校验 SHA-256 哈希并执行原子安装。",
	"update.upgradedTitle": "已升级至 v{version}",
	"update.restartBadge": "需重启生效",
	"update.restartHint": "请在 Antigravity 中进入 Customizations > Installed > Pi Partner > MCP > ⋮ > Restart 重启服务；若更新包含 skills、rules 或 hooks 变更，请重启 Antigravity App。",
	"update.failedTitle": "升级失败",
	"update.retry": "重试",
	"update.dismiss": "关闭",
	"update.busyHint": "请等待当前 Pi 任务完成或中止后再升级。",
	"update.unavailable": "当前安装方式不支持自动升级。",
	"update.upToDate": "Pi Partner v{current} 已是最新版本（最新：v{latest}）。",
	"update.noReleases": "尚无已发布的 GitHub Release（当前：v{current}）。",
};

export const MESSAGES: Record<Lang, Record<MessageKey, string>> = {
	en: enMessages,
	zh: zhMessages,
};

function resolveStorage(explicit?: Pick<Storage, "getItem" | "setItem"> | null): Storage | null {
	if (explicit !== undefined) return explicit as Storage | null;
	try {
		return typeof window !== "undefined" ? window.localStorage : null;
	} catch {
		return null;
	}
}

export function getInitialLang(storage?: Pick<Storage, "getItem"> | null): Lang {
	try {
		const target = storage !== undefined ? storage : resolveStorage();
		const saved = target?.getItem(LANG_STORAGE_KEY);
		return saved === "zh" ? "zh" : "en";
	} catch {
		return "en";
	}
}

export function saveLang(lang: Lang, storage?: Pick<Storage, "setItem"> | null): void {
	try {
		const target = storage !== undefined ? storage : resolveStorage();
		target?.setItem(LANG_STORAGE_KEY, lang);
	} catch {
		// Sandboxed MCP Apps iframes may block storage access; ignore safely.
	}
}

export function applyDocumentLang(lang: Lang, titleKey: "page.dashboardTitle" | "page.runCardTitle"): void {
	if (typeof document === "undefined") return;
	document.documentElement.lang = lang === "zh" ? "zh-CN" : "en";
	document.title = t(lang, titleKey);
}

export function t(lang: Lang, key: MessageKey, vars?: Record<string, string | number>): string {
	const dict = MESSAGES[lang] ?? MESSAGES.en;
	let template = dict[key] ?? MESSAGES.en[key] ?? String(key);
	if (vars) {
		for (const [k, v] of Object.entries(vars)) {
			template = template.replaceAll(`{${k}}`, String(v));
		}
	}
	return template;
}

export function formatCompactNumber(n: number | undefined): string {
	if (typeof n !== "number" || !Number.isFinite(n)) return "0";
	if (n >= 1_000_000) {
		const val = n / 1_000_000;
		return `${Number.isInteger(val) ? val : val.toFixed(1)}M`;
	}
	if (n >= 1_000) {
		const val = n / 1_000;
		return `${Number.isInteger(val) ? val : val.toFixed(1)}k`;
	}
	return String(Math.round(n));
}

export function formatSpanMs(ms: number): string {
	const safeMs = Math.max(0, ms);
	if (safeMs < 1000) return `${Math.round(safeMs)}ms`;
	const sec = safeMs / 1000;
	if (sec < 60) return `${sec.toFixed(1)}s`;
	const mins = Math.floor(sec / 60);
	const remSec = Math.round(sec % 60);
	if (mins < 60) return remSec > 0 ? `${mins}m ${remSec}s` : `${mins}m`;
	const hrs = Math.floor(mins / 60);
	const remMins = mins % 60;
	return remMins > 0 ? `${hrs}h ${remMins}m` : `${hrs}h`;
}

export function formatDuration(startedAt: string, endedAt?: string, lang: Lang = "en"): string {
	const start = Date.parse(startedAt);
	if (Number.isNaN(start)) return endedAt ? "—" : t(lang, "time.liveElapsed", { elapsed: "0.0s" });
	const end = endedAt ? Date.parse(endedAt) : Date.now();
	const elapsed = formatSpanMs(Math.max(0, (Number.isNaN(end) ? Date.now() : end) - start));
	if (endedAt) return elapsed;
	return t(lang, "time.liveElapsed", { elapsed });
}

export function formatRelativeTime(iso: string | undefined, lang: Lang): string {
	if (!iso) return "—";
	const ts = Date.parse(iso);
	if (Number.isNaN(ts)) return "—";
	const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
	if (diffSec < 60) return t(lang, "time.justNow");
	const mins = Math.floor(diffSec / 60);
	if (mins < 60) return t(lang, "time.minutesAgo", { n: mins });
	const hrs = Math.floor(mins / 60);
	if (hrs < 24) return t(lang, "time.hoursAgo", { n: hrs });
	const days = Math.floor(hrs / 24);
	return t(lang, "time.daysAgo", { n: days });
}

export function formatStatus(status: string | undefined, lang: Lang): string {
	switch (status) {
		case "running":
			return t(lang, "status.running");
		case "completed":
			return t(lang, "status.completed");
		case "failed":
			return t(lang, "status.failed");
		case "aborted":
			return t(lang, "status.aborted");
		case "done":
			return t(lang, "status.done");
		case "error":
			return t(lang, "status.error");
		default:
			return t(lang, "status.ready");
	}
}

export function formatThinkingLevel(level: string | undefined, lang: Lang): string {
	switch (level) {
		case "off":
			return t(lang, "thinking.off");
		case "minimal":
			return t(lang, "thinking.minimal");
		case "low":
			return t(lang, "thinking.low");
		case "medium":
			return t(lang, "thinking.medium");
		case "high":
			return t(lang, "thinking.high");
		case "xhigh":
			return t(lang, "thinking.xhigh");
		default:
			return level || t(lang, "thinking.off");
	}
}

export function formatRole(role: string, lang: Lang): string {
	switch (role) {
		case "user":
			return t(lang, "role.user");
		case "assistant":
			return t(lang, "role.assistant");
		case "toolResult":
			return t(lang, "role.toolResult");
		case "custom":
			return t(lang, "role.custom");
		default:
			return role;
	}
}
