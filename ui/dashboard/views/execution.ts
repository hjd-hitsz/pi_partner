import { formatDuration, t, type Lang } from "../../i18n.js";
import { icons } from "../../icons.js";
import {
	renderErrorPanel,
	renderOutputPanel,
	renderStatusPill,
	renderStepCard,
	renderTaskPanel,
	renderTelemetryBlock,
} from "../../shared/components.js";
import { esc } from "../../shared/dom.js";
import type { DashboardState } from "../state.js";

export function renderExecutionBody(s: DashboardState): string {
	const { lang, activeRun, initialLoaded, busyAction, filesListOpen, openToolIds, copiedKey } = s;

	if (!activeRun) {
		if (!initialLoaded) {
			return `
				<section class="empty-state">
					<div class="empty-emblem">${icons.refresh(true)}</div>
					<h2 class="empty-title">${esc(t(lang, "empty.loadingTitle"))}</h2>
					<p class="empty-desc">${esc(t(lang, "empty.loadingDesc"))}</p>
				</section>
			`;
		}
		return `
			<section class="empty-state">
				<div class="empty-emblem">${icons.playEmblem()}</div>
				<h2 class="empty-title">${esc(t(lang, "empty.title"))}</h2>
				<p class="empty-desc">${esc(t(lang, "empty.desc"))}</p>
				<div>
					<span>${esc(t(lang, "empty.hintPrefix"))}</span>
					<code class="kbd-code">/pi-delegate</code>
					<span>${esc(t(lang, "empty.hintSuffix"))}</span>
				</div>
				<div class="btn-group" style="margin-top:4px">
					<button type="button" id="empty-inspect-btn" class="btn btn-sm">${icons.layers()}<span>${esc(t(lang, "empty.inspectSync"))}</span></button>
					<button type="button" id="empty-refresh-btn" class="btn btn-sm">${icons.refresh(busyAction === "refresh")}<span>${esc(t(lang, "empty.refreshStatus"))}</span></button>
				</div>
			</section>
		`;
	}

	const r = activeRun;

	return `
		<section class="hero-card">
			<div class="hero-meta-row">
				<div class="hero-meta-left">
					${renderStatusPill(r.status, lang)}
					<span class="meta-chip mono">#${esc(r.runId)}</span>
				</div>
				<div class="hero-meta-right">
					<span class="meta-chip num">${icons.clock()}<span class="live-duration">${esc(formatDuration(r.startedAt, r.endedAt, lang))}</span></span>
				</div>
			</div>
			${renderTelemetryBlock({
				usage: r.usage,
				modifiedFiles: r.modifiedFiles,
				filesListOpen,
				disclosureId: "files-disclosure",
				lang,
			})}
		</section>

		${renderTaskPanel({
			task: r.task,
			copied: copiedKey === "task",
			copyBtnId: "copy-task-btn",
			mdId: "run-task-md",
			lang,
		})}

		${
			r.toolTrace.length
				? `<section class="steps-section">
					<div class="section-head">
						<h3 class="section-title">${icons.terminal()}<span>${esc(t(lang, "run.steps"))}</span></h3>
						<span class="tab-count num">${esc(t(lang, "run.stepCount", { count: r.toolTrace.length }))}</span>
					</div>
					<div class="step-timeline">
						${r.toolTrace.map((item) => renderStepCard(item, openToolIds, lang)).join("")}
					</div>
				</section>`
				: ""
		}

		${r.error ? renderErrorPanel(r.error, lang) : ""}

		${renderOutputPanel({
			outputText: r.outputText,
			status: r.status,
			copied: copiedKey === "output",
			copyBtnId: "copy-output-btn",
			preId: "run-output-pre",
			mdId: "run-output-md",
			lang,
		})}
	`;
}

export function renderExecutionLogRow(logPath: string, copied: boolean, lang: Lang): string {
	return `
		<span class="mono truncate" title="${esc(logPath)}">${esc(t(lang, "run.log"))}: ${esc(logPath)}</span>
		<button type="button" id="copy-log-btn" class="btn btn-xs">${copied ? icons.check() : icons.copy()}<span>${esc(t(lang, copied ? "run.copied" : "run.copy"))}</span></button>
	`;
}
