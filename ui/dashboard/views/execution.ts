import type { WorktreeRecord } from "../../../src/types.js";
import { formatDuration, type MessageKey, t, type Lang } from "../../i18n.js";
import { icons } from "../../icons.js";
import {
	renderErrorPanel,
	renderExecutionTimelineNodes,
	renderLivePhaseChip,
	renderOutputPanel,
	renderStatusPill,
	renderTaskPanel,
	renderTelemetryBlock,
	renderTimelineBadges,
} from "../../shared/components.js";
import { esc } from "../../shared/dom.js";
import type { DashboardState } from "../state.js";

function renderWorktreeBanner(
	runId: string,
	wt: WorktreeRecord,
	branchId: string | undefined,
	s: DashboardState,
): string {
	const { lang, busyAction } = s;
	const statusKey = `run.worktreeStatus.${wt.status}` as MessageKey;
	const showActions = wt.status === "ready" || wt.status === "conflict";
	const applying = busyAction === "applyWorktree";
	const cleaning = busyAction === "cleanupWorktree";

	return `
		<div class="worktree-banner is-${esc(wt.status)}">
			<div class="worktree-banner-top">
				<div class="worktree-banner-meta">
					${icons.gitMerge()}
					<span class="worktree-status-badge is-${esc(wt.status)}">${esc(t(lang, statusKey))}</span>
					<span class="meta-chip mono">${esc(wt.worktreeRoot.split("/").slice(-1)[0] || wt.runId)}</span>
				</div>
				${
					showActions
						? `<div class="btn-group">
							<button type="button" id="apply-worktree-btn" data-worktree-run-id="${esc(runId)}" class="btn btn-xs btn-primary" ${applying || cleaning ? "disabled" : ""}>
								${icons.gitMerge()}
								<span>${esc(t(lang, applying ? "run.applyingWorktree" : "run.applyWorktree"))}</span>
							</button>
							<button type="button" id="cleanup-worktree-btn" data-worktree-run-id="${esc(runId)}" class="btn btn-xs btn-ghost" ${applying || cleaning ? "disabled" : ""}>
								${icons.trash()}
								<span>${esc(t(lang, cleaning ? "run.cleaningWorktree" : "run.cleanupWorktree"))}</span>
							</button>
						</div>`
						: ""
				}
			</div>
			<div class="worktree-banner-note">${esc(t(lang, "run.worktreeReviewNote", { branch: branchId || wt.branchId || "main" }))}</div>
			${
				wt.conflictFiles && wt.conflictFiles.length > 0
					? `<div class="worktree-conflicts">
						${wt.conflictFiles.map((f) => `<span class="tag-badge is-err mono">${esc(f)}</span>`).join("")}
					</div>`
					: ""
			}
		</div>
	`;
}

export function renderExecutionBody(s: DashboardState): string {
	const {
		lang,
		activeRun,
		runs,
		initialLoaded,
		busyAction,
		filesListOpen,
		openToolIds,
		openThinkingIds,
		closedThinkingIds,
		copiedKey,
	} = s;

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
	const fullLoaded = s.fullOutputByRun[r.runId];
	const displayedOutput = fullLoaded ?? r.outputText;
	const timeline = renderExecutionTimelineNodes({
		run: r,
		openToolIds,
		openThinkingIds,
		closedThinkingIds,
		copiedKey,
		lang,
	});

	return `
		${
			runs.length > 1
				? `<div class="run-switcher" role="tablist" aria-label="${esc(t(lang, "run.activeSwitcherAria"))}">
					${runs
						.map((item) => {
							const active = item.runId === r.runId;
							const shortLabel = item.label || item.task.trim().slice(0, 26) || t(lang, "run.unnamedTask");
							return `<button type="button" role="tab" aria-selected="${active}" data-select-run-id="${esc(item.runId)}" class="run-pill ${active ? "active" : ""}" title="${esc(item.task)}">
								<span class="run-pill-dot is-${esc(item.status)}" aria-hidden="true"></span>
								<span class="run-pill-label truncate">${esc(shortLabel)}</span>
								<span class="tag-badge mono">#${esc(item.runId)}</span>
								${item.executionMode === "worktree" ? `<span class="tag-badge is-wt">${icons.gitBranch()}</span>` : ""}
							</button>`;
						})
						.join("")}
				</div>`
				: ""
		}

		<section class="hero-card">
			<div class="hero-meta-row">
				<div class="hero-meta-left">
					${renderStatusPill(r.status, lang)}
					${renderLivePhaseChip(r.liveActivity, r.status, lang)}
					<span class="meta-chip mono">#${esc(r.runId)}</span>
					${
						r.executionMode === "worktree"
							? `<span class="meta-chip is-wt">${icons.gitBranch()}<span>${esc(t(lang, "run.execWorktree"))}</span></span>`
							: r.executionMode === "in_place"
								? `<span class="meta-chip">${esc(t(lang, "run.execInPlace"))}</span>`
								: ""
					}
					${
						r.branchId && r.branchId !== "main"
							? `<span class="meta-chip mono">${icons.gitBranch()}<span>${esc(r.branchId)}</span></span>`
							: ""
					}
				</div>
				<div class="hero-meta-right">
					<span class="meta-chip num">${icons.clock()}<span class="live-duration">${esc(formatDuration(r.startedAt, r.endedAt, lang))}</span></span>
				</div>
			</div>
			${r.worktree ? renderWorktreeBanner(r.runId, r.worktree, r.branchId, s) : ""}
			${renderTelemetryBlock({
				usage: r.usage,
				modifiedFiles: r.modifiedFiles,
				filesListOpen,
				disclosureId: "files-disclosure",
				lang,
				runId: r.runId,
				diffSummary: r.diffSummary,
				openDiffFiles: s.openDiffFiles,
				diffCache: s.diffCache[r.runId],
				loadingDiffFiles: s.loadingDiffFiles,
				interactiveDiff: true,
			})}
		</section>

		${renderTaskPanel({
			task: r.task,
			copied: copiedKey === "task",
			copyBtnId: "copy-task-btn",
			mdId: "run-task-md",
			toggleBtnId: "task-toggle-btn",
			open: s.taskPanelOpen,
			lang,
		})}

		${
			timeline.hasContent
				? `<section class="steps-section">
					<div class="section-head">
						<h3 class="section-title">${icons.terminal()}<span>${esc(t(lang, "run.steps"))}</span></h3>
						${renderTimelineBadges(timeline.thinkingCount, timeline.toolCount, lang)}
					</div>
					<div class="step-timeline">
						${timeline.html}
					</div>
				</section>`
				: ""
		}

		${r.error ? renderErrorPanel(r.error, lang) : ""}

		${renderOutputPanel({
			outputText: displayedOutput,
			status: r.status,
			copied: copiedKey === "output",
			copyBtnId: "copy-output-btn",
			preId: "run-output-pre",
			mdId: "run-output-md",
			lang,
			outputTruncated: r.outputTruncated,
			outputTotalChars: r.outputTotalChars,
			loadedFullOutput: fullLoaded !== undefined,
			loadingFullOutput: s.loadingFullOutputRunId === r.runId,
			loadFullBtnId: "load-full-output-btn",
		})}
	`;
}

export function renderExecutionLogRow(logPath: string, copied: boolean, lang: Lang): string {
	return `
		<span class="mono truncate" title="${esc(logPath)}">${esc(t(lang, "run.log"))}: ${esc(logPath)}</span>
		<button type="button" id="copy-log-btn" class="btn btn-xs">${copied ? icons.check() : icons.copy()}<span>${esc(t(lang, copied ? "run.copied" : "run.copy"))}</span></button>
	`;
}
