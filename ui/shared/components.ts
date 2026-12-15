import type { DiffSummary, FileDiffItem, RunState, ToolTraceItem, UsageSummary } from "../../src/types.js";
import { formatCompactNumber, formatSpanMs, formatStatus, t, type Lang } from "../i18n.js";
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
	const duration = item.endedAt
		? formatSpanMs(Math.max(0, Date.parse(item.endedAt) - Date.parse(item.startedAt)))
		: "…";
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
						<span class="step-duration num">${esc(duration)}</span>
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

export function renderTaskPanel(params: {
	task: string;
	copied: boolean;
	copyBtnId: string;
	mdId: string;
	lang: Lang;
}): string {
	const { task, copied, copyBtnId, mdId, lang } = params;
	if (!task.trim()) return "";
	return `
		<section class="result-panel">
			<div class="result-panel-head">
				<span class="section-title">${icons.fileText()}<span>${esc(t(lang, "run.input"))}</span></span>
				<button type="button" id="${esc(copyBtnId)}" class="btn btn-xs">${copied ? icons.check() : icons.copy()}<span>${esc(t(lang, copied ? "run.copied" : "run.copy"))}</span></button>
			</div>
			<div id="${esc(mdId)}" class="md-region" tabindex="0" role="region" aria-label="${esc(t(lang, "run.inputRegionAria"))}">${renderMarkdown(task)}</div>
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
