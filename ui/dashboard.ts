import { App, applyDocumentTheme, applyHostStyleVariables } from "@modelcontextprotocol/ext-apps";
import type { BridgeContext, RunState, SessionSummary, ToolTraceItem, UpdateCheckResult, UpdateInstallResult } from "../src/types.js";
import {
	applyDocumentLang,
	formatCompactNumber,
	formatDuration,
	formatRelativeTime,
	formatRole,
	formatSpanMs,
	formatStatus,
	formatThinkingLevel,
	getInitialLang,
	saveLang,
	t,
	type Lang,
} from "./i18n.js";
import { icons, toolIcon } from "./icons.js";

declare const __PI_PARTNER_VERSION__: string;

interface ModelItem {
	provider: string;
	id: string;
	name: string;
	reasoning: boolean;
	contextWindow?: number;
}

interface InspectInfo {
	conversationId: string;
	bridge?: BridgeContext;
	cursor: { lastSyncedStepIndex: number };
	persistedMessageCount: number;
	persistedPreview: Array<{ role: string; summary: string }>;
	pendingDeltaStats: {
		syncedSteps: number;
		mappedToolCalls: number;
		skippedEchoCalls: number;
		externalNotes: number;
		syncedArtifacts: number;
	};
	pendingPreview: Array<{ role: string; summary: string }>;
}

type BusyAction = "refresh" | "applyModel" | "compact" | "reset" | "steer" | "abort" | null;

const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh"] as const;

const root = document.getElementById("app")!;
const app = new App({ name: "pi-partner-dashboard", version: __PI_PARTNER_VERSION__ });

let lang: Lang = getInitialLang();
let sessions: SessionSummary[] = [];
let models: ModelItem[] = [];
let selectedCid: string | undefined;
let activeRun: RunState | undefined;
let inspectData: InspectInfo | undefined;
let tab: "live" | "context" = "live";
let polling = false;
let initialLoaded = false;

let runningVersion = __PI_PARTNER_VERSION__;
let updateInfo: UpdateCheckResult | undefined;
let installResult: UpdateInstallResult | undefined;
let checkingUpdate = false;
let installingUpdate = false;
let updateNoticeVisible = false;
let installError: string | undefined;

let draftModel = "";
let draftThinking = "medium";
let modelDirty = false;
let steerDraft = "";
let deliveryDraft: "steer" | "followUp" = "steer";
const openToolIds = new Set<string>();
let confirmReset = false;
let busyAction: BusyAction = null;
let toast: { kind: "ok" | "err"; text: string } | null = null;
let toastTimer: number | undefined;
let copiedKey: string | null = null;
let copiedTimer: number | undefined;

const esc = (s: unknown) =>
	String(s ?? "")
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;");

function applyHostTheme(ctx?: ReturnType<App["getHostContext"]>) {
	if (!ctx) return;
	if (ctx.theme) applyDocumentTheme(ctx.theme);
	if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
}

function showToast(kind: "ok" | "err", text: string) {
	toast = { kind, text };
	if (toastTimer !== undefined) window.clearTimeout(toastTimer);
	toastTimer = window.setTimeout(() => {
		toast = null;
		render();
	}, 3400);
	render();
}

function extractToolError(res: { isError?: boolean; content?: Array<{ type: string; text?: string }> }): string | null {
	if (!res.isError) return null;
	const text = res.content?.find((c) => c.type === "text" && c.text)?.text;
	return text || "Tool error";
}

async function copyText(value: string, key: string) {
	try {
		if (navigator.clipboard?.writeText) {
			await navigator.clipboard.writeText(value);
		} else {
			const ta = document.createElement("textarea");
			ta.value = value;
			ta.style.position = "fixed";
			ta.style.opacity = "0";
			document.body.appendChild(ta);
			ta.select();
			document.execCommand("copy");
			document.body.removeChild(ta);
		}
		copiedKey = key;
		if (copiedTimer !== undefined) window.clearTimeout(copiedTimer);
		copiedTimer = window.setTimeout(() => {
			copiedKey = null;
			render();
		}, 1600);
		render();
	} catch {
		// Clipboard blocked by host permissions; ignore silently.
	}
}

function getEffectiveModelAndThinking() {
	const currentSession = sessions.find((s) => s.conversationId === selectedCid);
	const fallbackModel = models[0] ? `${models[0].provider}/${models[0].id}` : "";
	const effectiveModel = activeRun?.model ?? currentSession?.model ?? fallbackModel;
	const effectiveThinking = activeRun?.thinkingLevel ?? currentSession?.thinkingLevel ?? "medium";
	return { currentSession, effectiveModel, effectiveThinking };
}

function syncDraftsFromEffective() {
	if (modelDirty) return;
	const { effectiveModel, effectiveThinking } = getEffectiveModelAndThinking();
	draftModel = effectiveModel;
	draftThinking = effectiveThinking;
}

function splitModelLabel(modelKey: string): { provider?: string; name: string } {
	if (!modelKey) return { name: "—" };
	const idx = modelKey.indexOf("/");
	if (idx === -1) return { name: modelKey };
	return { provider: modelKey.slice(0, idx), name: modelKey.slice(idx + 1) };
}

function workspaceName(cwd?: string): string {
	if (!cwd) return t(lang, "overview.noWorkspace");
	const parts = cwd.split("/").filter(Boolean);
	return parts.at(-1) || cwd;
}

function parseModifiedFile(raw: string): { badge?: string; badgeClass?: string; file: string } {
	const m = /^(M|A|D|R|C|U|\?\?|[MADRCU]{2})\s+(.+)$/.exec(raw.trim());
	if (!m) return { file: raw };
	const code = m[1];
	const badgeClass = code.includes("A") || code === "??" ? "add" : code.includes("D") ? "del" : "";
	return { badge: code, badgeClass, file: m[2] };
}

function renderLangSwitch(): string {
	return `
		<div class="lang-switch" role="group" aria-label="${esc(t(lang, "lang.ariaLabel"))}">
			<button type="button" id="lang-en-btn" class="lang-btn ${lang === "en" ? "active" : ""}">${esc(t(lang, "lang.en"))}</button>
			<button type="button" id="lang-zh-btn" class="lang-btn ${lang === "zh" ? "active" : ""}">${esc(t(lang, "lang.zh"))}</button>
		</div>
	`;
}

function renderStatusPill(status: string | undefined): string {
	const cls = status ?? "ready";
	return `<span class="status-pill ${esc(cls)}"><span class="status-dot"></span><span>${esc(formatStatus(status, lang))}</span></span>`;
}

function renderOverviewStrip(): string {
	const { currentSession, effectiveModel, effectiveThinking } = getEffectiveModelAndThinking();
	const status = activeRun?.status ?? currentSession?.lastRunStatus;
	const modelMeta = models.find((m) => `${m.provider}/${m.id}` === effectiveModel);
	const modelParts = splitModelLabel(effectiveModel);
	const cwd = currentSession?.cwd || inspectData?.bridge?.cwd;
	const cursorStep = inspectData?.cursor.lastSyncedStepIndex ?? currentSession?.lastSyncedStepIndex ?? -1;

	const statusSub = activeRun
		? `<span class="live-duration num">${esc(formatDuration(activeRun.startedAt, activeRun.endedAt, lang))}</span>`
		: currentSession
			? esc(formatRelativeTime(currentSession.updatedAt, lang))
			: "—";

	const modelSubParts: string[] = [];
	if (modelParts.provider) modelSubParts.push(modelParts.provider);
	modelSubParts.push(`${t(lang, "overview.reasoning")}: ${formatThinkingLevel(effectiveThinking, lang)}`);
	if (modelMeta?.contextWindow) modelSubParts.push(formatCompactNumber(modelMeta.contextWindow));

	const cursorTitle = cursorStep >= 0 ? t(lang, "overview.stepN", { n: cursorStep }) : t(lang, "overview.notSynced");
	const cursorSub = inspectData
		? t(lang, "overview.persistedCount", { count: inspectData.persistedMessageCount })
		: currentSession
			? esc(currentSession.conversationId.slice(0, 8))
			: "—";

	return `
		<section class="surface kpi-strip" aria-label="${esc(t(lang, "overview.ariaLabel"))}">
			<div class="kpi-cell">
				<div class="kpi-label">${icons.activity()}<span>${esc(t(lang, "overview.status"))}</span></div>
				<div class="kpi-value">${renderStatusPill(status)}</div>
				<div class="kpi-sub">${statusSub}</div>
			</div>
			<div class="kpi-cell">
				<div class="kpi-label">${icons.cpu()}<span>${esc(t(lang, "overview.activeModel"))}</span></div>
				<div class="kpi-value" title="${esc(effectiveModel)}"><span class="truncate mono">${esc(modelParts.name)}</span></div>
				<div class="kpi-sub truncate">${esc(modelSubParts.join(" · "))}</div>
			</div>
			<div class="kpi-cell">
				<div class="kpi-label">${icons.folder()}<span>${esc(t(lang, "overview.workspace"))}</span></div>
				<div class="kpi-value" title="${esc(cwd ?? "")}"><span class="truncate">${esc(workspaceName(cwd))}</span></div>
				<div class="kpi-sub truncate mono" title="${esc(cwd ?? "")}">${esc(cwd ?? "—")}</div>
			</div>
			<div class="kpi-cell">
				<div class="kpi-label">${icons.layers()}<span>${esc(t(lang, "overview.syncCursor"))}</span></div>
				<div class="kpi-value num">${esc(cursorTitle)}</div>
				<div class="kpi-sub">${esc(cursorSub)}</div>
			</div>
		</section>
	`;
}

function renderMappedSessions(): string {
	if (!sessions.length) return "";
	return `
		<section class="surface section-card">
			<div class="section-header">
				<div class="section-title">
					${icons.layers()}
					<span>${esc(t(lang, "sessions.title"))}</span>
				</div>
				<span class="meta-chip num">${esc(t(lang, "sessions.count", { count: sessions.length }))}</span>
			</div>
			<div class="session-list">
				${sessions
					.map((s) => {
						const isCurrent = s.conversationId === selectedCid;
						const modelShort = splitModelLabel(s.model ?? "").name;
						const syncText =
							s.lastSyncedStepIndex >= 0
								? t(lang, "overview.stepN", { n: s.lastSyncedStepIndex })
								: t(lang, "overview.notSynced");
						return `
							<button type="button" class="session-row ${isCurrent ? "is-active" : ""}" data-session-id="${esc(s.conversationId)}">
								<div class="session-main">
									<div class="session-name-row">
										<span class="session-ws truncate">${esc(workspaceName(s.cwd))}</span>
										${isCurrent ? `<span class="meta-chip">${esc(t(lang, "sessions.currentBadge"))}</span>` : ""}
									</div>
									<span class="session-cid mono truncate" title="${esc(s.conversationId)}">${esc(s.conversationId.slice(0, 12))} · ${esc(s.cwd)}</span>
								</div>
								<span class="session-col-model mono muted truncate" title="${esc(s.model ?? "")}">${esc(modelShort)}</span>
								<span class="meta-chip num">${esc(syncText)}</span>
								${renderStatusPill(s.lastRunStatus)}
								<span class="session-col-updated muted num" style="font-size:11.5px">${esc(formatRelativeTime(s.updatedAt, lang))}</span>
							</button>
						`;
					})
					.join("")}
			</div>
		</section>
	`;
}

function renderToolItem(item: ToolTraceItem): string {
	const badgeStatus = item.status === "error" ? "failed" : item.status === "done" ? "completed" : "running";
	const duration = item.endedAt
		? formatSpanMs(Math.max(0, Date.parse(item.endedAt) - Date.parse(item.startedAt)))
		: "…";
	const isOpen = openToolIds.has(item.id);

	return `
		<details class="trace-item" data-tool-id="${esc(item.id)}" ${isOpen ? "open" : ""}>
			<summary class="trace-summary">
				<span class="trace-summary-left">
					<span class="trace-tool-icon">${toolIcon(item.name)}</span>
					<span class="trace-tool-name">${esc(item.name)}</span>
					<span class="trace-args-preview">${esc(item.argsPreview)}</span>
				</span>
				<span class="trace-summary-right">
					<span class="muted num" style="font-size:11px">${esc(duration)}</span>
					<span class="status-pill ${badgeStatus}"><span class="status-dot"></span><span>${esc(formatStatus(item.status, lang))}</span></span>
				</span>
			</summary>
			<div class="trace-body">
				<div>
					<div class="trace-detail-label">${esc(t(lang, "run.args"))}</div>
					<pre class="trace-pre">${esc(item.argsPreview || "{}")}</pre>
				</div>
				${
					item.resultPreview
						? `<div>
							<div class="trace-detail-label">${esc(t(lang, "run.result"))}</div>
							<pre class="trace-pre">${esc(item.resultPreview)}</pre>
						</div>`
						: ""
				}
			</div>
		</details>
	`;
}

function renderLiveTab(): string {
	if (!activeRun) {
		if (!initialLoaded) {
			return `
				<section class="surface empty-state">
					<div class="empty-emblem">${icons.refresh(true)}</div>
					<h2 class="empty-title">${esc(t(lang, "empty.loadingTitle"))}</h2>
					<p class="empty-desc">${esc(t(lang, "empty.loadingDesc"))}</p>
				</section>
			`;
		}
		return `
			<section class="surface empty-state">
				<div class="empty-emblem">${icons.playEmblem()}</div>
				<h2 class="empty-title">${esc(t(lang, "empty.title"))}</h2>
				<p class="empty-desc">${esc(t(lang, "empty.desc"))}</p>
				<div class="empty-hint">
					<span>${esc(t(lang, "empty.hintPrefix"))}</span>
					<code class="kbd-code">/pi-delegate</code>
					<span>${esc(t(lang, "empty.hintSuffix"))}</span>
				</div>
				<div class="empty-actions">
					<button type="button" id="empty-inspect-btn" class="btn btn-sm">${icons.layers()}<span>${esc(t(lang, "empty.inspectSync"))}</span></button>
					<button type="button" id="empty-refresh-btn" class="btn btn-sm">${icons.refresh(busyAction === "refresh")}<span>${esc(t(lang, "empty.refreshStatus"))}</span></button>
				</div>
			</section>
			${renderMappedSessions()}
		`;
	}

	const r = activeRun;
	const thinkingText = formatThinkingLevel(r.thinkingLevel ?? "off", lang);

	return `
		<section class="surface run-card">
			<div class="run-header">
				<div class="run-header-left">
					${renderStatusPill(r.status)}
					<span class="meta-chip mono">#${esc(r.runId)}</span>
					<span class="meta-chip mono">${esc(r.model ?? "default")}</span>
					<span class="meta-chip">${icons.sparkles()}<span>${esc(thinkingText)}</span></span>
				</div>
				<div class="run-header-right">
					<span class="meta-chip num">${icons.clock()}<span class="live-duration">${esc(formatDuration(r.startedAt, r.endedAt, lang))}</span></span>
					<span class="muted num" style="font-size:12px">${esc(t(lang, "run.syncedSteps", { count: r.syncedSteps }))} · ${esc(t(lang, "run.translatedMessages", { count: r.translatedMessages }))}</span>
				</div>
			</div>

			<div class="task-callout">
				<div class="task-label">${esc(t(lang, "run.task"))}</div>
				<div class="task-text">${esc(r.task)}</div>
			</div>

			${
				r.usage
					? `<div class="usage-strip" aria-label="${esc(t(lang, "run.tokenUsage"))}">
						<div class="usage-cell">
							<span class="usage-label">${esc(t(lang, "run.tokensIn"))}</span>
							<span class="usage-val num">${esc(formatCompactNumber(r.usage.input))}</span>
						</div>
						<div class="usage-cell">
							<span class="usage-label">${esc(t(lang, "run.tokensOut"))}</span>
							<span class="usage-val num">${esc(formatCompactNumber(r.usage.output))}</span>
						</div>
						<div class="usage-cell">
							<span class="usage-label">${esc(t(lang, "run.tokensCache"))}</span>
							<span class="usage-val num">${esc(formatCompactNumber(r.usage.cacheRead))}</span>
						</div>
						<div class="usage-cell">
							<span class="usage-label">${esc(t(lang, "run.tokensTotal"))}</span>
							<span class="usage-val num">${esc(formatCompactNumber(r.usage.totalTokens))}</span>
						</div>
					</div>`
					: ""
			}

			${
				r.modifiedFiles.length
					? `<div class="files-block">
						<div class="block-heading">
							<span class="block-heading-left">${icons.fileDiff()}<span>${esc(t(lang, "run.modifiedFiles"))}</span></span>
							<span class="num">${esc(t(lang, "run.modifiedCount", { count: r.modifiedFiles.length }))}</span>
						</div>
						<div class="file-chips">
							${r.modifiedFiles
								.map((raw) => {
									const parsed = parseModifiedFile(raw);
									return `<span class="file-chip">${parsed.badge ? `<span class="git-badge ${parsed.badgeClass}">${esc(parsed.badge)}</span>` : ""}<span>${esc(parsed.file)}</span></span>`;
								})
								.join("")}
						</div>
					</div>`
					: ""
			}

			${
				r.error
					? `<div class="code-panel is-error">
						<div class="code-panel-head">
							<span class="block-heading-left">${icons.alertCircle()}<span>${esc(t(lang, "run.error"))}</span></span>
						</div>
						<pre class="code-pre">${esc(r.error)}</pre>
					</div>`
					: ""
			}

			${
				r.outputText
					? `<div class="code-panel">
						<div class="code-panel-head">
							<span class="block-heading-left">${icons.terminal()}<span>${esc(t(lang, "run.output"))}</span></span>
							<button type="button" id="copy-output-btn" class="btn btn-xs">${copiedKey === "output" ? icons.check() : icons.copy()}<span>${esc(t(lang, copiedKey === "output" ? "run.copied" : "run.copy"))}</span></button>
						</div>
						<pre id="run-output-pre" class="code-pre">${esc(r.outputText)}</pre>
					</div>`
					: ""
			}

			<form id="dash-steer-form" class="steer-form">
				<div class="select-wrap">
					<select id="dash-delivery" aria-label="${esc(t(lang, "steer.deliveryAriaLabel"))}">
						<option value="steer" ${deliveryDraft === "steer" ? "selected" : ""}>${esc(t(lang, "steer.steer"))}</option>
						<option value="followUp" ${deliveryDraft === "followUp" ? "selected" : ""}>${esc(t(lang, "steer.followUp"))}</option>
					</select>
					${icons.chevronDown()}
				</div>
				<input id="dash-steer-input" class="steer-input" type="text" value="${esc(steerDraft)}" placeholder="${esc(t(lang, "steer.placeholder"))}" ${busyAction === "steer" ? "disabled" : ""} />
				<button type="submit" class="btn btn-primary" ${busyAction === "steer" ? "disabled" : ""}>
					${icons.send()}
					<span>${esc(t(lang, busyAction === "steer" ? "steer.sending" : "steer.send"))}</span>
				</button>
				${
					r.status === "running"
						? `<button type="button" id="dash-abort-btn" class="btn btn-danger" ${busyAction === "abort" ? "disabled" : ""}>${icons.stop()}<span>${esc(t(lang, busyAction === "abort" ? "steer.aborting" : "steer.abort"))}</span></button>`
						: ""
				}
			</form>

			${
				r.logPath
					? `<div class="log-row">
						<span class="mono truncate" title="${esc(r.logPath)}">${esc(t(lang, "run.log"))}: ${esc(r.logPath)}</span>
						<button type="button" id="copy-log-btn" class="btn btn-xs">${copiedKey === "log" ? icons.check() : icons.copy()}<span>${esc(t(lang, copiedKey === "log" ? "run.copied" : "run.copy"))}</span></button>
					</div>`
					: ""
			}
		</section>

		${
			r.toolTrace.length
				? `<section class="surface section-card">
					<div class="section-header">
						<div class="section-title">${icons.terminal()}<span>${esc(t(lang, "run.toolTrace"))}</span></div>
						<span class="meta-chip num">${esc(t(lang, "run.toolCalls", { count: r.toolTrace.length }))}</span>
					</div>
					<div class="trace-list">
						${r.toolTrace.map(renderToolItem).join("")}
					</div>
				</section>`
				: ""
		}
	`;
}

function renderContextTab(): string {
	if (!inspectData) {
		return `
			<section class="surface empty-state">
				<div class="empty-emblem">${icons.refresh(true)}</div>
				<p class="empty-desc">${esc(t(lang, "context.loading"))}</p>
			</section>
		`;
	}

	const d = inspectData;
	const s = d.pendingDeltaStats;

	return `
		<section class="surface section-card">
			<div class="section-header">
				<div class="section-title">${icons.layers()}<span>${esc(t(lang, "context.syncOverview"))}</span></div>
				<span class="meta-chip num">${esc(t(lang, "context.cursorStep", { n: d.cursor.lastSyncedStepIndex }))}</span>
			</div>
			<div class="sync-stats-grid">
				<div class="sync-stat">
					<span class="sync-stat-label">${esc(t(lang, "context.persisted"))}</span>
					<span class="sync-stat-val num">${d.persistedMessageCount}</span>
				</div>
				<div class="sync-stat">
					<span class="sync-stat-label">${esc(t(lang, "context.pendingSteps"))}</span>
					<span class="sync-stat-val num">${s.syncedSteps}</span>
				</div>
				<div class="sync-stat">
					<span class="sync-stat-label">${esc(t(lang, "context.mappedTools"))}</span>
					<span class="sync-stat-val num">${s.mappedToolCalls}</span>
				</div>
				<div class="sync-stat">
					<span class="sync-stat-label">${esc(t(lang, "context.artifacts"))}</span>
					<span class="sync-stat-val num">${s.syncedArtifacts}</span>
				</div>
				<div class="sync-stat">
					<span class="sync-stat-label">${esc(t(lang, "context.skippedEcho"))}</span>
					<span class="sync-stat-val num">${s.skippedEchoCalls}</span>
				</div>
			</div>
			${
				d.bridge
					? `<div class="bridge-bar" style="border-top:1px solid var(--border)">
						<span class="muted"><strong>${esc(t(lang, "context.hostBridge"))}:</strong> <span class="mono">${esc(d.bridge.cwd)}</span></span>
						<span class="btn-group">
							${d.bridge.modelName ? `<span class="meta-chip">${esc(t(lang, "context.hostModel"))}: ${esc(d.bridge.modelName)}</span>` : ""}
							<span class="status-pill ${d.bridge.transcriptPath ? "completed" : "ready"}"><span class="status-dot"></span><span>${esc(t(lang, d.bridge.transcriptPath ? "context.transcriptLinked" : "context.transcriptMissing"))}</span></span>
						</span>
					</div>`
					: ""
			}
		</section>

		<section class="surface section-card">
			<div class="section-header">
				<div class="section-title">${icons.activity()}<span>${esc(t(lang, "context.pendingDelta"))}</span></div>
				<span class="meta-chip num">${d.pendingPreview.length}</span>
			</div>
			${
				d.pendingPreview.length
					? `<div class="msg-list">
						${d.pendingPreview
							.map(
								(m) => `<div class="msg-row">
									<span class="role-pill ${esc(m.role)}">${esc(formatRole(m.role, lang))}</span>
									<span class="msg-summary">${esc(m.summary)}</span>
								</div>`,
							)
							.join("")}
					</div>`
					: `<div class="panel-empty-line is-ok">${icons.check()}<span>${esc(t(lang, "context.allCaughtUp"))}</span></div>`
			}
		</section>

		<section class="surface section-card">
			<div class="section-header">
				<div class="section-title">${icons.fileText()}<span>${esc(t(lang, "context.persistedMessages"))}</span></div>
				<span class="meta-chip num">${esc(t(lang, "context.recentTail", { shown: d.persistedPreview.length, total: d.persistedMessageCount }))}</span>
			</div>
			${
				d.persistedPreview.length
					? `<div class="msg-list">
						${d.persistedPreview
							.map(
								(m) => `<div class="msg-row">
									<span class="role-pill ${esc(m.role)}">${esc(formatRole(m.role, lang))}</span>
									<span class="msg-summary">${esc(m.summary)}</span>
								</div>`,
							)
							.join("")}
					</div>`
					: `<div class="panel-empty-line">${esc(t(lang, "context.noPersisted"))}</div>`
			}
		</section>
	`;
}

function renderUpdateBanner(): string {
	if (installResult?.upgraded || updateInfo?.pendingRestartVersion) {
		const targetVer = installResult?.installedVersion ?? updateInfo?.pendingRestartVersion ?? "";
		const methodBadge = installResult ? `<span class="meta-chip mono">${esc(installResult.method)}</span>` : "";
		return `
			<section class="surface update-banner is-ok" role="status">
				<div class="update-banner-head">
					<div class="update-banner-title">
						${icons.check()}
						<span>${esc(t(lang, "update.upgradedTitle", { version: targetVer }))}</span>
						${methodBadge}
					</div>
					<span class="status-pill completed"><span class="status-dot"></span><span>${esc(t(lang, "update.restartBadge"))}</span></span>
				</div>
				<div class="update-banner-desc">${esc(t(lang, "update.restartHint"))}</div>
			</section>
		`;
	}

	if (installingUpdate) {
		const targetVer = updateInfo?.latestVersion ?? "";
		return `
			<section class="surface update-banner is-info" role="status">
				<div class="update-banner-head">
					<div class="update-banner-title">
						${icons.refresh(true)}
						<span>${esc(t(lang, "update.upgradingTitle", { version: targetVer }))}</span>
					</div>
					<span class="status-pill running"><span class="status-dot"></span><span>${esc(t(lang, "update.upgradingBadge"))}</span></span>
				</div>
				<div class="update-banner-desc">${esc(t(lang, "update.upgradingDesc"))}</div>
			</section>
		`;
	}

	if (installError) {
		return `
			<section class="surface update-banner is-error" role="alert">
				<div class="update-banner-head">
					<div class="update-banner-title">
						${icons.alertCircle()}
						<span>${esc(t(lang, "update.failedTitle"))}</span>
					</div>
					<button type="button" id="dismiss-update-btn" class="btn btn-xs" title="${esc(t(lang, "update.dismiss"))}" aria-label="${esc(t(lang, "update.dismiss"))}">${icons.x()}</button>
				</div>
				<div class="update-banner-desc">${esc(installError)}</div>
				<div class="update-banner-actions">
					<button type="button" id="retry-upgrade-btn" class="btn btn-sm btn-primary">${icons.download()}<span>${esc(t(lang, "update.retry"))}</span></button>
					<button type="button" id="dismiss-update-btn-2" class="btn btn-sm">${esc(t(lang, "update.dismiss"))}</button>
				</div>
			</section>
		`;
	}

	if (updateInfo?.hasUpdate) {
		const busy = activeRun?.status === "running";
		const latest = updateInfo.latestVersion ?? "";
		return `
			<section class="surface update-banner is-info" role="status">
				<div class="update-banner-head">
					<div class="update-banner-title">
						${icons.sparkles()}
						<span>${esc(t(lang, "update.availableTitle", { current: updateInfo.currentVersion, latest }))}</span>
						${updateInfo.releaseTag ? `<span class="meta-chip mono">${esc(updateInfo.releaseTag)}</span>` : ""}
					</div>
					${
						updateInfo.releaseUrl
							? `<button type="button" id="release-link-btn" class="btn btn-xs">${icons.externalLink()}<span>${esc(t(lang, "update.releaseLink"))}</span></button>`
							: ""
					}
				</div>
				${
					updateInfo.releaseNotes
						? `<details class="update-notes"><summary>${esc(t(lang, "update.releaseNotes"))}</summary><pre class="code-pre">${esc(updateInfo.releaseNotes)}</pre></details>`
						: ""
				}
				${
					updateInfo.canAutoInstall
						? `<div class="update-banner-actions">
							<button type="button" id="upgrade-now-btn" class="btn btn-sm btn-primary" ${busy ? "disabled" : ""}>
								${icons.download()}
								<span>${esc(t(lang, "update.upgradeBtn", { version: latest }))}</span>
							</button>
							${busy ? `<span class="update-banner-desc">${esc(t(lang, "update.busyHint"))}</span>` : ""}
						</div>`
						: `<div class="update-banner-desc">${esc(updateInfo.cannotInstallReason ?? t(lang, "update.unavailable"))}</div>`
				}
			</section>
		`;
	}

	if (updateNoticeVisible) {
		if (updateInfo?.error) {
			return `
				<section class="surface update-banner is-error" role="alert">
					<div class="update-banner-head">
						<div class="update-banner-title">
							${icons.alertCircle()}
							<span>${esc(updateInfo.error)}</span>
						</div>
						<button type="button" id="dismiss-update-btn" class="btn btn-xs" title="${esc(t(lang, "update.dismiss"))}" aria-label="${esc(t(lang, "update.dismiss"))}">${icons.x()}</button>
					</div>
				</section>
			`;
		}
		const msg = updateInfo?.latestVersion
			? t(lang, "update.upToDate", { current: runningVersion, latest: updateInfo.latestVersion })
			: t(lang, "update.noReleases", { current: runningVersion });
		return `
			<section class="surface update-banner" role="status">
				<div class="update-banner-head">
					<div class="update-banner-desc">${esc(msg)}</div>
					<button type="button" id="dismiss-update-btn" class="btn btn-xs" title="${esc(t(lang, "update.dismiss"))}" aria-label="${esc(t(lang, "update.dismiss"))}">${icons.x()}</button>
				</div>
			</section>
		`;
	}

	return "";
}

function render() {
	applyDocumentLang(lang, "page.dashboardTitle");
	syncDraftsFromEffective();

	// Preserve focus/caret and output scroll across re-renders during live polling.
	const prevActiveId = document.activeElement?.id ?? "";
	const prevInput = document.getElementById("dash-steer-input") as HTMLInputElement | null;
	const selStart = prevActiveId === "dash-steer-input" ? prevInput?.selectionStart ?? null : null;
	const selEnd = prevActiveId === "dash-steer-input" ? prevInput?.selectionEnd ?? null : null;
	const prevOutputScroll = document.getElementById("run-output-pre")?.scrollTop ?? null;

	const { currentSession, effectiveModel, effectiveThinking } = getEffectiveModelAndThinking();
	const isDirty = Boolean(models.length) && (draftModel !== effectiveModel || draftThinking !== effectiveThinking);
	const modelOptions = [...models];
	if (draftModel && !modelOptions.some((m) => `${m.provider}/${m.id}` === draftModel)) {
		const parts = splitModelLabel(draftModel);
		modelOptions.unshift({
			provider: parts.provider ?? "custom",
			id: parts.name,
			name: parts.name,
			reasoning: true,
		});
	}

	const selectedLabel = currentSession
		? `${currentSession.conversationId.slice(0, 8)} · ${workspaceName(currentSession.cwd)}`
		: selectedCid?.slice(0, 8) || "—";

	const pendingCount = inspectData?.pendingPreview.length ?? 0;

	root.innerHTML = `
		<div class="shell">
			<header class="topbar">
				<div class="brand-lockup">
					${icons.brandMark(28)}
					<div class="brand-text">
						<div class="brand-title-row">
							<h1 class="brand-title">${esc(t(lang, "brand.name"))}</h1>
							<span class="meta-chip mono">v${esc(runningVersion)}</span>
						</div>
						<span class="brand-subtitle">${esc(t(lang, "brand.subtitle"))}</span>
					</div>
				</div>
				<div class="topbar-actions">
					${renderLangSwitch()}
					<div class="btn-group">
						<button type="button" id="check-update-btn" class="btn btn-sm" ${checkingUpdate || installingUpdate ? "disabled" : ""} title="${esc(t(lang, "update.check"))}">
							${checkingUpdate ? icons.refresh(true) : icons.download()}
							<span class="btn-label-hide-xs">${esc(t(lang, checkingUpdate ? "update.checking" : "update.check"))}</span>
						</button>
						<button type="button" id="refresh-btn" class="btn btn-sm" ${busyAction === "refresh" ? "disabled" : ""} title="${esc(t(lang, "controls.refresh"))}">
							${icons.refresh(busyAction === "refresh")}
							<span class="btn-label-hide-xs">${esc(t(lang, busyAction === "refresh" ? "controls.refreshing" : "controls.refresh"))}</span>
						</button>
						<button type="button" id="compact-btn" class="btn btn-sm" ${!selectedCid || busyAction === "compact" ? "disabled" : ""} title="${esc(t(lang, "controls.compact"))}">
							${icons.compact()}
							<span class="btn-label-hide-xs">${esc(t(lang, busyAction === "compact" ? "controls.compacting" : "controls.compact"))}</span>
						</button>
						<button type="button" id="reset-btn" class="btn btn-sm btn-danger-ghost" ${!selectedCid || busyAction === "reset" ? "disabled" : ""} title="${esc(t(lang, "controls.reset"))}">
							${icons.reset()}
							<span class="btn-label-hide-xs">${esc(t(lang, busyAction === "reset" ? "controls.resetting" : "controls.reset"))}</span>
						</button>
					</div>
				</div>
			</header>

			${renderUpdateBanner()}

			<section class="surface control-panel">
				<div class="control-grid">
					<div class="field">
						<label class="field-label" for="session-select">${esc(t(lang, "controls.session"))}</label>
						<div class="select-wrap">
							<select id="session-select" ${!sessions.length ? "disabled" : ""}>
								${
									sessions.length
										? sessions
												.map(
													(s) =>
														`<option value="${esc(s.conversationId)}" ${s.conversationId === selectedCid ? "selected" : ""}>${esc(s.conversationId.slice(0, 8))} · ${esc(workspaceName(s.cwd))}</option>`,
												)
												.join("")
										: `<option value="">${esc(t(lang, "controls.noSessions"))}</option>`
								}
							</select>
							${icons.chevronDown()}
						</div>
					</div>

					<div class="field">
						<label class="field-label" for="model-select">${esc(t(lang, "controls.model"))}</label>
						<div class="select-wrap">
							<select id="model-select" ${!modelOptions.length ? "disabled" : ""}>
								${
									modelOptions.length
										? modelOptions
												.map((m) => {
													const k = `${m.provider}/${m.id}`;
													const ctxLabel = m.contextWindow ? ` (${formatCompactNumber(m.contextWindow)})` : "";
													return `<option value="${esc(k)}" ${k === draftModel ? "selected" : ""}>${esc(k)}${esc(ctxLabel)}</option>`;
												})
												.join("")
										: `<option value="">${esc(t(lang, "controls.noModels"))}</option>`
								}
							</select>
							${icons.chevronDown()}
						</div>
					</div>

					<div class="field">
						<label class="field-label" for="thinking-select">${esc(t(lang, "controls.thinking"))}</label>
						<div class="select-wrap">
							<select id="thinking-select" ${!modelOptions.length ? "disabled" : ""}>
								${THINKING_LEVELS.map(
									(lvl) => `<option value="${lvl}" ${lvl === draftThinking ? "selected" : ""}>${esc(formatThinkingLevel(lvl, lang))}</option>`,
								).join("")}
							</select>
							${icons.chevronDown()}
						</div>
					</div>

					<div class="control-apply">
						<button type="button" id="apply-model-btn" class="btn btn-primary ${isDirty ? "is-dirty" : ""}" ${!modelOptions.length || busyAction === "applyModel" ? "disabled" : ""}>
							${isDirty ? `<span class="dirty-dot"></span>` : icons.check()}
							<span>${esc(t(lang, busyAction === "applyModel" ? "controls.applying" : isDirty ? "controls.applyDirty" : "controls.apply"))}</span>
						</button>
					</div>
				</div>

				${
					confirmReset
						? `<div class="confirm-bar" role="alert">
							<div class="confirm-copy">
								${icons.alertCircle()}
								<div>
									<div class="confirm-title">${esc(t(lang, "controls.resetConfirmTitle", { session: selectedLabel }))}</div>
									<div class="confirm-desc">${esc(t(lang, "controls.resetConfirmDesc"))}</div>
								</div>
							</div>
							<div class="btn-group">
								<button type="button" id="cancel-reset-btn" class="btn btn-sm">${esc(t(lang, "controls.cancel"))}</button>
								<button type="button" id="confirm-reset-btn" class="btn btn-sm btn-danger" ${busyAction === "reset" ? "disabled" : ""}>${esc(t(lang, busyAction === "reset" ? "controls.resetting" : "controls.confirmReset"))}</button>
							</div>
						</div>`
						: ""
				}
			</section>

			${renderOverviewStrip()}

			<nav class="tabs-bar" role="tablist">
				<button type="button" role="tab" aria-selected="${tab === "live"}" id="tab-live" class="tab-btn ${tab === "live" ? "active" : ""}">
					${icons.activity()}
					<span>${esc(t(lang, "tabs.live"))}</span>
					${activeRun?.status === "running" ? `<span class="tab-dot"></span>` : ""}
				</button>
				<button type="button" role="tab" aria-selected="${tab === "context"}" id="tab-context" class="tab-btn ${tab === "context" ? "active" : ""}">
					${icons.layers()}
					<span>${esc(t(lang, "tabs.context"))}</span>
					${pendingCount > 0 ? `<span class="tab-count num">${pendingCount}</span>` : ""}
				</button>
			</nav>

			${tab === "live" ? renderLiveTab() : renderContextTab()}
		</div>

		${
			toast
				? `<div class="toast ${toast.kind}" role="status" aria-live="polite">
					${toast.kind === "err" ? icons.alertCircle() : icons.check()}
					<span>${esc(toast.text)}</span>
				</div>`
				: ""
		}
	`;

	bindEvents();

	if (prevActiveId === "dash-steer-input") {
		const nextInput = document.getElementById("dash-steer-input") as HTMLInputElement | null;
		if (nextInput) {
			nextInput.focus();
			if (selStart !== null && selEnd !== null) {
				try {
					nextInput.setSelectionRange(selStart, selEnd);
				} catch {
					// Ignore if browser rejects selection range.
				}
			}
		}
	}
	if (prevOutputScroll !== null) {
		const nextPre = document.getElementById("run-output-pre");
		if (nextPre) nextPre.scrollTop = prevOutputScroll;
	}
}

function setLanguage(next: Lang) {
	if (lang === next) return;
	lang = next;
	saveLang(lang);
	render();
}

function bindEvents() {
	document.getElementById("lang-en-btn")!.onclick = () => setLanguage("en");
	document.getElementById("lang-zh-btn")!.onclick = () => setLanguage("zh");

	document.getElementById("check-update-btn")!.onclick = () => void checkUpdate(true, false);

	const upgradeNowBtn = document.getElementById("upgrade-now-btn");
	if (upgradeNowBtn) upgradeNowBtn.onclick = () => void runUpgrade();
	const retryUpgradeBtn = document.getElementById("retry-upgrade-btn");
	if (retryUpgradeBtn) retryUpgradeBtn.onclick = () => void runUpgrade();

	const dismissUpdate = () => {
		updateNoticeVisible = false;
		installError = undefined;
		render();
	};
	const dismissBtn = document.getElementById("dismiss-update-btn");
	if (dismissBtn) dismissBtn.onclick = dismissUpdate;
	const dismissBtn2 = document.getElementById("dismiss-update-btn-2");
	if (dismissBtn2) dismissBtn2.onclick = dismissUpdate;

	const releaseLinkBtn = document.getElementById("release-link-btn");
	if (releaseLinkBtn) {
		releaseLinkBtn.onclick = () => {
			if (updateInfo?.releaseUrl) void app.openLink({ url: updateInfo.releaseUrl }).catch(() => undefined);
		};
	}

	document.getElementById("session-select")!.onchange = async (e) => {
		selectedCid = (e.target as HTMLSelectElement).value || undefined;
		modelDirty = false;
		confirmReset = false;
		inspectData = undefined;
		await refreshCurrent();
	};

	document.getElementById("model-select")!.onchange = (e) => {
		draftModel = (e.target as HTMLSelectElement).value;
		const { effectiveModel, effectiveThinking } = getEffectiveModelAndThinking();
		modelDirty = draftModel !== effectiveModel || draftThinking !== effectiveThinking;
		render();
	};

	document.getElementById("thinking-select")!.onchange = (e) => {
		draftThinking = (e.target as HTMLSelectElement).value;
		const { effectiveModel, effectiveThinking } = getEffectiveModelAndThinking();
		modelDirty = draftModel !== effectiveModel || draftThinking !== effectiveThinking;
		render();
	};

	document.getElementById("refresh-btn")!.onclick = async () => {
		busyAction = "refresh";
		render();
		try {
			await refreshAll();
			showToast("ok", t(lang, "toast.refreshed"));
		} catch (err) {
			showToast("err", t(lang, "toast.error", { message: err instanceof Error ? err.message : String(err) }));
		} finally {
			busyAction = null;
			render();
		}
	};

	document.getElementById("tab-live")!.onclick = () => {
		tab = "live";
		render();
	};

	document.getElementById("tab-context")!.onclick = async () => {
		tab = "context";
		render();
		try {
			await loadInspect();
		} catch (err) {
			showToast("err", t(lang, "toast.error", { message: err instanceof Error ? err.message : String(err) }));
		}
		render();
	};

	document.getElementById("apply-model-btn")!.onclick = async () => {
		const modelVal = (document.getElementById("model-select") as HTMLSelectElement).value;
		const thinking = (document.getElementById("thinking-select") as HTMLSelectElement).value;
		const idx = modelVal.indexOf("/");
		if (idx <= 0) return;
		const provider = modelVal.slice(0, idx);
		const model = modelVal.slice(idx + 1);
		busyAction = "applyModel";
		render();
		try {
			const res = await app.callServerTool({
				name: "models",
				arguments: { action: "set", conversationId: selectedCid, provider, model, thinkingLevel: thinking },
			});
			const errMsg = extractToolError(res);
			if (errMsg) throw new Error(errMsg);
			modelDirty = false;
			await refreshAll();
			showToast("ok", t(lang, "toast.modelApplied", { model: modelVal }));
		} catch (err) {
			showToast("err", t(lang, "toast.error", { message: err instanceof Error ? err.message : String(err) }));
		} finally {
			busyAction = null;
			render();
		}
	};

	document.getElementById("compact-btn")!.onclick = async () => {
		if (!selectedCid) return;
		busyAction = "compact";
		render();
		try {
			const res = await app.callServerTool({ name: "sessions", arguments: { action: "compact", conversationId: selectedCid } });
			const errMsg = extractToolError(res);
			if (errMsg) throw new Error(errMsg);
			const tokens = (res.structuredContent as { tokensBefore?: number } | undefined)?.tokensBefore ?? 0;
			await refreshAll();
			showToast("ok", t(lang, "toast.compacted", { tokens: formatCompactNumber(tokens) }));
		} catch (err) {
			showToast("err", t(lang, "toast.error", { message: err instanceof Error ? err.message : String(err) }));
		} finally {
			busyAction = null;
			render();
		}
	};

	document.getElementById("reset-btn")!.onclick = () => {
		if (!selectedCid) return;
		confirmReset = !confirmReset;
		render();
	};

	const cancelResetBtn = document.getElementById("cancel-reset-btn");
	if (cancelResetBtn) {
		cancelResetBtn.onclick = () => {
			confirmReset = false;
			render();
		};
	}

	const confirmResetBtn = document.getElementById("confirm-reset-btn");
	if (confirmResetBtn) {
		confirmResetBtn.onclick = async () => {
			if (!selectedCid) return;
			busyAction = "reset";
			render();
			try {
				const res = await app.callServerTool({ name: "sessions", arguments: { action: "reset", conversationId: selectedCid } });
				const errMsg = extractToolError(res);
				if (errMsg) throw new Error(errMsg);
				activeRun = undefined;
				inspectData = undefined;
				confirmReset = false;
				modelDirty = false;
				await refreshAll();
				showToast("ok", t(lang, "toast.reset"));
			} catch (err) {
				showToast("err", t(lang, "toast.error", { message: err instanceof Error ? err.message : String(err) }));
			} finally {
				busyAction = null;
				render();
			}
		};
	}

	const emptyInspectBtn = document.getElementById("empty-inspect-btn");
	if (emptyInspectBtn) {
		emptyInspectBtn.onclick = async () => {
			tab = "context";
			render();
			await loadInspect().catch(() => {});
			render();
		};
	}

	const emptyRefreshBtn = document.getElementById("empty-refresh-btn");
	if (emptyRefreshBtn) {
		emptyRefreshBtn.onclick = () => document.getElementById("refresh-btn")?.click();
	}

	document.querySelectorAll<HTMLButtonElement>("[data-session-id]").forEach((btn) => {
		btn.onclick = async () => {
			const cid = btn.dataset.sessionId;
			if (!cid || cid === selectedCid) return;
			selectedCid = cid;
			modelDirty = false;
			confirmReset = false;
			inspectData = undefined;
			await refreshCurrent();
		};
	});

	const copyOutBtn = document.getElementById("copy-output-btn");
	if (copyOutBtn && activeRun?.outputText) {
		copyOutBtn.onclick = () => void copyText(activeRun!.outputText, "output");
	}
	const copyLogBtn = document.getElementById("copy-log-btn");
	if (copyLogBtn && activeRun?.logPath) {
		copyLogBtn.onclick = () => void copyText(activeRun!.logPath, "log");
	}

	const steerInput = document.getElementById("dash-steer-input") as HTMLInputElement | null;
	if (steerInput) {
		steerInput.oninput = () => {
			steerDraft = steerInput.value;
		};
	}
	const deliverySelect = document.getElementById("dash-delivery") as HTMLSelectElement | null;
	if (deliverySelect) {
		deliverySelect.onchange = () => {
			deliveryDraft = deliverySelect.value === "followUp" ? "followUp" : "steer";
		};
	}

	const steerForm = document.getElementById("dash-steer-form") as HTMLFormElement | null;
	if (steerForm) {
		steerForm.onsubmit = async (e) => {
			e.preventDefault();
			const msg = steerDraft.trim();
			if (!msg || !selectedCid) return;
			busyAction = "steer";
			render();
			try {
				const res = await app.callServerTool({
					name: "steer",
					arguments: { conversationId: selectedCid, message: msg, delivery: deliveryDraft },
				});
				const errMsg = extractToolError(res);
				if (errMsg) throw new Error(errMsg);
				steerDraft = "";
				await refreshCurrent();
				showToast("ok", t(lang, "toast.steered", { mode: t(lang, deliveryDraft === "followUp" ? "steer.followUp" : "steer.steer") }));
			} catch (err) {
				showToast("err", t(lang, "toast.error", { message: err instanceof Error ? err.message : String(err) }));
			} finally {
				busyAction = null;
				render();
			}
		};
	}

	const abortBtn = document.getElementById("dash-abort-btn");
	if (abortBtn) {
		abortBtn.onclick = async () => {
			if (!selectedCid) return;
			busyAction = "abort";
			render();
			try {
				const res = await app.callServerTool({ name: "abort", arguments: { conversationId: selectedCid } });
				const errMsg = extractToolError(res);
				if (errMsg) throw new Error(errMsg);
				const aborted = Boolean((res.structuredContent as { aborted?: boolean } | undefined)?.aborted);
				await refreshCurrent();
				showToast("ok", t(lang, aborted ? "toast.aborted" : "toast.noActiveRun"));
			} catch (err) {
				showToast("err", t(lang, "toast.error", { message: err instanceof Error ? err.message : String(err) }));
			} finally {
				busyAction = null;
				render();
			}
		};
	}

	document.querySelectorAll<HTMLDetailsElement>(".trace-item[data-tool-id]").forEach((el) => {
		el.ontoggle = () => {
			const id = el.dataset.toolId;
			if (!id) return;
			if (el.open) openToolIds.add(id);
			else openToolIds.delete(id);
		};
	});
}

async function checkUpdate(force: boolean, silent: boolean) {
	if (checkingUpdate || installingUpdate) return;
	checkingUpdate = true;
	if (!silent) {
		updateNoticeVisible = true;
		installError = undefined;
	}
	render();
	try {
		const res = await app.callServerTool({
			name: "update",
			arguments: { action: "check", force },
		});
		const errMsg = extractToolError(res);
		if (errMsg) {
			if (!silent) {
				updateInfo = {
					currentVersion: runningVersion,
					onDiskVersion: runningVersion,
					hasUpdate: false,
					repo: "hjd-hitsz/pi_partner",
					pluginRoot: "",
					installKind: "unknown",
					canAutoInstall: false,
					checkedAt: new Date().toISOString(),
					cached: false,
					error: errMsg,
				};
			}
			return;
		}
		if (res.structuredContent && "currentVersion" in res.structuredContent) {
			updateInfo = res.structuredContent as unknown as UpdateCheckResult;
			if (updateInfo.currentVersion) runningVersion = updateInfo.currentVersion;
			if (!silent) updateNoticeVisible = true;
		}
	} catch (err) {
		if (!silent) {
			updateInfo = {
				currentVersion: runningVersion,
				onDiskVersion: runningVersion,
				hasUpdate: false,
				repo: "hjd-hitsz/pi_partner",
				pluginRoot: "",
				installKind: "unknown",
				canAutoInstall: false,
				checkedAt: new Date().toISOString(),
				cached: false,
				error: err instanceof Error ? err.message : String(err),
			};
		}
	} finally {
		checkingUpdate = false;
		render();
	}
}

async function runUpgrade() {
	if (installingUpdate || checkingUpdate) return;
	installingUpdate = true;
	installError = undefined;
	render();
	try {
		const res = await app.callServerTool({
			name: "update",
			arguments: { action: "install" },
		});
		const errMsg = extractToolError(res);
		if (errMsg) {
			installError = errMsg;
		} else if (res.structuredContent && "upgraded" in res.structuredContent) {
			installResult = res.structuredContent as unknown as UpdateInstallResult;
			updateNoticeVisible = true;
			if (updateInfo) {
				updateInfo = {
					...updateInfo,
					onDiskVersion: installResult.installedVersion,
					pendingRestartVersion: installResult.installedVersion,
					hasUpdate: false,
				};
			}
		}
	} catch (err) {
		installError = err instanceof Error ? err.message : String(err);
	} finally {
		installingUpdate = false;
		render();
	}
}

async function loadInspect() {
	if (!selectedCid && !sessions.length) return;
	const res = await app.callServerTool({ name: "sessions", arguments: { action: "inspect", conversationId: selectedCid } });
	const errMsg = extractToolError(res);
	if (errMsg) throw new Error(errMsg);
	if (res.structuredContent) inspectData = res.structuredContent as unknown as InspectInfo;
}

async function refreshCurrent() {
	if (polling) return;
	polling = true;
	try {
		const [statusRes] = await Promise.all([
			app.callServerTool({ name: "status", arguments: { conversationId: selectedCid } }),
			loadInspect().catch(() => {}),
		]);
		activeRun =
			statusRes.structuredContent && "runId" in statusRes.structuredContent
				? (statusRes.structuredContent as unknown as RunState)
				: undefined;
		render();
	} finally {
		polling = false;
	}
}

async function refreshAll() {
	const [sessRes, modRes] = await Promise.all([
		app.callServerTool({ name: "sessions", arguments: { action: "list" } }),
		app.callServerTool({ name: "models", arguments: { action: "list" } }),
	]);
	if (sessRes.structuredContent && "sessions" in sessRes.structuredContent) {
		sessions = sessRes.structuredContent.sessions as SessionSummary[];
		if ((!selectedCid || !sessions.some((s) => s.conversationId === selectedCid)) && sessions[0]) {
			selectedCid = sessions[0].conversationId;
		}
	}
	if (modRes.structuredContent && "models" in modRes.structuredContent) {
		models = modRes.structuredContent.models as ModelItem[];
	}
	initialLoaded = true;
	await refreshCurrent();
}

app.onhostcontextchanged = applyHostTheme;
app.ontoolresult = (result) => {
	if (result.structuredContent) {
		if (typeof result.structuredContent.version === "string") {
			runningVersion = result.structuredContent.version;
		}
		if ("sessions" in result.structuredContent) {
			sessions = result.structuredContent.sessions as SessionSummary[];
			if (!selectedCid && sessions[0]) selectedCid = sessions[0].conversationId;
		}
		if ("active" in result.structuredContent && result.structuredContent.active) {
			activeRun = result.structuredContent.active as RunState;
			selectedCid = activeRun.conversationId;
		}
		initialLoaded = true;
		render();
	}
};

void (async () => {
	render();
	await app.connect();
	applyHostTheme(app.getHostContext());
	try {
		await refreshAll();
	} catch (err) {
		initialLoaded = true;
		showToast("err", t(lang, "toast.error", { message: err instanceof Error ? err.message : String(err) }));
	}
	void checkUpdate(false, true);
	window.setInterval(() => {
		if (activeRun?.status === "running") {
			void refreshCurrent();
		}
	}, 2000);
	window.setInterval(() => {
		if (activeRun?.status === "running") {
			const nextDuration = formatDuration(activeRun.startedAt, activeRun.endedAt, lang);
			document.querySelectorAll(".live-duration").forEach((el) => {
				el.textContent = nextDuration;
			});
		}
	}, 1000);
})();
