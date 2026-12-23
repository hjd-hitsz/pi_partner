import type {
	DiffSummary,
	FileDiffItem,
	RunLiveActivity,
	RunState,
	ThinkingTraceItem,
	ToolTraceItem,
	UsageSummary,
} from "../../src/types.js";
import {
	formatCompactNumber,
	formatDuration,
	formatHeartbeatAge,
	formatSpanMs,
	formatStatus,
	t,
	type Lang,
} from "../i18n.js";
import { icons, toolIcon } from "../icons.js";
import { renderMarkdown } from "../markdown.js";
import { esc } from "./dom.js";
import { parseModifiedFile } from "./format.js";

export function renderLangSwitch(lang: Lang, ids: { enId: string; zhId: string }): string {
	return `
		<div class="lang-switch" role="group" aria-label="${esc(t(lang, "lang.ariaLabel"))}">
			<button type="button" id="${esc(ids.enId)}" class="lang-btn ${lang === "en" ? "active" : ""}" aria-pressed="${lang === "en"}">${esc(t(lang, "lang.en"))}</button>
			<button type="button" id="${esc(ids.zhId)}" class="lang-btn ${lang === "zh" ? "active" : ""}" aria-pressed="${lang === "zh"}">${esc(t(lang, "lang.zh"))}</button>
		</div>
	`;
}

export function renderStatusPill(status: string | undefined, lang: Lang): string {
	const cls = status ?? "ready";
	return `<span class="status-pill ${esc(cls)}"><span class="status-dot"></span><span>${esc(formatStatus(status, lang))}</span></span>`;
}

function fileDiffBadgeClass(status: FileDiffItem["status"]): string {
	if (status === "A") return "is-added";
	if (status === "D") return "is-deleted";
	return "is-modified";
}

export function renderDiffPatchHtml(file: FileDiffItem, lang: Lang): string {
	if (file.binary) {
		return `<div class="diff-empty">${esc(t(lang, "run.diffBinary"))}</div>`;
	}
	if (!file.patch.trim()) {
		const key = file.status === "D" ? "run.diffDeleted" : "run.diffEmpty";
		return `<div class="diff-empty">${esc(t(lang, key))}</div>`;
	}
	const lines = file.patch.split("\n");
	return `
		<div class="diff-lines" role="region" aria-label="${esc(file.path)}">
			${lines
				.map((line) => {
					let cls = "is-ctx";
					if (line.startsWith("@@")) cls = "is-hunk";
					else if (
						line.startsWith("diff ") ||
						line.startsWith("--- ") ||
						line.startsWith("+++ ") ||
						line.startsWith("index ") ||
						line.startsWith("new file ") ||
						line.startsWith("deleted file ") ||
						line.startsWith("rename ")
					) {
						cls = "is-meta";
					} else if (line.startsWith("+")) {
						cls = "is-add";
					} else if (line.startsWith("-")) {
						cls = "is-del";
					}
					return `<div class="diff-line ${cls}">${esc(line || " ")}</div>`;
				})
				.join("")}
		</div>
	`;
}

export function renderTelemetryBlock(params: {
	usage?: UsageSummary;
	modifiedFiles: readonly string[];
	filesListOpen: boolean;
	disclosureId: string;
	lang: Lang;
	runId?: string;
	diffSummary?: DiffSummary;
	openDiffFiles?: ReadonlySet<string>;
	diffCache?: Record<string, FileDiffItem>;
	loadingDiffFiles?: ReadonlySet<string>;
	interactiveDiff?: boolean;
}): string {
	const {
		usage,
		modifiedFiles,
		filesListOpen,
		disclosureId,
		lang,
		runId,
		diffSummary,
		openDiffFiles,
		diffCache,
		loadingDiffFiles,
		interactiveDiff,
	} = params;
	const hasDiffFiles = Boolean(interactiveDiff && diffSummary && diffSummary.files.length > 0);
	if (!usage && !modifiedFiles.length && !hasDiffFiles) return "";

	const total = usage?.totalTokens || 0;
	const sumSeg = usage ? Math.max(1, usage.input + usage.cacheRead + usage.output) : 1;
	const inPct = usage ? ((usage.input / sumSeg) * 100).toFixed(1) : "0";
	const cachePct = usage ? ((usage.cacheRead / sumSeg) * 100).toFixed(1) : "0";
	const outPct = usage ? ((usage.output / sumSeg) * 100).toFixed(1) : "0";

	let filesSectionHtml = "";
	if (hasDiffFiles && diffSummary) {
		const openFiles = openDiffFiles ? diffSummary.files.filter((f) => openDiffFiles.has(f.path)) : [];
		filesSectionHtml = `
			<details id="${esc(disclosureId)}" class="files-disclosure" ${filesListOpen || openFiles.length > 0 ? "open" : ""}>
				<summary>
					<span class="disclosure-chevron">${icons.chevronRight()}</span>
					${icons.fileDiff()}
					<span>${esc(t(lang, "run.diffFilesHeader", { count: diffSummary.filesCount }))}</span>
					<span class="diff-totals num">
						<span class="diff-stat-add">+${diffSummary.totalAdditions}</span>
						<span class="diff-stat-del">-${diffSummary.totalDeletions}</span>
					</span>
				</summary>
				<div class="file-chips">
					${diffSummary.files
						.map((f) => {
							const isOpen = Boolean(openDiffFiles?.has(f.path));
							const resolved = diffCache?.[f.path] ?? f;
							return `<button type="button" class="file-chip file-chip-btn ${isOpen ? "is-open" : ""}" data-diff-run-id="${esc(runId ?? "")}" data-diff-path="${esc(f.path)}" aria-expanded="${isOpen}" aria-label="${esc(t(lang, "run.diffViewBtn", { path: f.path }))}" title="${esc(f.path)}">
								<span class="git-badge ${fileDiffBadgeClass(f.status)}">${esc(f.status)}</span>
								<span class="truncate">${esc(f.path)}</span>
								<span class="diff-chip-stats num">
									${resolved.additions > 0 ? `<span class="diff-stat-add">+${resolved.additions}</span>` : ""}
									${resolved.deletions > 0 ? `<span class="diff-stat-del">-${resolved.deletions}</span>` : ""}
								</span>
							</button>`;
						})
						.join("")}
				</div>
				${
					openFiles.length > 0
						? `<div class="diff-viewers-stack">
							${openFiles
								.map((f) => {
									const resolved = diffCache?.[f.path] ?? f;
									const loading = Boolean(loadingDiffFiles?.has(`${runId ?? ""}:${f.path}`));
									return `
										<div class="diff-viewer">
											<div class="diff-viewer-head">
												<span class="mono truncate" title="${esc(f.path)}">${esc(f.path)}</span>
												<span class="diff-chip-stats num">
													<span class="diff-stat-add">+${resolved.additions}</span>
													<span class="diff-stat-del">-${resolved.deletions}</span>
												</span>
											</div>
											${
												loading
													? `<div class="diff-empty">${esc(t(lang, "run.diffLoading"))}</div>`
													: renderDiffPatchHtml(resolved, lang)
											}
										</div>
									`;
								})
								.join("")}
						</div>`
						: ""
				}
			</details>
		`;
	} else if (modifiedFiles.length) {
		filesSectionHtml = `
			<details id="${esc(disclosureId)}" class="files-disclosure" ${filesListOpen ? "open" : ""}>
				<summary>
					<span class="disclosure-chevron">${icons.chevronRight()}</span>
					${icons.fileDiff()}
					<span>${esc(t(lang, "run.modifiedCount", { count: modifiedFiles.length }))}</span>
				</summary>
				<div class="file-chips">
					${modifiedFiles
						.map((raw) => {
							const parsed = parseModifiedFile(raw);
							return `<span class="file-chip" title="${esc(parsed.file)}">${parsed.badge ? `<span class="git-badge ${parsed.badgeClass}">${esc(parsed.badge)}</span>` : ""}<span>${esc(parsed.file)}</span></span>`;
						})
						.join("")}
				</div>
			</details>
		`;
	}

	return `
		<div class="telemetry-box">
			${
				usage
					? `<div class="telemetry-row" aria-label="${esc(t(lang, "run.tokenUsage"))}">
						<div class="telemetry-stats num">
							<span class="telemetry-total">${esc(t(lang, "run.tokensTotal"))}: ${esc(formatCompactNumber(total))}</span>
							<span>${esc(t(lang, "run.tokensIn"))} ${esc(formatCompactNumber(usage.input))}</span>
							<span>${esc(t(lang, "run.tokensOut"))} ${esc(formatCompactNumber(usage.output))}</span>
							<span>${esc(t(lang, "run.tokensCache"))} ${esc(formatCompactNumber(usage.cacheRead))}</span>
						</div>
					</div>
					<div class="token-bar" aria-hidden="true">
						<span class="token-seg-in" style="width:${inPct}%"></span>
						<span class="token-seg-cache" style="width:${cachePct}%"></span>
						<span class="token-seg-out" style="width:${outPct}%"></span>
					</div>`
					: ""
			}
			${filesSectionHtml}
		</div>
	`;
}

export function renderStepCard(item: ToolTraceItem, openToolIds: ReadonlySet<string>, lang: Lang): string {
	const statusClass = item.status === "error" ? "is-error" : item.status === "done" ? "is-done" : "is-running";
	const isRunning = !item.endedAt && item.status === "running";
	const duration = item.endedAt
		? formatSpanMs(Math.max(0, Date.parse(item.endedAt) - Date.parse(item.startedAt)))
		: formatDuration(item.startedAt, undefined, lang);
	const isOpen = openToolIds.has(item.id);

	return `
		<div class="step-node">
			<span class="step-dot ${statusClass}" aria-hidden="true"></span>
			<details class="step-card" data-tool-id="${esc(item.id)}" ${isOpen ? "open" : ""}>
				<summary class="step-summary">
					<span class="step-summary-left">
						<span class="step-icon-pill">${toolIcon(item.name)}</span>
						<span class="step-name">${esc(item.name)}</span>
						<span class="step-preview truncate" title="${esc(item.argsPreview)}">${esc(item.argsPreview)}</span>
					</span>
					<span class="step-summary-right">
						<span class="step-duration num${isRunning ? " live-elapsed" : ""}"${isRunning ? ` data-live-since="${esc(item.startedAt)}"` : ""}>${esc(duration)}</span>
						<span class="step-chevron" aria-hidden="true">${icons.chevronRight()}</span>
					</span>
				</summary>
				<div class="step-body">
					<div>
						<div class="step-io-label">${esc(t(lang, "run.input"))}</div>
						<pre class="step-io-pre">${esc(item.argsPreview || "{}")}</pre>
					</div>
					${
						item.resultPreview
							? `<div>
								<div class="step-io-label">${esc(t(lang, "run.result"))}</div>
								<pre class="step-io-pre">${esc(item.resultPreview)}</pre>
							</div>`
							: ""
					}
				</div>
			</details>
		</div>
	`;
}

export type ExecutionTimelineItem =
	| { kind: "thinking"; item: ThinkingTraceItem; sortSeq?: number; sortTime: number; order: number }
	| { kind: "tool"; item: ToolTraceItem; sortSeq?: number; sortTime: number; order: number };

export function buildExecutionTimeline(run: Pick<RunState, "toolTrace" | "thinkingTrace">): ExecutionTimelineItem[] {
	const items: ExecutionTimelineItem[] = [];
	const thinkingList = run.thinkingTrace ?? [];
	for (let i = 0; i < thinkingList.length; i++) {
		const item = thinkingList[i];
		items.push({
			kind: "thinking",
			item,
			sortSeq: typeof item.seq === "number" ? item.seq : undefined,
			sortTime: Date.parse(item.startedAt) || 0,
			order: i,
		});
	}
	for (let i = 0; i < run.toolTrace.length; i++) {
		const item = run.toolTrace[i];
		items.push({
			kind: "tool",
			item,
			sortSeq: typeof item.seq === "number" ? item.seq : undefined,
			sortTime: Date.parse(item.startedAt) || 0,
			order: thinkingList.length + i,
		});
	}
	items.sort((a, b) => {
		if (a.sortSeq !== undefined && b.sortSeq !== undefined && a.sortSeq !== b.sortSeq) {
			return a.sortSeq - b.sortSeq;
		}
		if (a.sortTime !== b.sortTime) return a.sortTime - b.sortTime;
		if (a.kind !== b.kind) return a.kind === "thinking" ? -1 : 1;
		return a.order - b.order;
	});
	return items;
}

export function extractThinkingPreview(text: string, isStreaming: boolean): string {
	const lines = text
		.split(/\r?\n/)
		.map((l) => l.trim())
		.filter(Boolean);
	if (!lines.length) return "";
	const raw = isStreaming ? lines[lines.length - 1] : lines[0];
	const cleaned = raw.replace(/^[#>*\-\s]+/, "").trim() || raw;
	return cleaned.length > 140 ? `${cleaned.slice(0, 140)}…` : cleaned;
}

export function formatActivityLabel(activity: RunLiveActivity, lang: Lang): string {
	switch (activity.phase) {
		case "starting":
			return t(lang, "activity.starting");
		case "waiting":
			return t(lang, "activity.waiting");
		case "thinking":
			return t(lang, "activity.thinking");
		case "calling_tool":
			return activity.detail
				? t(lang, "activity.callingToolNamed", { tool: activity.detail })
				: t(lang, "activity.callingTool");
		case "running_tool":
			return activity.detail
				? t(lang, "activity.runningTool", { tool: activity.detail })
				: t(lang, "activity.callingTool");
		case "responding":
			return t(lang, "activity.responding");
		case "retrying":
			return t(lang, "activity.retrying", { detail: activity.detail ?? "…" });
		case "compacting":
			return t(lang, "activity.compacting");
		default:
			return t(lang, "activity.waiting");
	}
}

function activityPhaseIcon(activity: RunLiveActivity): string {
	switch (activity.phase) {
		case "thinking":
			return icons.sparkles();
		case "calling_tool":
		case "running_tool":
			return activity.detail ? toolIcon(activity.detail) : icons.cpu();
		case "responding":
			return icons.fileText();
		case "retrying":
			return icons.refresh(true);
		case "compacting":
			return icons.compact();
		case "starting":
		case "waiting":
		default:
			return icons.activity();
	}
}

export function renderLivePhaseChip(
	activity: RunLiveActivity | undefined,
	status: RunState["status"],
	lang: Lang,
): string {
	if (status !== "running" || !activity) return "";
	const label = formatActivityLabel(activity, lang);
	return `<span class="live-phase-chip is-${esc(activity.phase)}" role="status" aria-live="polite">${activityPhaseIcon(activity)}<span>${esc(label)}</span></span>`;
}

export function renderTimelineBadges(thinkingCount: number, toolCount: number, lang: Lang): string {
	if (thinkingCount > 0 && toolCount > 0) {
		return `<span class="steps-head-badges"><span class="tab-count is-thinking num">${icons.sparkles()}<span>${esc(t(lang, "run.thinkingCount", { count: thinkingCount }))}</span></span><span class="tab-count num">${esc(t(lang, "run.toolCount", { count: toolCount }))}</span></span>`;
	}
	if (thinkingCount > 0) {
		return `<span class="tab-count is-thinking num">${icons.sparkles()}<span>${esc(t(lang, "run.thinkingCount", { count: thinkingCount }))}</span></span>`;
	}
	if (toolCount > 0) {
		return `<span class="tab-count num">${esc(t(lang, "run.stepCount", { count: toolCount }))}</span>`;
	}
	return "";
}

export function renderThinkingCard(params: {
	item: ThinkingTraceItem;
	openThinkingIds: ReadonlySet<string>;
	closedThinkingIds: ReadonlySet<string>;
	copied: boolean;
	lang: Lang;
}): string {
	const { item, openThinkingIds, closedThinkingIds, copied, lang } = params;
	const isStreaming = item.status === "streaming";
	const isOpen = isStreaming ? !closedThinkingIds.has(item.id) : openThinkingIds.has(item.id);
	const dotClass = isStreaming ? "is-thinking" : "is-thinking-done";
	const titleText = item.redacted
		? t(lang, "run.thinkingRedacted")
		: isStreaming
			? t(lang, "run.thinkingActive")
			: t(lang, "run.thinkingDone");
	const preview = item.redacted ? "" : extractThinkingPreview(item.text, isStreaming);
	const duration = isStreaming
		? formatDuration(item.startedAt, undefined, lang)
		: item.endedAt
			? formatSpanMs(Math.max(0, Date.parse(item.endedAt) - Date.parse(item.startedAt)))
			: "";
	const showChars = item.totalChars > 0 && !item.redacted;
	const heartbeatAge = formatHeartbeatAge(item.updatedAt, lang);
	const canCopy = Boolean(item.text.trim() && !item.redacted);

	const hasText = Boolean(item.text);

	return `
		<div class="step-node">
			<span class="step-dot ${dotClass}" aria-hidden="true"></span>
			<details class="step-card thinking-card ${isStreaming ? "is-streaming" : "is-done"}" data-thinking-id="${esc(item.id)}" data-thinking-status="${esc(item.status)}" ${isOpen ? "open" : ""}>
				<summary class="step-summary thinking-summary">
					<span class="step-summary-left">
						<span class="step-icon-pill is-thinking">${icons.sparkles()}</span>
						<span class="thinking-label">${esc(titleText)}</span>
						${isStreaming ? `<span class="live-dots" aria-hidden="true"><span></span><span></span><span></span></span>` : ""}
						<span class="thinking-preview truncate" title="${esc(preview)}"${preview ? "" : " hidden"}>${esc(preview)}</span>
					</span>
					<span class="step-summary-right">
						<span class="thinking-chars num"${showChars ? "" : " hidden"}>${showChars ? esc(formatCompactNumber(item.totalChars)) : ""}</span>
						${
							duration
								? `<span class="step-duration num${isStreaming ? " live-elapsed" : ""}"${isStreaming ? ` data-live-since="${esc(item.startedAt)}"` : ""}>${esc(duration)}</span>`
								: ""
						}
						<span class="step-chevron" aria-hidden="true">${icons.chevronRight()}</span>
					</span>
				</summary>
				<div class="thinking-body">
					${
						item.truncated
							? `<div class="thinking-trunc-note num" data-thinking-trunc-id="${esc(item.id)}">${esc(t(lang, "run.thinkingTruncated", { total: formatCompactNumber(item.totalChars) }))}</div>`
							: ""
					}
					<pre class="thinking-stream ${isStreaming ? "is-streaming" : "is-done"}" data-thinking-stream-id="${esc(item.id)}" data-streaming="${isStreaming}" tabindex="0" role="region" aria-label="${esc(t(lang, "run.thinkingRegionAria"))}"><span class="thinking-text">${esc(item.text)}</span>${hasText ? "" : `<span class="thinking-placeholder">${esc(t(lang, "run.thinkingPlaceholder"))}</span>`}${isStreaming ? `<span class="thinking-cursor" aria-hidden="true"></span>` : ""}</pre>
					<div class="thinking-foot">
						<div class="thinking-foot-left num">
							${
								isStreaming
									? `<span class="thinking-heartbeat"><span class="thinking-heartbeat-dot" aria-hidden="true"></span><span class="live-ago" data-live-ago="${esc(item.updatedAt)}">${esc(t(lang, "run.lastUpdated", { age: heartbeatAge }))}</span></span>`
									: showChars
										? `<span class="thinking-meta-text">${esc(t(lang, "run.thinkingChars", { count: formatCompactNumber(item.totalChars) }))}</span>`
										: ""
							}
						</div>
						${
							item.redacted
								? ""
								: `<button type="button" class="btn btn-xs thinking-copy-btn" data-copy-thinking-id="${esc(item.id)}"${canCopy ? "" : " hidden"}>${copied ? icons.check() : icons.copy()}<span>${esc(t(lang, copied ? "run.copied" : "run.copy"))}</span></button>`
						}
					</div>
				</div>
			</details>
		</div>
	`;
}

export function shouldShowLiveActivityTail(run: RunState): boolean {
	if (run.status !== "running" || !run.liveActivity) return false;
	const { phase } = run.liveActivity;
	if (phase === "thinking" && run.thinkingTrace?.some((item) => item.status === "streaming")) {
		return false;
	}
	if (phase === "running_tool" && run.toolTrace.some((item) => item.status === "running")) {
		return false;
	}
	if (phase === "responding" && Boolean(run.outputText)) {
		return false;
	}
	return true;
}

export function renderLiveActivityNode(activity: RunLiveActivity, lang: Lang): string {
	const label = formatActivityLabel(activity, lang);
	const elapsed = formatDuration(activity.startedAt, undefined, lang);
	const heartbeatAge = formatHeartbeatAge(activity.updatedAt, lang);
	return `
		<div class="step-node step-node-live" role="status" aria-live="polite">
			<span class="step-dot is-running" aria-hidden="true"></span>
			<div class="live-activity-card is-${esc(activity.phase)}">
				<div class="live-activity-left">
					<span class="step-icon-pill is-live">${activityPhaseIcon(activity)}</span>
					<span class="live-activity-label">${esc(label)}</span>
					<span class="live-dots" aria-hidden="true"><span></span><span></span><span></span></span>
				</div>
				<div class="live-activity-right num">
					<span class="live-activity-elapsed live-elapsed" data-live-since="${esc(activity.startedAt)}">${esc(elapsed)}</span>
					<span class="live-activity-ago live-ago" data-live-ago="${esc(activity.updatedAt)}" data-live-ago-raw="true">${esc(heartbeatAge)}</span>
				</div>
			</div>
		</div>
	`;
}

export function renderExecutionTimelineNodes(params: {
	run: RunState;
	openToolIds: ReadonlySet<string>;
	openThinkingIds: ReadonlySet<string>;
	closedThinkingIds: ReadonlySet<string>;
	copiedKey: string | null;
	lang: Lang;
}): { html: string; thinkingCount: number; toolCount: number; hasContent: boolean } {
	const { run, openToolIds, openThinkingIds, closedThinkingIds, copiedKey, lang } = params;
	const timeline = buildExecutionTimeline(run);
	const showLiveTail = shouldShowLiveActivityTail(run);
	const thinkingCount = run.thinkingTrace?.length ?? 0;
	const toolCount = run.toolTrace.length;
	const hasContent = timeline.length > 0 || showLiveTail;
	if (!hasContent) {
		return { html: "", thinkingCount, toolCount, hasContent: false };
	}

	const parts = timeline.map((entry) =>
		entry.kind === "thinking"
			? renderThinkingCard({
					item: entry.item,
					openThinkingIds,
					closedThinkingIds,
					copied: copiedKey === `thinking:${entry.item.id}`,
					lang,
				})
			: renderStepCard(entry.item, openToolIds, lang),
	);

	if (showLiveTail && run.liveActivity) {
		parts.push(renderLiveActivityNode(run.liveActivity, lang));
	}

	return {
		html: parts.join(""),
		thinkingCount,
		toolCount,
		hasContent: true,
	};
}

export function tickLiveIndicators(root: ParentNode, run: RunState | undefined, lang: Lang): void {
	if (!run || run.status !== "running") return;
	const nextDuration = formatDuration(run.startedAt, run.endedAt, lang);
	root.querySelectorAll<HTMLElement>(".live-duration").forEach((el) => {
		el.textContent = nextDuration;
	});
	root.querySelectorAll<HTMLElement>(".live-elapsed[data-live-since]").forEach((el) => {
		const since = el.dataset.liveSince;
		if (since) el.textContent = formatDuration(since, undefined, lang);
	});
	root.querySelectorAll<HTMLElement>(".live-ago[data-live-ago]").forEach((el) => {
		const iso = el.dataset.liveAgo;
		if (!iso) return;
		const age = formatHeartbeatAge(iso, lang);
		el.textContent = el.dataset.liveAgoRaw === "true" ? age : t(lang, "run.lastUpdated", { age });
	});
}

export function renderErrorPanel(error: string, lang: Lang): string {
	if (!error) return "";
	return `
		<section class="result-panel is-error">
			<div class="result-panel-head">
				<span class="section-title">${icons.alertCircle()}<span>${esc(t(lang, "run.error"))}</span></span>
			</div>
			<pre class="code-pre" tabindex="0" role="region" aria-label="${esc(t(lang, "run.errorRegionAria"))}">${esc(error)}</pre>
		</section>
	`;
}

export function extractTaskPreview(task: string): string {
	const lines = task
		.split(/\r?\n/)
		.map((l) => l.trim())
		.filter(Boolean);
	if (!lines.length) return "";
	const cleaned = lines[0]
		.replace(/^[#>*\-\d.)\s]+/, "")
		.replace(/`([^`]+)`/g, "$1")
		.replace(/\*\*([^*]+)\*\*/g, "$1")
		.trim() || lines[0];
	return cleaned.length > 140 ? `${cleaned.slice(0, 140)}…` : cleaned;
}

export function renderTaskPanel(params: {
	task: string;
	copied: boolean;
	copyBtnId: string;
	mdId: string;
	lang: Lang;
	open?: boolean;
	toggleBtnId?: string;
}): string {
	const { task, copied, copyBtnId, mdId, lang, open = false, toggleBtnId = `${mdId}-toggle` } = params;
	if (!task.trim()) return "";
	const preview = extractTaskPreview(task);
	return `
		<section class="result-panel task-panel${open ? " is-open" : ""}" data-task-panel>
			<div class="result-panel-head task-panel-head">
				<button type="button" id="${esc(toggleBtnId)}" class="task-toggle-btn" aria-expanded="${open}" aria-controls="${esc(mdId)}">
					<span class="disclosure-chevron" aria-hidden="true">${icons.chevronRight()}</span>
					<span class="section-title">${icons.fileText()}<span>${esc(t(lang, "run.input"))}</span></span>
					${preview ? `<span class="task-preview truncate" title="${esc(preview)}">${esc(preview)}</span>` : ""}
				</button>
				<button type="button" id="${esc(copyBtnId)}" class="btn btn-xs task-copy-btn">${copied ? icons.check() : icons.copy()}<span>${esc(t(lang, copied ? "run.copied" : "run.copy"))}</span></button>
			</div>
			<div id="${esc(mdId)}" class="md-region" tabindex="0" role="region" aria-label="${esc(t(lang, "run.inputRegionAria"))}"${open ? "" : " hidden"}>${renderMarkdown(task)}</div>
		</section>
	`;
}

export function renderOutputPanel(params: {
	outputText: string;
	status: RunState["status"];
	copied: boolean;
	copyBtnId: string;
	preId: string;
	mdId: string;
	lang: Lang;
	outputTruncated?: boolean;
	outputTotalChars?: number;
	loadedFullOutput?: boolean;
	loadingFullOutput?: boolean;
	loadFullBtnId?: string;
}): string {
	const {
		outputText,
		status,
		copied,
		copyBtnId,
		preId,
		mdId,
		lang,
		outputTruncated,
		outputTotalChars,
		loadedFullOutput,
		loadingFullOutput,
		loadFullBtnId,
	} = params;
	if (!outputText) return "";
	const isRunning = status === "running";
	const totalChars = outputTotalChars ?? outputText.length;
	const showLoadFull = Boolean(outputTruncated && !loadedFullOutput && !isRunning && loadFullBtnId);
	return `
		<section class="result-panel">
			<div class="result-panel-head">
				<span class="section-title">${icons.terminal()}<span>${esc(t(lang, isRunning ? "run.outputRaw" : "run.output"))}</span></span>
				<button type="button" id="${esc(copyBtnId)}" class="btn btn-xs">${copied ? icons.check() : icons.copy()}<span>${esc(t(lang, copied ? "run.copied" : "run.copy"))}</span></button>
			</div>
			${
				isRunning
					? `<pre id="${esc(preId)}" class="code-pre" tabindex="0" role="region" aria-label="${esc(t(lang, "run.outputRegionAria"))}">${esc(outputText)}</pre>`
					: `<div id="${esc(mdId)}" class="md-region" tabindex="0" role="region" aria-label="${esc(t(lang, "run.outputRegionAria"))}">${renderMarkdown(outputText)}</div>`
			}
			${
				showLoadFull && loadFullBtnId
					? `<div class="output-trunc-bar">
						<span class="num">${esc(t(lang, "run.truncatedHint", { shown: outputText.length, total: totalChars }))}</span>
						<button type="button" id="${esc(loadFullBtnId)}" class="btn btn-xs" ${loadingFullOutput ? "disabled" : ""}>
							<span>${esc(t(lang, loadingFullOutput ? "run.loadingFullOutput" : "run.loadFullOutput", { total: totalChars }))}</span>
						</button>
					</div>`
					: ""
			}
		</section>
	`;
}
