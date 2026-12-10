import type { RunState, ToolTraceItem, UsageSummary } from "../../src/types.js";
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

export function renderTelemetryBlock(params: {
	usage?: UsageSummary;
	modifiedFiles: readonly string[];
	filesListOpen: boolean;
	disclosureId: string;
	lang: Lang;
}): string {
	const { usage, modifiedFiles, filesListOpen, disclosureId, lang } = params;
	if (!usage && !modifiedFiles.length) return "";

	const total = usage?.totalTokens || 0;
	const sumSeg = usage ? Math.max(1, usage.input + usage.cacheRead + usage.output) : 1;
	const inPct = usage ? ((usage.input / sumSeg) * 100).toFixed(1) : "0";
	const cachePct = usage ? ((usage.cacheRead / sumSeg) * 100).toFixed(1) : "0";
	const outPct = usage ? ((usage.output / sumSeg) * 100).toFixed(1) : "0";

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
			${
				modifiedFiles.length
					? `<details id="${esc(disclosureId)}" class="files-disclosure" ${filesListOpen ? "open" : ""}>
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
					</details>`
					: ""
			}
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
}): string {
	const { outputText, status, copied, copyBtnId, preId, mdId, lang } = params;
	if (!outputText) return "";
	const isRunning = status === "running";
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
		</section>
	`;
}
