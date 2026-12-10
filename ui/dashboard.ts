import { App } from "@modelcontextprotocol/ext-apps";
import type { RunState, SessionSummary } from "../src/types.js";
import { applyDocumentLang, formatDuration, saveLang, t, type Lang } from "./i18n.js";
import { createDashboardActions } from "./dashboard/actions.js";
import { bindDashboardEvents } from "./dashboard/bindings.js";
import { createDashboardState, hydrateModelsState, syncDraftsFromEffective } from "./dashboard/state.js";
import { createToastController } from "./dashboard/toast.js";
import { renderExecutionTab } from "./dashboard/views/execution.js";
import { renderMemoryTab } from "./dashboard/views/memory.js";
import { renderModelsTab } from "./dashboard/views/models.js";
import { renderContextControlStrip, renderPolicyDrawer } from "./dashboard/views/policy.js";
import { renderResetConfirmBar, renderSessionsPopover, renderSidebar, renderTopbar, renderUpdateDrawer } from "./dashboard/views/topbar.js";
import { applyHostTheme, attrEsc, captureFocusSnapshot, esc, restoreFocusSnapshot } from "./shared/dom.js";

declare const __PI_PARTNER_VERSION__: string;

const root = document.getElementById("app")!;
const app = new App({ name: "pi-partner-dashboard", version: __PI_PARTNER_VERSION__ });
const state = createDashboardState(__PI_PARTNER_VERSION__);
const toast = createToastController(() => state.lang);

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

function render() {
	applyDocumentLang(state.lang, "page.dashboardTitle");
	syncDraftsFromEffective(state);

	const focusSnap = captureDashboardFocus();
	const prevOutputScroll = document.getElementById("run-output-pre")?.scrollTop ?? null;
	const prevScrollY = window.scrollY;
	const pendingCount = state.inspectData?.pendingPreview.length ?? 0;

	root.innerHTML = `
		<div class="shell">
			${renderTopbar(state)}
			<div class="workbench">
				${renderSidebar(state)}
				<main class="main-col">
					<div class="main-inner">
						${renderSessionsPopover(state)}
						${renderUpdateDrawer(state)}
						${renderResetConfirmBar(state)}
						${renderContextControlStrip(state)}
						${renderPolicyDrawer(state)}

						<nav class="tabs-nav" id="dashboard-tablist" role="tablist" aria-label="${esc(t(state.lang, "tabs.ariaLabel"))}">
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
						</nav>

						<div id="panel-${state.tab}" role="tabpanel" aria-labelledby="tab-${state.tab}" class="tab-panel">
							${
								state.tab === "live"
									? renderExecutionTab(state)
									: state.tab === "context"
										? renderMemoryTab(state)
										: renderModelsTab(state)
							}
						</div>
					</div>
				</main>
			</div>
		</div>
	`;

	bindDashboardEvents({ state, render, actions, setLanguage });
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
