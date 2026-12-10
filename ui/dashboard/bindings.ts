import type { ThinkingLevelValue } from "../../src/types.js";
import { t, type Lang } from "../i18n.js";
import { parseModelKey } from "../shared/format.js";
import { clampThinkingToSupported, resolveThinkingCapabilities } from "../shared/thinking.js";
import type { DashboardActions } from "./actions.js";
import {
	type DashboardState,
	type DashboardTab,
	FOLLOW_DEFAULT_VALUE,
	getEffectiveModelAndThinking,
	getEnabledModels,
	getFilteredModels,
} from "./state.js";

interface BindDeps {
	state: DashboardState;
	render: () => void;
	actions: DashboardActions;
	setLanguage: (next: Lang) => void;
}

function bindTopbarEvents({ state, render, actions, setLanguage }: BindDeps): void {
	document.getElementById("lang-en-btn")!.onclick = () => setLanguage("en");
	document.getElementById("lang-zh-btn")!.onclick = () => setLanguage("zh");

	const updateBadgeBtn = document.getElementById("update-badge-btn");
	if (updateBadgeBtn) {
		updateBadgeBtn.onclick = () => {
			state.updateDrawerOpen = !state.updateDrawerOpen;
			state.updateNoticeVisible = state.updateDrawerOpen;
			render();
		};
	}

	const sessionsTriggerBtn = document.getElementById("sessions-trigger-btn");
	if (sessionsTriggerBtn) {
		sessionsTriggerBtn.onclick = () => {
			state.sessionsPopoverOpen = !state.sessionsPopoverOpen;
			state.moreMenuOpen = false;
			render();
		};
	}

	const closeSessionsBtn = document.getElementById("close-sessions-popover-btn");
	if (closeSessionsBtn) {
		closeSessionsBtn.onclick = () => {
			state.sessionsPopoverOpen = false;
			render();
		};
	}

	const moreMenuBtn = document.getElementById("more-menu-btn");
	if (moreMenuBtn) {
		moreMenuBtn.onclick = (e) => {
			e.stopPropagation();
			state.moreMenuOpen = !state.moreMenuOpen;
			render();
		};
	}

	const menuCheckUpdateBtn = document.getElementById("menu-check-update-btn");
	if (menuCheckUpdateBtn) {
		menuCheckUpdateBtn.onclick = () => {
			state.moreMenuOpen = false;
			state.updateDrawerOpen = true;
			void actions.checkUpdate(true, false);
		};
	}

	const menuCompactBtn = document.getElementById("menu-compact-btn");
	if (menuCompactBtn) {
		menuCompactBtn.onclick = () => void actions.compactSession();
	}

	const menuResetBtn = document.getElementById("menu-reset-btn");
	if (menuResetBtn) {
		menuResetBtn.onclick = () => {
			state.moreMenuOpen = false;
			if (!state.selectedCid) return;
			state.confirmReset = true;
			state.pendingFocusSelector = "#cancel-reset-btn";
			render();
		};
	}

	const upgradeNowBtn = document.getElementById("upgrade-now-btn");
	if (upgradeNowBtn) upgradeNowBtn.onclick = () => void actions.runUpgrade();
	const retryUpgradeBtn = document.getElementById("retry-upgrade-btn");
	if (retryUpgradeBtn) retryUpgradeBtn.onclick = () => void actions.runUpgrade();

	const dismissUpdate = () => {
		state.updateNoticeVisible = false;
		state.updateDrawerOpen = false;
		state.installError = undefined;
		render();
	};
	const dismissBtn = document.getElementById("dismiss-update-btn");
	if (dismissBtn) dismissBtn.onclick = dismissUpdate;
	const dismissBtn2 = document.getElementById("dismiss-update-btn-2");
	if (dismissBtn2) dismissBtn2.onclick = dismissUpdate;

	const releaseLinkBtn = document.getElementById("release-link-btn");
	if (releaseLinkBtn) releaseLinkBtn.onclick = () => actions.openReleaseLink();

	const cancelResetBtn = document.getElementById("cancel-reset-btn");
	if (cancelResetBtn) {
		cancelResetBtn.onclick = () => {
			state.confirmReset = false;
			state.pendingFocusSelector = "#more-menu-btn";
			render();
		};
	}

	const confirmResetBtn = document.getElementById("confirm-reset-btn");
	if (confirmResetBtn) confirmResetBtn.onclick = () => void actions.resetSession();

	document.getElementById("refresh-btn")!.onclick = () => void actions.refreshWithToast();

	document.querySelectorAll<HTMLButtonElement>("[data-session-id]").forEach((btn) => {
		btn.onclick = () => {
			const cid = btn.dataset.sessionId;
			if (cid) void actions.selectSession(cid);
		};
	});
}

function bindPolicyEvents({ state, render, actions }: BindDeps): void {
	const policyBtn = document.getElementById("policy-drawer-btn");
	if (policyBtn) {
		policyBtn.onclick = () => {
			state.policyDrawerOpen = !state.policyDrawerOpen;
			state.moreMenuOpen = false;
			render();
		};
	}

	const closePolicyBtn = document.getElementById("close-policy-btn");
	if (closePolicyBtn) {
		closePolicyBtn.onclick = () => {
			state.policyDrawerOpen = false;
			render();
		};
	}

	const jumpMemoryBtn = document.getElementById("jump-memory-btn");
	if (jumpMemoryBtn) jumpMemoryBtn.onclick = () => void actions.activateTab("context");

	const policyEditGlobalBtn = document.getElementById("policy-edit-global-btn");
	if (policyEditGlobalBtn) {
		policyEditGlobalBtn.onclick = () => {
			state.policyDrawerOpen = false;
			void actions.activateTab("models");
		};
	}

	const policyModeDefaultBtn = document.getElementById("policy-mode-default");
	if (policyModeDefaultBtn) {
		policyModeDefaultBtn.onclick = () => {
			state.draftSessionModel = FOLLOW_DEFAULT_VALUE;
			state.draftSessionThinking = state.defaultThinkingLevel;
			const { committedSessionModel } = getEffectiveModelAndThinking(state);
			state.sessionModelDirty = state.draftSessionModel !== committedSessionModel;
			render();
		};
	}

	const policyModeCustomBtn = document.getElementById("policy-mode-custom");
	if (policyModeCustomBtn) {
		policyModeCustomBtn.onclick = () => {
			if (state.draftSessionModel === FOLLOW_DEFAULT_VALUE) {
				const enabled = getEnabledModels(state);
				state.draftSessionModel = state.defaultModel ?? enabled[0]?.key ?? "";
			}
			if (state.draftSessionModel) {
				const caps = resolveThinkingCapabilities(state.allModels, state.draftSessionModel);
				state.draftSessionThinking = clampThinkingToSupported(state.draftSessionThinking, caps.levels);
			}
			const { committedSessionModel, committedSessionThinking } = getEffectiveModelAndThinking(state);
			state.sessionModelDirty =
				state.draftSessionModel !== committedSessionModel ||
				state.draftSessionThinking !== committedSessionThinking;
			render();
		};
	}

	const sessionModelSelect = document.getElementById("model-select") as HTMLSelectElement | null;
	if (sessionModelSelect) {
		sessionModelSelect.onchange = () => {
			state.draftSessionModel = sessionModelSelect.value;
			const caps = resolveThinkingCapabilities(state.allModels, state.draftSessionModel);
			state.draftSessionThinking = clampThinkingToSupported(state.draftSessionThinking, caps.levels);
			const { committedSessionModel, committedSessionThinking } = getEffectiveModelAndThinking(state);
			state.sessionModelDirty =
				state.draftSessionModel !== committedSessionModel ||
				state.draftSessionThinking !== committedSessionThinking;
			render();
		};
	}

	document.querySelectorAll<HTMLButtonElement>("#session-thinking-seg [data-session-thinking]").forEach((btn) => {
		btn.onclick = () => {
			const lvl = btn.dataset.sessionThinking as ThinkingLevelValue | undefined;
			if (!lvl) return;
			state.draftSessionThinking = lvl;
			const { committedSessionModel, committedSessionThinking } = getEffectiveModelAndThinking(state);
			state.sessionModelDirty =
				state.draftSessionModel !== committedSessionModel ||
				state.draftSessionThinking !== committedSessionThinking;
			render();
		};
	});

	const applyModelBtn = document.getElementById("apply-model-btn");
	if (applyModelBtn) applyModelBtn.onclick = () => void actions.applySessionModel();
}

function bindTabEvents({ state, actions }: BindDeps): void {
	document.getElementById("tab-live")!.onclick = () => void actions.activateTab("live");
	document.getElementById("tab-context")!.onclick = () => void actions.activateTab("context");
	document.getElementById("tab-models")!.onclick = () => void actions.activateTab("models");

	const tablist = document.getElementById("dashboard-tablist");
	if (tablist) {
		const tabOrder: DashboardTab[] = ["live", "context", "models"];
		tablist.onkeydown = (e) => {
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
		};
	}
}

function bindExecutionEvents({ state, render, actions }: BindDeps): void {
	const emptyInspectBtn = document.getElementById("empty-inspect-btn");
	if (emptyInspectBtn) emptyInspectBtn.onclick = () => void actions.activateTab("context");

	const emptyRefreshBtn = document.getElementById("empty-refresh-btn");
	if (emptyRefreshBtn) emptyRefreshBtn.onclick = () => document.getElementById("refresh-btn")?.click();

	const filesDisclosure = document.getElementById("files-disclosure") as HTMLDetailsElement | null;
	if (filesDisclosure) {
		filesDisclosure.ontoggle = () => {
			state.filesListOpen = filesDisclosure.open;
		};
	}

	const copyTaskBtn = document.getElementById("copy-task-btn");
	if (copyTaskBtn && state.activeRun?.task) {
		copyTaskBtn.onclick = () => void actions.copyWithFeedback(state.activeRun!.task, "task");
	}
	const copyOutBtn = document.getElementById("copy-output-btn");
	if (copyOutBtn && state.activeRun?.outputText) {
		copyOutBtn.onclick = () => void actions.copyWithFeedback(state.activeRun!.outputText, "output");
	}
	const copyLogBtn = document.getElementById("copy-log-btn");
	if (copyLogBtn && state.activeRun?.logPath) {
		copyLogBtn.onclick = () => void actions.copyWithFeedback(state.activeRun!.logPath, "log");
	}

	const modeSteerBtn = document.getElementById("mode-steer-btn");
	if (modeSteerBtn) {
		modeSteerBtn.onclick = () => {
			state.deliveryDraft = "steer";
			render();
		};
	}
	const modeFollowupBtn = document.getElementById("mode-followup-btn");
	if (modeFollowupBtn) {
		modeFollowupBtn.onclick = () => {
			state.deliveryDraft = "followUp";
			render();
		};
	}

	const steerInput = document.getElementById("dash-steer-input") as HTMLInputElement | null;
	if (steerInput) {
		steerInput.oninput = () => {
			state.steerDraft = steerInput.value;
		};
	}

	const steerForm = document.getElementById("dash-steer-form") as HTMLFormElement | null;
	if (steerForm) {
		steerForm.onsubmit = (e) => {
			e.preventDefault();
			void actions.sendSteer();
		};
	}

	const abortBtn = document.getElementById("dash-abort-btn");
	if (abortBtn) abortBtn.onclick = () => void actions.abortRun();

	document.querySelectorAll<HTMLDetailsElement>(".step-card[data-tool-id]").forEach((el) => {
		el.ontoggle = () => {
			const id = el.dataset.toolId;
			if (!id) return;
			if (el.open) state.openToolIds.add(id);
			else state.openToolIds.delete(id);
		};
	});
}

function bindModelsEvents({ state, render, actions }: BindDeps): void {
	const defaultModelSelect = document.getElementById("default-model-select") as HTMLSelectElement | null;
	if (defaultModelSelect) {
		defaultModelSelect.onchange = () => {
			state.draftDefaultModel = defaultModelSelect.value;
			const caps = resolveThinkingCapabilities(state.allModels, state.draftDefaultModel);
			state.draftDefaultThinking = clampThinkingToSupported(state.draftDefaultThinking, caps.levels);
			state.defaultDirty =
				state.draftDefaultModel !== (state.defaultModel ?? "") ||
				state.draftDefaultThinking !== state.defaultThinkingLevel;
			render();
		};
	}

	document.querySelectorAll<HTMLButtonElement>("#default-thinking-seg [data-default-thinking]").forEach((btn) => {
		btn.onclick = () => {
			const lvl = btn.dataset.defaultThinking as ThinkingLevelValue | undefined;
			if (!lvl) return;
			state.draftDefaultThinking = lvl;
			state.defaultDirty =
				state.draftDefaultModel !== (state.defaultModel ?? "") ||
				state.draftDefaultThinking !== state.defaultThinkingLevel;
			render();
		};
	});

	const saveDefaultBtn = document.getElementById("save-default-btn");
	if (saveDefaultBtn) {
		saveDefaultBtn.onclick = async () => {
			const parsed = parseModelKey(state.draftDefaultModel);
			if (!parsed) return;
			const caps = resolveThinkingCapabilities(state.allModels, state.draftDefaultModel);
			const thinking = clampThinkingToSupported(state.draftDefaultThinking, caps.levels);
			await actions.saveDefaultModel(parsed.provider, parsed.model, thinking);
		};
	}

	const modelSearchInput = document.getElementById("model-search-input") as HTMLInputElement | null;
	if (modelSearchInput) {
		modelSearchInput.oninput = () => {
			state.modelSearch = modelSearchInput.value;
			render();
		};
	}

	const filterAllBtn = document.getElementById("filter-all-btn");
	if (filterAllBtn) filterAllBtn.onclick = () => { state.modelFilter = "all"; render(); };
	const filterEnabledBtn = document.getElementById("filter-enabled-btn");
	if (filterEnabledBtn) filterEnabledBtn.onclick = () => { state.modelFilter = "enabled"; render(); };
	const filterDisabledBtn = document.getElementById("filter-disabled-btn");
	if (filterDisabledBtn) filterDisabledBtn.onclick = () => { state.modelFilter = "disabled"; render(); };
	const clearModelFilterBtn = document.getElementById("clear-model-filter-btn");
	if (clearModelFilterBtn) {
		clearModelFilterBtn.onclick = () => {
			state.modelSearch = "";
			state.modelFilter = "all";
			render();
		};
	}

	const makeEnableToast = (sc: Record<string, unknown>) =>
		t(state.lang, "toast.modelsBulkUpdated", {
			enabled: Number(sc.enabledCount ?? state.enabledCount),
			total: Number(sc.totalCount ?? state.totalCount),
		});

	const makeDisableToast = (sc: Record<string, unknown>) =>
		typeof sc.defaultChangedTo === "string" && sc.defaultChangedTo
			? t(state.lang, "toast.defaultPromoted", { model: sc.defaultChangedTo })
			: makeEnableToast(sc);

	const bulkEnableBtn = document.getElementById("bulk-enable-btn");
	if (bulkEnableBtn) {
		bulkEnableBtn.onclick = () => {
			const keys = getFilteredModels(state).filter((m) => !m.enabled).map((m) => m.key);
			if (keys.length) void actions.updateEnabledModels({ enable: keys }, makeEnableToast);
		};
	}

	const bulkDisableBtn = document.getElementById("bulk-disable-btn");
	if (bulkDisableBtn) {
		bulkDisableBtn.onclick = () => {
			const keys = getFilteredModels(state).filter((m) => m.enabled).map((m) => m.key);
			if (keys.length) void actions.updateEnabledModels({ disable: keys }, makeDisableToast);
		};
	}

	document.querySelectorAll<HTMLButtonElement>(".provider-enable-btn").forEach((btn) => {
		btn.onclick = () => {
			const provider = btn.dataset.provider;
			if (!provider) return;
			const keys = getFilteredModels(state).filter((m) => m.provider === provider && !m.enabled).map((m) => m.key);
			if (keys.length) void actions.updateEnabledModels({ enable: keys }, makeEnableToast);
		};
	});

	document.querySelectorAll<HTMLButtonElement>(".provider-disable-btn").forEach((btn) => {
		btn.onclick = () => {
			const provider = btn.dataset.provider;
			if (!provider) return;
			const keys = getFilteredModels(state).filter((m) => m.provider === provider && m.enabled).map((m) => m.key);
			if (keys.length) void actions.updateEnabledModels({ disable: keys }, makeDisableToast);
		};
	});

	document.querySelectorAll<HTMLInputElement>(".model-toggle-input").forEach((input) => {
		input.onchange = () => {
			const provider = input.dataset.provider;
			const modelId = input.dataset.modelId;
			const key = input.dataset.modelKey ?? `${provider}/${modelId}`;
			if (!provider || !modelId) return;
			const nextEnabled = input.checked;
			void actions.updateEnabledModels({ provider, model: modelId, enabled: nextEnabled }, (sc) => {
				if (!nextEnabled && typeof sc.defaultChangedTo === "string" && sc.defaultChangedTo) {
					return t(state.lang, "toast.defaultPromoted", { model: sc.defaultChangedTo });
				}
				return t(state.lang, nextEnabled ? "toast.modelEnabled" : "toast.modelDisabled", { model: key });
			});
		};
	});

	document.querySelectorAll<HTMLButtonElement>(".set-default-row-btn").forEach((btn) => {
		btn.onclick = () => {
			const provider = btn.dataset.setDefaultProvider;
			const modelId = btn.dataset.setDefaultModel;
			if (!provider || !modelId) return;
			const caps = resolveThinkingCapabilities(state.allModels, `${provider}/${modelId}`);
			const level = clampThinkingToSupported(state.defaultThinkingLevel, caps.levels);
			void actions.saveDefaultModel(provider, modelId, level);
		};
	});
}

export function bindDashboardEvents(deps: BindDeps): void {
	bindTopbarEvents(deps);
	bindPolicyEvents(deps);
	bindTabEvents(deps);
	bindExecutionEvents(deps);
	bindModelsEvents(deps);
}
