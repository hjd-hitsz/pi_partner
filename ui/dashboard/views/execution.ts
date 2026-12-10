import { formatDuration, t } from "../../i18n.js";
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

export function renderExecutionTab(s: DashboardState): string {
	const { lang, activeRun, initialLoaded, busyAction, filesListOpen, openToolIds, copiedKey, deliveryDraft, steerDraft } = s;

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

		<section class="composer-box">
			<div class="composer-top">
				<div class="segmented" role="group" aria-label="${esc(t(lang, "steer.deliveryAriaLabel"))}">
					<button type="button" id="mode-steer-btn" class="seg-btn ${deliveryDraft === "steer" ? "active" : ""}" aria-pressed="${deliveryDraft === "steer"}">${esc(t(lang, "steer.steer"))}</button>
					<button type="button" id="mode-followup-btn" class="seg-btn ${deliveryDraft === "followUp" ? "active" : ""}" aria-pressed="${deliveryDraft === "followUp"}">${esc(t(lang, "steer.followUp"))}</button>
				</div>
				${
					r.status === "running"
						? `<button type="button" id="dash-abort-btn" class="btn btn-xs btn-danger" ${busyAction === "abort" ? "disabled" : ""}>${icons.stop()}<span>${esc(t(lang, busyAction === "abort" ? "steer.aborting" : "steer.abort"))}</span></button>`
						: ""
				}
			</div>
			<form id="dash-steer-form" class="composer-form-row">
				<input id="dash-steer-input" class="composer-input" type="text" value="${esc(steerDraft)}" aria-label="${esc(t(lang, "steer.inputAriaLabel"))}" placeholder="${esc(t(lang, "steer.placeholder"))}" ${busyAction === "steer" ? "disabled" : ""} />
				<button type="submit" class="btn btn-primary btn-sm" ${busyAction === "steer" ? "disabled" : ""}>
					${icons.send()}
					<span>${esc(t(lang, busyAction === "steer" ? "steer.sending" : "steer.send"))}</span>
				</button>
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
	`;
}
