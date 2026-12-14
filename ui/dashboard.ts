import { App } from "@modelcontextprotocol/ext-apps";
import type { RunState, SessionSummary } from "../src/types.js";
import { applyDocumentLang, formatDuration, saveLang, t, type Lang } from "./i18n.js";
import { icons } from "./icons.js";
import { createDashboardActions } from "./dashboard/actions.js";
import {
	bindExecutionBodyEvents,
	bindExecutionLogEvents,
	bindModelsFilteredEvents,
	bindModelsTopEvents,
	bindPolicyEvents,
	bindTabButtons,
	bindTopbarEvents,
} from "./dashboard/bindings.js";
import { createDashboardState, type DashboardTab, hydrateModelsState, syncDraftsFromEffective } from "./dashboard/state.js";
import { createToastController } from "./dashboard/toast.js";
import { renderExecutionBody, renderExecutionLogRow } from "./dashboard/views/execution.js";
import { renderMemoryTab } from "./dashboard/views/memory.js";
import { renderModelsList, renderModelsToolbarRow, renderModelsTop } from "./dashboard/views/models.js";
import { renderContextControlStrip, renderPolicyDrawer } from "./dashboard/views/policy.js";
import {
	renderResetConfirmBar,
	renderSessionsPopover,
	renderSidebarInner,
	renderTopbarInner,
	renderUpdateDrawer,
} from "./dashboard/views/topbar.js";
import { applyHostTheme, attrEsc, captureFocusSnapshot, esc, restoreFocusSnapshot } from "./shared/dom.js";
import { bindImeInput, createImeGuard } from "./shared/ime.js";

declare const __PI_PARTNER_VERSION__: string;

const root = document.getElementById("app")!;
const app = new App({ name: "pi-partner-dashboard", version: __PI_PARTNER_VERSION__ });
const state = createDashboardState(__PI_PARTNER_VERSION__);
const toast = createToastController(() => state.lang);
const steerIme = createImeGuard();
const searchIme = createImeGuard();

let shellMounted = false;
let slotTopbar!: HTMLElement;
let slotSidebar!: HTMLElement;
let slotChrome!: HTMLElement;
let tablistEl!: HTMLElement;
let panelLive!: HTMLElement;
let panelContext!: HTMLElement;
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
let lastModelsTitleLang = "";

function captureDashboardFocus() {
	return captureFocusSnapshot(root, (el) => {
		if (el.dataset.sessionId) return `[data-session-id="${attrEsc(el.dataset.sessionId)}"]`;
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

function setLanguage(next: Lang) {
	if (state.lang === next) return;
	state.lang = next;
	saveLang(next);
	render();
	if (toast.hasError()) toast.render();
}

const actions = createDashboardActions({ app, state, render, toast });

function renderTabsHtml(): string {
	const pendingCount = state.inspectData?.pendingPreview.length ?? 0;
	return `
		<button type="button" role="tab" aria-selected="${state.tab === "live"}" tabindex="${state.tab === "live" ? "0" : "-1"}" aria-controls="panel-live" id="tab-live" class="tab-btn ${state.tab === "live" ? "active" : ""}">
			<span>${esc(t(state.lang, "tabs.live"))}</span>
			${state.activeRun?.status === "running" ? `<span class="tab-dot" aria-hidden="true"></span>` : ""}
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
						<div id="panel-context" role="tabpanel" aria-labelledby="tab-context" class="tab-panel" hidden></div>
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

function render() {
	mountShell();
	applyDocumentLang(state.lang, "page.dashboardTitle");
	syncDraftsFromEffective(state);

	const focusSnap = captureDashboardFocus();
	const prevOutputScroll = document.getElementById("run-output-pre")?.scrollTop ?? null;
	const prevScrollY = window.scrollY;

	slotTopbar.innerHTML = renderTopbarInner(state);
	const sidebarAria = t(state.lang, "sessions.title");
	if (slotSidebar.getAttribute("aria-label") !== sidebarAria) {
		slotSidebar.setAttribute("aria-label", sidebarAria);
	}
	slotSidebar.innerHTML = renderSidebarInner(state);
	slotChrome.innerHTML = [
		renderSessionsPopover(state),
		renderUpdateDrawer(state),
		renderResetConfirmBar(state),
		renderContextControlStrip(state),
		renderPolicyDrawer(state),
	].join("");

	const tabsAria = t(state.lang, "tabs.ariaLabel");
	if (tablistEl.getAttribute("aria-label") !== tabsAria) {
		tablistEl.setAttribute("aria-label", tabsAria);
	}
	tablistEl.innerHTML = renderTabsHtml();

	panelLive.hidden = state.tab !== "live";
	panelContext.hidden = state.tab !== "context";
	panelModels.hidden = state.tab !== "models";

	const bindDeps = { state, render, actions, setLanguage };
	bindTopbarEvents(bindDeps);
	bindPolicyEvents(bindDeps);
	bindTabButtons(bindDeps);

	if (state.tab === "live") {
		slotLiveBody.innerHTML = renderExecutionBody(state);
		syncComposer();
		bindExecutionBodyEvents(bindDeps);
	} else if (state.tab === "context") {
		panelContext.innerHTML = renderMemoryTab(state);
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

	if (prevOutputScroll !== null) {
		const nextPre = document.getElementById("run-output-pre");
		if (nextPre) nextPre.scrollTop = prevOutputScroll;
	}
	if (state.tab === "models" && prevScrollY > 0) {
		window.scrollTo(0, prevScrollY);
	}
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
	if ("active" in sc && sc.active) {
		const incomingRun = sc.active as RunState;
		const isNewRunning = incomingRun.status === "running" && incomingRun.runId !== prevRunId;
		state.activeRun = incomingRun;
		state.selectedCid = incomingRun.conversationId;
		if (isNewRunning || (!state.initialLoaded && incomingRun.status === "running")) {
			state.tab = "live";
			state.openToolIds.clear();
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
		if (steerIme.shouldBlockEscape(e) || searchIme.shouldBlockEscape(e) || e.isComposing || e.keyCode === 229) {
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
			void actions.refreshCurrent();
		}
	});

	mountShell();
	render();
	await app.connect();
	applyHostTheme(app.getHostContext());
	try {
		await actions.refreshAll();
	} catch (err) {
		state.initialLoaded = true;
		toast.show("err", t(state.lang, "toast.error", { message: err instanceof Error ? err.message : String(err) }));
	}
	void actions.checkUpdate(false, true);
	window.setInterval(() => {
		if (state.activeRun?.status === "running") void actions.refreshCurrent();
	}, 2000);
	window.setInterval(() => {
		if (state.activeRun?.status === "running") {
			const nextDuration = formatDuration(state.activeRun.startedAt, state.activeRun.endedAt, state.lang);
			document.querySelectorAll(".live-duration").forEach((el) => {
				el.textContent = nextDuration;
			});
		}
	}, 1000);
})();
