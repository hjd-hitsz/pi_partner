import { App } from "@modelcontextprotocol/ext-apps";
import type { ContextUsageSnapshot, RunState, SessionBranchMeta, SessionSummary, WorktreeMode, WorktreeRecord } from "../src/types.js";
import { applyDocumentLang, t, type Lang } from "./i18n.js";
import { icons } from "./icons.js";
import { createDashboardActions } from "./dashboard/actions.js";
import {
	bindExecutionBodyEvents,
	bindExecutionLogEvents,
	bindMemoryBranchEvents,
	bindModelsFilteredEvents,
	bindModelsTopEvents,
	bindPolicyEvents,
	bindTabButtons,
	bindTopbarEvents,
} from "./dashboard/bindings.js";
import { createDashboardState, type DashboardTab, hydrateModelsState, syncDraftsFromEffective } from "./dashboard/state.js";
import { createToastController } from "./dashboard/toast.js";
import { renderExecutionBody, renderExecutionLogRow } from "./dashboard/views/execution.js";
import { renderBranchesList, renderMemoryTab } from "./dashboard/views/memory.js";
import { renderModelsList, renderModelsToolbarRow, renderModelsTop } from "./dashboard/views/models.js";
import { renderContextControlStrip, renderPolicyDrawer } from "./dashboard/views/policy.js";
import {
	renderResetConfirmBar,
	renderSessionsPopover,
	renderSidebarInner,
	renderTopbarInner,
	renderUpdateDrawer,
} from "./dashboard/views/topbar.js";
import { tickLiveIndicators } from "./shared/components.js";
import {
	applyHostTheme,
	attrEsc,
	captureFocusSnapshot,
	captureStreamScrolls,
	esc,
	restoreFocusSnapshot,
	restoreStreamScrolls,
} from "./shared/dom.js";
import { bindImeInput, createImeGuard } from "./shared/ime.js";
import { createLanguageSyncController } from "./shared/lang-sync.js";
import {
	applyRunStreamDeltaToRun,
	createLiveRunStreamController,
	createSmoothTextStreamer,
	shouldAcceptIncomingRunSnapshot,
} from "./shared/live-stream.js";

declare const __PI_PARTNER_VERSION__: string;

const BACKGROUND_SYNC_INTERVAL_MS = 4000;

const root = document.getElementById("app")!;
const app = new App({ name: "pi-partner-dashboard", version: __PI_PARTNER_VERSION__ });
const state = createDashboardState(__PI_PARTNER_VERSION__);
const toast = createToastController(() => state.lang);
const steerIme = createImeGuard();
const searchIme = createImeGuard();
const forkIme = createImeGuard();

let shellMounted = false;
let appConnected = false;
let slotTopbar!: HTMLElement;
let slotSidebar!: HTMLElement;
let slotChrome!: HTMLElement;
let tablistEl!: HTMLElement;
let panelLive!: HTMLElement;
let panelContext!: HTMLElement;
let slotMemoryBranches!: HTMLElement;
let branchesTitleEl!: HTMLElement;
let branchesCountEl!: HTMLElement;
let branchesDescEl!: HTMLElement;
let forkBranchForm!: HTMLFormElement;
let forkLabelInput!: HTMLInputElement;
let forkBranchSubmitBtn!: HTMLButtonElement;
let slotMemoryBranchesList!: HTMLElement;
let slotMemoryBody!: HTMLElement;
let panelModels!: HTMLElement;
let slotLiveBody!: HTMLElement;
let slotLiveComposer!: HTMLElement;
let deliveryGroupEl!: HTMLElement;
let modeSteerBtn!: HTMLButtonElement;
let modeFollowupBtn!: HTMLButtonElement;
let dashAbortBtn!: HTMLButtonElement;
let dashSteerForm!: HTMLFormElement;
let dashSteerInput!: HTMLInputElement;
let dashSteerSubmitBtn!: HTMLButtonElement;
let slotLiveLog!: HTMLElement;
let slotModelsTop!: HTMLElement;
let slotModelsSearchCard!: HTMLElement;
let modelsSummaryTitleEl!: HTMLElement;
let modelsEnabledChipEl!: HTMLElement;
let modelSearchInput!: HTMLInputElement;
let slotModelsToolbarRow!: HTMLElement;
let slotModelsList!: HTMLElement;

let lastAbortBtnKey = "";
let lastSteerSubmitKey = "";
let lastLiveLogKey = "";
let lastLiveBodyHtml = "";
let lastLiveStructureKey = "";
let lastTopbarHtml = "";
let lastSidebarHtml = "";
let lastChromeHtml = "";
let lastTabsHtml = "";
let lastStreamRunId: string | undefined;
let lastModelsTitleLang = "";
let lastBranchesHeadLang = "";
let lastForkSubmitKey = "";

function hasRunningRun(): boolean {
	return state.activeRun?.status === "running" || state.runs.some((r) => r.status === "running");
}

function captureDashboardFocus() {
	return captureFocusSnapshot(root, (el) => {
		if (el.dataset.sessionId) return `[data-session-id="${attrEsc(el.dataset.sessionId)}"]`;
		if (el.dataset.selectRunId) return `[data-select-run-id="${attrEsc(el.dataset.selectRunId)}"]`;
		if (el.dataset.diffRunId && el.dataset.diffPath) {
			return `[data-diff-run-id="${attrEsc(el.dataset.diffRunId)}"][data-diff-path="${attrEsc(el.dataset.diffPath)}"]`;
		}
		if (el.dataset.worktreeMode) return `#worktree-mode-seg [data-worktree-mode="${attrEsc(el.dataset.worktreeMode)}"]`;
		if (el.dataset.switchBranchId) return `[data-switch-branch-id="${attrEsc(el.dataset.switchBranchId)}"]`;
		if (el.dataset.deleteBranchId) return `[data-delete-branch-id="${attrEsc(el.dataset.deleteBranchId)}"]`;
		if (el.dataset.modelKey) return `.model-toggle-input[data-model-key="${attrEsc(el.dataset.modelKey)}"]`;
		if (el.dataset.setDefaultProvider && el.dataset.setDefaultModel) {
			return `.set-default-row-btn[data-set-default-provider="${attrEsc(el.dataset.setDefaultProvider)}"][data-set-default-model="${attrEsc(el.dataset.setDefaultModel)}"]`;
		}
		if (el.dataset.provider) {
			const cls = el.classList.contains("provider-enable-btn") ? "provider-enable-btn" : "provider-disable-btn";
			return `.${cls}[data-provider="${attrEsc(el.dataset.provider)}"]`;
		}
		if (el.dataset.defaultThinking) return `#default-thinking-seg [data-default-thinking="${attrEsc(el.dataset.defaultThinking)}"]`;
		if (el.dataset.sessionThinking) return `#session-thinking-seg [data-session-thinking="${attrEsc(el.dataset.sessionThinking)}"]`;
		return undefined;
	});
}

const langSync = createLanguageSyncController({
	client: app,
	getLang: () => state.lang,
	setLocalLang: (next) => {
		state.lang = next;
		render();
		if (toast.hasError()) toast.render();
	},
});

function setLanguage(next: Lang) {
	langSync.selectLanguage(next);
}

const textStreamer = createSmoothTextStreamer({
	getRoot: () => slotLiveBody,
	getOutputPreId: () => "run-output-pre",
	getLang: () => state.lang,
});

const liveStream = createLiveRunStreamController({
	app,
	getTarget: () => {
		const run = state.activeRun;
		if (!run || run.status !== "running") return null;
		return {
			conversationId: state.selectedCid ?? run.conversationId,
			runId: run.runId,
			run,
			includeRuns: true,
		};
	},
	onDelta: (delta) => {
		const run = state.activeRun;
		if (!run || run.runId !== delta.runId) return false;
		const applied = applyRunStreamDeltaToRun(run, delta);
		if (!applied) return false;
		if (applied.thinking) textStreamer.enqueueThinking(applied.thinking);
		if (applied.output) textStreamer.enqueueOutput(applied.output.append);
		return true;
	},
	onSnapshot: (nextRun, runs) => {
		if (state.selectedRunId && nextRun.runId !== state.selectedRunId) return;
		if (runs) state.runs = runs;
		if (!shouldAcceptIncomingRunSnapshot(state.activeRun, nextRun)) return;
		if (state.activeRun?.runId !== nextRun.runId) {
			state.taskPanelOpen = false;
		}
		state.activeRun = nextRun;
		state.liveSnapshotRev += 1;
		state.selectedRunId = nextRun.runId;
		if (
			nextRun.contextUsage &&
			(!state.contextUsage || nextRun.contextUsage.updatedAt >= state.contextUsage.updatedAt)
		) {
			state.contextUsage = nextRun.contextUsage;
		}
		render();
	},
	onTerminal: () => {
		void actions.refreshAll().catch(() => {});
	},
});

function syncLiveStream() {
	if (!appConnected) return;
	const run = state.activeRun;
	if (run && run.status === "running") {
		if (lastStreamRunId !== run.runId) {
			lastStreamRunId = run.runId;
			liveStream.restart();
		} else {
			liveStream.ensureRunning();
		}
	} else {
		lastStreamRunId = undefined;
		liveStream.stop();
	}
}

const actions = createDashboardActions({
	app,
	state,
	render,
	toast,
	langSync,
	onRunTargetChanged: syncLiveStream,
});

function renderTabsHtml(): string {
	const pendingCount = state.inspectData?.pendingPreview.length ?? 0;
	return `
		<button type="button" role="tab" aria-selected="${state.tab === "live"}" tabindex="${state.tab === "live" ? "0" : "-1"}" aria-controls="panel-live" id="tab-live" class="tab-btn ${state.tab === "live" ? "active" : ""}">
			<span>${esc(t(state.lang, "tabs.live"))}</span>
			${hasRunningRun() ? `<span class="tab-dot" aria-hidden="true"></span>` : ""}
		</button>
		<button type="button" role="tab" aria-selected="${state.tab === "context"}" tabindex="${state.tab === "context" ? "0" : "-1"}" aria-controls="panel-context" id="tab-context" class="tab-btn ${state.tab === "context" ? "active" : ""}">
			<span>${esc(t(state.lang, "tabs.context"))}</span>
			${pendingCount > 0 ? `<span class="tab-count num">${pendingCount}</span>` : ""}
		</button>
		<button type="button" role="tab" aria-selected="${state.tab === "models"}" tabindex="${state.tab === "models" ? "0" : "-1"}" aria-controls="panel-models" id="tab-models" class="tab-btn ${state.tab === "models" ? "active" : ""}">
			<span>${esc(t(state.lang, "tabs.models"))}</span>
			${state.totalCount > 0 ? `<span class="tab-count num">${state.enabledCount}/${state.totalCount}</span>` : ""}
		</button>
	`;
}

function renderModelsFiltered(): void {
	const focusSnap = captureDashboardFocus();
	slotModelsToolbarRow.innerHTML = renderModelsToolbarRow(state);
	slotModelsList.innerHTML = renderModelsList(state);
	bindModelsFilteredEvents({ state, render, actions, setLanguage });
	restoreFocusSnapshot(root, focusSnap);
}

function mountShell(): void {
	if (shellMounted) return;
	shellMounted = true;

	root.innerHTML = `
		<div class="shell">
			<header class="topbar" id="slot-topbar"></header>
			<div class="workbench">
				<aside class="sidebar" id="slot-sidebar"></aside>
				<main class="main-col">
					<div class="main-inner">
						<div id="slot-chrome" class="chrome-slot"></div>
						<nav class="tabs-nav" id="dashboard-tablist" role="tablist"></nav>
						<div id="panel-live" role="tabpanel" aria-labelledby="tab-live" class="tab-panel">
							<div id="slot-live-body" class="tab-panel"></div>
							<section id="slot-live-composer" class="composer-box" hidden>
								<div class="composer-top">
									<div class="segmented" role="group" id="dash-delivery-group">
										<button type="button" id="mode-steer-btn" class="seg-btn"></button>
										<button type="button" id="mode-followup-btn" class="seg-btn"></button>
									</div>
									<button type="button" id="dash-abort-btn" class="btn btn-xs btn-danger" hidden></button>
								</div>
								<form id="dash-steer-form" class="composer-form-row">
									<input id="dash-steer-input" class="composer-input" type="text" />
									<button type="submit" id="dash-steer-submit" class="btn btn-primary btn-sm"></button>
								</form>
								<div id="slot-live-log" class="log-row" hidden></div>
							</section>
						</div>
						<div id="panel-context" role="tabpanel" aria-labelledby="tab-context" class="tab-panel" hidden>
							<section id="slot-memory-branches" class="surface-card" hidden>
								<div class="section-head">
									<h2 class="section-title" id="branches-title"></h2>
									<span class="tab-count num" id="branches-count"></span>
								</div>
								<p class="inline-drawer-desc" id="branches-desc"></p>
								<form id="fork-branch-form" class="fork-form-row">
									<input id="fork-label-input" class="composer-input" type="text" />
									<button type="submit" id="fork-branch-submit" class="btn btn-sm btn-primary"></button>
								</form>
								<div id="slot-memory-branches-list" class="branch-list"></div>
							</section>
							<div id="slot-memory-body" class="tab-panel"></div>
						</div>
						<div id="panel-models" role="tabpanel" aria-labelledby="tab-models" class="tab-panel" hidden>
							<div id="slot-models-top" class="tab-panel"></div>
							<section id="slot-models-search-card" class="surface-card" hidden>
								<div class="section-head">
									<h2 class="section-title" id="models-summary-title"></h2>
									<span class="meta-chip num" id="models-enabled-chip"></span>
								</div>
								<div class="model-toolbar">
									<div class="model-search-wrap">
										${icons.search()}
										<input id="model-search-input" class="model-search-input" type="search" />
									</div>
									<div id="slot-models-toolbar-row" class="model-toolbar-row"></div>
								</div>
							</section>
							<div id="slot-models-list" class="tab-panel"></div>
						</div>
					</div>
				</main>
			</div>
		</div>
	`;

	slotTopbar = document.getElementById("slot-topbar")!;
	slotSidebar = document.getElementById("slot-sidebar")!;
	slotChrome = document.getElementById("slot-chrome")!;
	tablistEl = document.getElementById("dashboard-tablist")!;
	panelLive = document.getElementById("panel-live")!;
	panelContext = document.getElementById("panel-context")!;
	slotMemoryBranches = document.getElementById("slot-memory-branches")!;
	branchesTitleEl = document.getElementById("branches-title")!;
	branchesCountEl = document.getElementById("branches-count")!;
	branchesDescEl = document.getElementById("branches-desc")!;
	forkBranchForm = document.getElementById("fork-branch-form") as HTMLFormElement;
	forkLabelInput = document.getElementById("fork-label-input") as HTMLInputElement;
	forkBranchSubmitBtn = document.getElementById("fork-branch-submit") as HTMLButtonElement;
	slotMemoryBranchesList = document.getElementById("slot-memory-branches-list")!;
	slotMemoryBody = document.getElementById("slot-memory-body")!;
	panelModels = document.getElementById("panel-models")!;
	slotLiveBody = document.getElementById("slot-live-body")!;
	slotLiveComposer = document.getElementById("slot-live-composer")!;
	deliveryGroupEl = document.getElementById("dash-delivery-group")!;
	modeSteerBtn = document.getElementById("mode-steer-btn") as HTMLButtonElement;
	modeFollowupBtn = document.getElementById("mode-followup-btn") as HTMLButtonElement;
	dashAbortBtn = document.getElementById("dash-abort-btn") as HTMLButtonElement;
	dashSteerForm = document.getElementById("dash-steer-form") as HTMLFormElement;
	dashSteerInput = document.getElementById("dash-steer-input") as HTMLInputElement;
	dashSteerSubmitBtn = document.getElementById("dash-steer-submit") as HTMLButtonElement;
	slotLiveLog = document.getElementById("slot-live-log")!;
	slotModelsTop = document.getElementById("slot-models-top")!;
	slotModelsSearchCard = document.getElementById("slot-models-search-card")!;
	modelsSummaryTitleEl = document.getElementById("models-summary-title")!;
	modelsEnabledChipEl = document.getElementById("models-enabled-chip")!;
	modelSearchInput = document.getElementById("model-search-input") as HTMLInputElement;
	slotModelsToolbarRow = document.getElementById("slot-models-toolbar-row")!;
	slotModelsList = document.getElementById("slot-models-list")!;

	modeSteerBtn.addEventListener("click", () => {
		state.deliveryDraft = "steer";
		render();
	});
	modeFollowupBtn.addEventListener("click", () => {
		state.deliveryDraft = "followUp";
		render();
	});
	dashAbortBtn.addEventListener("click", () => {
		void actions.abortRun();
	});

	dashSteerSubmitBtn.addEventListener("pointerdown", () => steerIme.onPointerSubmitIntent());
	dashSteerSubmitBtn.addEventListener("mousedown", () => steerIme.onPointerSubmitIntent());

	bindImeInput({
		input: dashSteerInput,
		guard: steerIme,
		onValueChange: (val) => {
			state.steerDraft = val;
		},
	});

	dashSteerForm.addEventListener("submit", (e) => {
		e.preventDefault();
		if (steerIme.shouldBlockFormSubmit() || state.busyAction === "steer") return;
		state.steerDraft = dashSteerInput.value;
		void actions.sendSteer();
	});

	forkBranchSubmitBtn.addEventListener("pointerdown", () => forkIme.onPointerSubmitIntent());
	forkBranchSubmitBtn.addEventListener("mousedown", () => forkIme.onPointerSubmitIntent());

	bindImeInput({
		input: forkLabelInput,
		guard: forkIme,
		onValueChange: (val) => {
			state.forkLabelDraft = val;
		},
	});

	forkBranchForm.addEventListener("submit", (e) => {
		e.preventDefault();
		if (forkIme.shouldBlockFormSubmit() || state.busyAction === "fork") return;
		state.forkLabelDraft = forkLabelInput.value;
		void actions.createFork(state.forkLabelDraft);
	});

	bindImeInput({
		input: modelSearchInput,
		guard: searchIme,
		blockEnter: false,
		onValueChange: (val) => {
			state.modelSearch = val;
			renderModelsFiltered();
		},
	});

	const tabOrder: DashboardTab[] = ["live", "context", "models"];
	tablistEl.addEventListener("keydown", (e) => {
		const idx = tabOrder.indexOf(state.tab);
		let nextIdx = -1;
		if (e.key === "ArrowRight") nextIdx = (idx + 1) % tabOrder.length;
		else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + tabOrder.length) % tabOrder.length;
		else if (e.key === "Home") nextIdx = 0;
		else if (e.key === "End") nextIdx = tabOrder.length - 1;
		if (nextIdx >= 0) {
			e.preventDefault();
			void actions.activateTab(tabOrder[nextIdx], true);
		}
	});
}

function syncComposer(): void {
	const r = state.activeRun;
	slotLiveComposer.hidden = !r;
	if (!r) return;

	const deliveryAria = t(state.lang, "steer.deliveryAriaLabel");
	if (deliveryGroupEl.getAttribute("aria-label") !== deliveryAria) {
		deliveryGroupEl.setAttribute("aria-label", deliveryAria);
	}

	const isSteer = state.deliveryDraft === "steer";
	modeSteerBtn.classList.toggle("active", isSteer);
	modeSteerBtn.setAttribute("aria-pressed", String(isSteer));
	const steerLabel = t(state.lang, "steer.steer");
	if (modeSteerBtn.textContent !== steerLabel) modeSteerBtn.textContent = steerLabel;

	const isFollowUp = state.deliveryDraft === "followUp";
	modeFollowupBtn.classList.toggle("active", isFollowUp);
	modeFollowupBtn.setAttribute("aria-pressed", String(isFollowUp));
	const followLabel = t(state.lang, "steer.followUp");
	if (modeFollowupBtn.textContent !== followLabel) modeFollowupBtn.textContent = followLabel;

	const showAbort = r.status === "running";
	dashAbortBtn.hidden = !showAbort;
	if (showAbort) {
		const abortBusy = state.busyAction === "abort";
		if (dashAbortBtn.disabled !== abortBusy) dashAbortBtn.disabled = abortBusy;
		const abortKey = `${state.lang}:${abortBusy}`;
		if (lastAbortBtnKey !== abortKey) {
			lastAbortBtnKey = abortKey;
			dashAbortBtn.innerHTML = `${icons.stop()}<span>${esc(t(state.lang, abortBusy ? "steer.aborting" : "steer.abort"))}</span>`;
		}
	}

	const inputAria = t(state.lang, "steer.inputAriaLabel");
	if (dashSteerInput.getAttribute("aria-label") !== inputAria) {
		dashSteerInput.setAttribute("aria-label", inputAria);
	}
	const placeholder = t(state.lang, "steer.placeholder");
	if (dashSteerInput.placeholder !== placeholder) {
		dashSteerInput.placeholder = placeholder;
	}
	const steerBusy = state.busyAction === "steer";
	if (dashSteerInput.disabled !== steerBusy) {
		dashSteerInput.disabled = steerBusy;
	}
	if (!steerIme.isComposing && dashSteerInput.value !== state.steerDraft) {
		dashSteerInput.value = state.steerDraft;
	}

	if (dashSteerSubmitBtn.disabled !== steerBusy) {
		dashSteerSubmitBtn.disabled = steerBusy;
	}
	const submitKey = `${state.lang}:${steerBusy}`;
	if (lastSteerSubmitKey !== submitKey) {
		lastSteerSubmitKey = submitKey;
		dashSteerSubmitBtn.innerHTML = `${icons.send()}<span>${esc(t(state.lang, steerBusy ? "steer.sending" : "steer.send"))}</span>`;
	}

	slotLiveLog.hidden = !r.logPath;
	if (r.logPath) {
		const logKey = `${state.lang}:${r.logPath}:${state.copiedKey === "log"}`;
		if (lastLiveLogKey !== logKey) {
			lastLiveLogKey = logKey;
			slotLiveLog.innerHTML = renderExecutionLogRow(r.logPath, state.copiedKey === "log", state.lang);
			bindExecutionLogEvents({ state, render, actions, setLanguage });
		}
	}
}

function syncMemoryBranchesCard(): void {
	const showCard = Boolean(state.selectedCid && state.inspectData && state.branches.length > 0);
	slotMemoryBranches.hidden = !showCard;
	if (!showCard) return;

	if (lastBranchesHeadLang !== state.lang) {
		lastBranchesHeadLang = state.lang;
		branchesTitleEl.innerHTML = `${icons.gitBranch()}<span>${esc(t(state.lang, "memory.branchesTitle"))}</span>`;
		branchesDescEl.textContent = t(state.lang, "memory.branchesDesc");
	}
	const countStr = String(state.branches.length);
	if (branchesCountEl.textContent !== countStr) branchesCountEl.textContent = countStr;

	const placeholder = t(state.lang, "memory.forkPlaceholder");
	if (forkLabelInput.placeholder !== placeholder) forkLabelInput.placeholder = placeholder;

	const forkBusy = state.busyAction === "fork";
	if (forkLabelInput.disabled !== forkBusy) forkLabelInput.disabled = forkBusy;
	if (!forkIme.isComposing && forkLabelInput.value !== state.forkLabelDraft) {
		forkLabelInput.value = state.forkLabelDraft;
	}
	if (forkBranchSubmitBtn.disabled !== forkBusy) forkBranchSubmitBtn.disabled = forkBusy;

	const submitKey = `${state.lang}:${forkBusy}`;
	if (lastForkSubmitKey !== submitKey) {
		lastForkSubmitKey = submitKey;
		forkBranchSubmitBtn.innerHTML = `${icons.gitBranch()}<span>${esc(t(state.lang, forkBusy ? "memory.forkCreating" : "memory.forkCreate"))}</span>`;
	}
}

function syncModelsSearchCard(): void {
	const showSearch = state.allModels.length > 0;
	slotModelsSearchCard.hidden = !showSearch;
	if (!showSearch) return;

	if (lastModelsTitleLang !== state.lang) {
		lastModelsTitleLang = state.lang;
		modelsSummaryTitleEl.innerHTML = `${icons.sliders()}<span>${esc(t(state.lang, "models.summaryTitle"))}</span>`;
	}
	const chipText = t(state.lang, "models.enabledCount", {
		enabled: state.enabledCount,
		total: state.totalCount,
	});
	if (modelsEnabledChipEl.textContent !== chipText) {
		modelsEnabledChipEl.textContent = chipText;
	}

	const searchAria = t(state.lang, "models.searchAriaLabel");
	if (modelSearchInput.getAttribute("aria-label") !== searchAria) {
		modelSearchInput.setAttribute("aria-label", searchAria);
	}
	const searchPlaceholder = t(state.lang, "models.searchPlaceholder");
	if (modelSearchInput.placeholder !== searchPlaceholder) {
		modelSearchInput.placeholder = searchPlaceholder;
	}
	if (!searchIme.isComposing && modelSearchInput.value !== state.modelSearch) {
		modelSearchInput.value = state.modelSearch;
	}
}

function computeLiveStructureKey(): string {
	const r = state.activeRun;
	if (!r) return "";
	return JSON.stringify([
		state.lang,
		r.runId,
		r.status,
		r.structureRev ?? -1,
		state.liveSnapshotRev,
		state.copiedKey,
		state.filesListOpen,
		[...state.openDiffFiles].sort(),
		[...state.loadingDiffFiles].sort(),
		Object.keys(state.diffCache[r.runId] ?? {}).sort(),
		state.loadingFullOutputRunId,
		state.fullOutputByRun[r.runId] !== undefined,
		state.busyAction,
		r.diffSummary?.filesCount ?? 0,
		r.modifiedFiles.length,
		state.runs.map((item) => `${item.runId}:${item.status}`).join(","),
	]);
}

function render() {
	mountShell();
	applyDocumentLang(state.lang, "page.dashboardTitle");
	syncDraftsFromEffective(state);

	const focusSnap = captureDashboardFocus();
	const streamScrollSnap = captureStreamScrolls(slotLiveBody, "run-output-pre");
	const prevScrollY = window.scrollY;

	const nextTopbarHtml = renderTopbarInner(state);
	const topbarChanged = nextTopbarHtml !== lastTopbarHtml;
	if (topbarChanged) {
		slotTopbar.innerHTML = nextTopbarHtml;
		lastTopbarHtml = nextTopbarHtml;
	}

	const sidebarAria = t(state.lang, "sessions.title");
	if (slotSidebar.getAttribute("aria-label") !== sidebarAria) {
		slotSidebar.setAttribute("aria-label", sidebarAria);
	}
	const nextSidebarHtml = renderSidebarInner(state);
	const sidebarChanged = nextSidebarHtml !== lastSidebarHtml;
	if (sidebarChanged) {
		slotSidebar.innerHTML = nextSidebarHtml;
		lastSidebarHtml = nextSidebarHtml;
	}

	const nextChromeHtml = [
		renderSessionsPopover(state),
		renderUpdateDrawer(state),
		renderResetConfirmBar(state),
		renderContextControlStrip(state),
		renderPolicyDrawer(state),
	].join("");
	const chromeChanged = nextChromeHtml !== lastChromeHtml;
	if (chromeChanged) {
		slotChrome.innerHTML = nextChromeHtml;
		lastChromeHtml = nextChromeHtml;
	}

	const tabsAria = t(state.lang, "tabs.ariaLabel");
	if (tablistEl.getAttribute("aria-label") !== tabsAria) {
		tablistEl.setAttribute("aria-label", tabsAria);
	}
	const nextTabsHtml = renderTabsHtml();
	const tabsChanged = nextTabsHtml !== lastTabsHtml;
	if (tabsChanged) {
		tablistEl.innerHTML = nextTabsHtml;
		lastTabsHtml = nextTabsHtml;
	}

	panelLive.hidden = state.tab !== "live";
	panelContext.hidden = state.tab !== "context";
	panelModels.hidden = state.tab !== "models";

	const bindDeps = { state, render, actions, setLanguage };
	if (topbarChanged || sidebarChanged || chromeChanged) {
		bindTopbarEvents(bindDeps);
	}
	if (chromeChanged) {
		bindPolicyEvents(bindDeps);
	}
	if (tabsChanged) {
		bindTabButtons(bindDeps);
	}

	let liveBodyUpdated = false;
	if (state.tab === "live") {
		const useStructureKey = Boolean(
			state.activeRun?.status === "running" && typeof state.activeRun.structureRev === "number",
		);
		const nextStructureKey = useStructureKey ? computeLiveStructureKey() : "";
		if (!useStructureKey || nextStructureKey !== lastLiveStructureKey) {
			const nextLiveHtml = renderExecutionBody(state);
			if (useStructureKey || nextLiveHtml !== lastLiveBodyHtml) {
				textStreamer.clear();
				slotLiveBody.innerHTML = nextLiveHtml;
				lastLiveBodyHtml = nextLiveHtml;
				lastLiveStructureKey = nextStructureKey;
				liveBodyUpdated = true;
				bindExecutionBodyEvents(bindDeps);
			}
		}
		syncComposer();
	} else if (state.tab === "context") {
		syncMemoryBranchesCard();
		slotMemoryBranchesList.innerHTML = renderBranchesList(state);
		slotMemoryBody.innerHTML = renderMemoryTab(state);
		bindMemoryBranchEvents(bindDeps);
	} else {
		slotModelsTop.innerHTML = renderModelsTop(state);
		syncModelsSearchCard();
		slotModelsToolbarRow.innerHTML = renderModelsToolbarRow(state);
		slotModelsList.innerHTML = renderModelsList(state);
		bindModelsTopEvents(bindDeps);
		bindModelsFilteredEvents(bindDeps);
	}

	restoreFocusSnapshot(root, focusSnap, state.pendingFocusSelector);
	state.pendingFocusSelector = null;

	if (liveBodyUpdated) {
		restoreStreamScrolls(slotLiveBody, "run-output-pre", streamScrollSnap, state.activeRun?.status === "running");
	}
	if (state.tab === "models" && prevScrollY > 0) {
		window.scrollTo(0, prevScrollY);
	}
	syncLiveStream();
}

app.onhostcontextchanged = applyHostTheme;
app.ontoolresult = (result) => {
	if (!result.structuredContent) return;
	const sc = result.structuredContent as Record<string, unknown>;
	const prevRunId = state.activeRun?.runId;
	const prevCid = state.selectedCid;

	if (typeof sc.version === "string") state.runningVersion = sc.version;
	if ("sessions" in sc) {
		state.sessions = sc.sessions as SessionSummary[];
		if (!state.selectedCid && state.sessions[0]) state.selectedCid = state.sessions[0].conversationId;
	}
	if ("models" in sc) hydrateModelsState(state, sc);
	if ("runs" in sc && Array.isArray(sc.runs)) {
		state.runs = sc.runs as RunState[];
	}
	if ("branches" in sc && Array.isArray(sc.branches)) {
		state.branches = sc.branches as SessionBranchMeta[];
	}
	if (typeof sc.activeBranchId === "string") {
		state.activeBranchId = sc.activeBranchId;
	}
	if (typeof sc.worktreeMode === "string") {
		state.worktreeMode = sc.worktreeMode as WorktreeMode;
	}
	if ("worktrees" in sc && Array.isArray(sc.worktrees)) {
		state.worktrees = sc.worktrees as WorktreeRecord[];
	}
	if ("contextUsage" in sc && sc.contextUsage) {
		state.contextUsage = sc.contextUsage as ContextUsageSnapshot;
	}
	if ("active" in sc && sc.active) {
		const incomingRun = sc.active as RunState;
		const isNewRunning = incomingRun.status === "running" && incomingRun.runId !== prevRunId;
		if (shouldAcceptIncomingRunSnapshot(state.activeRun, incomingRun)) {
			state.activeRun = incomingRun;
			state.liveSnapshotRev += 1;
		}
		state.selectedRunId = incomingRun.runId;
		state.selectedCid = incomingRun.conversationId;
		if (incomingRun.contextUsage && !sc.contextUsage) {
			state.contextUsage = incomingRun.contextUsage;
		}
		if (isNewRunning || (!state.initialLoaded && incomingRun.status === "running")) {
			state.tab = "live";
			state.taskPanelOpen = false;
			state.openToolIds.clear();
			state.openThinkingIds.clear();
			state.closedThinkingIds.clear();
			state.filesListOpen = false;
		}
	}
	if (state.selectedCid && state.selectedCid !== prevCid) {
		state.inspectData = undefined;
		state.sessionModelDirty = false;
		state.confirmReset = false;
		void actions.loadInspect().then(() => render()).catch(() => {});
	}
	state.initialLoaded = true;
	render();
};

void (async () => {
	toast.ensureHost();
	document.addEventListener("keydown", (e) => {
		if (e.key !== "Escape") return;
		if (
			steerIme.shouldBlockEscape(e) ||
			searchIme.shouldBlockEscape(e) ||
			forkIme.shouldBlockEscape(e) ||
			e.isComposing ||
			e.keyCode === 229
		) {
			return;
		}
		let changed = false;
		if (state.confirmReset) {
			state.confirmReset = false;
			state.pendingFocusSelector = "#more-menu-btn";
			changed = true;
		}
		if (state.moreMenuOpen) {
			state.moreMenuOpen = false;
			changed = true;
		}
		if (state.sessionsPopoverOpen) {
			state.sessionsPopoverOpen = false;
			changed = true;
		}
		if (state.policyDrawerOpen) {
			state.policyDrawerOpen = false;
			changed = true;
		}
		if (changed) {
			e.preventDefault();
			render();
		}
	});
	document.addEventListener("click", (e) => {
		if (!state.moreMenuOpen) return;
		const target = e.target as HTMLElement | null;
		if (!target?.closest(".more-wrap")) {
			state.moreMenuOpen = false;
			render();
		}
	});
	document.addEventListener("visibilitychange", () => {
		if (document.visibilityState === "visible" && state.initialLoaded) {
			void langSync.syncFromServer();
			void actions.refreshCurrent();
		}
	});

	mountShell();
	render();
	await app.connect();
	appConnected = true;
	applyHostTheme(app.getHostContext());
	await langSync.onConnected();
	try {
		await actions.refreshAll();
	} catch (err) {
		state.initialLoaded = true;
		toast.show("err", t(state.lang, "toast.error", { message: err instanceof Error ? err.message : String(err) }));
	}
	syncLiveStream();
	void actions.checkUpdate(false, true);
	window.setInterval(() => {
		if (!hasRunningRun()) return;
		if (state.activeRun?.status === "running") {
			if (state.tab === "context") {
				void actions.loadInspect().then(() => render()).catch(() => {});
			}
			return;
		}
		void actions.refreshCurrent({ skipInspect: state.tab !== "context" });
	}, BACKGROUND_SYNC_INTERVAL_MS);
	window.setInterval(() => {
		if (hasRunningRun() && state.activeRun?.status === "running") {
			tickLiveIndicators(root, state.activeRun, state.lang);
		}
	}, 1000);
})();
