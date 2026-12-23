import type { ThinkingLevelValue, WorktreeMode } from "../../src/types.js";
import { t, type Lang } from "../i18n.js";
import { parseModelKey } from "../shared/format.js";
import { clampThinkingToSupported, resolveThinkingCapabilities } from "../shared/thinking.js";
import type { DashboardActions } from "./actions.js";
import {
	type DashboardState,
	FOLLOW_DEFAULT_VALUE,
	getEffectiveModelAndThinking,
	getEnabledModels,
	getFilteredModels,
} from "./state.js";

export interface BindDeps {
	state: DashboardState;
	render: () => void;
	actions: DashboardActions;
	setLanguage: (next: Lang) => void;
}

export function bindTopbarEvents({ state, render, actions, setLanguage }: BindDeps): void {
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

export function bindPolicyEvents({ state, render, actions }: BindDeps): void {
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

	const quickCompactBtn = document.getElementById("quick-compact-btn");
	if (quickCompactBtn) quickCompactBtn.onclick = () => void actions.compactSession();

	const cancelCompactBtn = document.getElementById("cancel-compact-btn");
	if (cancelCompactBtn) cancelCompactBtn.onclick = () => void actions.cancelQueuedCompact();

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

	document.querySelectorAll<HTMLButtonElement>("#worktree-mode-seg [data-worktree-mode]").forEach((btn) => {
		btn.onclick = () => {
			const mode = btn.dataset.worktreeMode as WorktreeMode | undefined;
			if (!mode || mode === state.worktreeMode) return;
			void actions.setWorktreeMode(mode);
		};
	});

	const applyModelBtn = document.getElementById("apply-model-btn");
	if (applyModelBtn) applyModelBtn.onclick = () => void actions.applySessionModel();
}

export function bindTabButtons({ actions }: BindDeps): void {
	document.getElementById("tab-live")!.onclick = () => void actions.activateTab("live");
	document.getElementById("tab-context")!.onclick = () => void actions.activateTab("context");
	document.getElementById("tab-models")!.onclick = () => void actions.activateTab("models");
}

export function bindExecutionBodyEvents({ state, actions }: BindDeps): void {
	const emptyInspectBtn = document.getElementById("empty-inspect-btn");
	if (emptyInspectBtn) emptyInspectBtn.onclick = () => void actions.activateTab("context");

	const emptyRefreshBtn = document.getElementById("empty-refresh-btn");
	if (emptyRefreshBtn) emptyRefreshBtn.onclick = () => document.getElementById("refresh-btn")?.click();

	document.querySelectorAll<HTMLButtonElement>("[data-select-run-id]").forEach((btn) => {
		btn.onclick = () => {
			const rid = btn.dataset.selectRunId;
			if (rid) void actions.selectRun(rid);
		};
	});

	const applyWtBtn = document.getElementById("apply-worktree-btn") as HTMLButtonElement | null;
	if (applyWtBtn) {
		applyWtBtn.onclick = () => {
			const rid = applyWtBtn.dataset.worktreeRunId;
			if (rid) void actions.applyWorktree(rid);
		};
	}

	const cleanupWtBtn = document.getElementById("cleanup-worktree-btn") as HTMLButtonElement | null;
	if (cleanupWtBtn) {
		cleanupWtBtn.onclick = () => {
			const rid = cleanupWtBtn.dataset.worktreeRunId;
			if (rid) void actions.cleanupWorktree(rid);
		};
	}

	document.querySelectorAll<HTMLButtonElement>("[data-diff-run-id][data-diff-path]").forEach((btn) => {
		btn.onclick = () => {
			const rid = btn.dataset.diffRunId;
			const filePath = btn.dataset.diffPath;
			if (rid && filePath) void actions.toggleFileDiff(rid, filePath);
		};
	});

	const loadFullBtn = document.getElementById("load-full-output-btn");
	if (loadFullBtn && state.activeRun?.runId) {
		loadFullBtn.onclick = () => void actions.loadFullOutput(state.activeRun!.runId);
	}

	const filesDisclosure = document.getElementById("files-disclosure") as HTMLDetailsElement | null;
	if (filesDisclosure) {
		filesDisclosure.ontoggle = () => {
			state.filesListOpen = filesDisclosure.open;
		};
	}

	const taskToggleBtn = document.getElementById("task-toggle-btn") as HTMLButtonElement | null;
	if (taskToggleBtn) {
		taskToggleBtn.onclick = () => {
			state.taskPanelOpen = !state.taskPanelOpen;
			taskToggleBtn.setAttribute("aria-expanded", String(state.taskPanelOpen));
			taskToggleBtn.closest("[data-task-panel]")?.classList.toggle("is-open", state.taskPanelOpen);
			const taskBody = document.getElementById("run-task-md");
			if (taskBody) taskBody.hidden = !state.taskPanelOpen;
		};
	}

	const copyTaskBtn = document.getElementById("copy-task-btn");
	if (copyTaskBtn && state.activeRun?.task) {
		copyTaskBtn.onclick = () => void actions.copyWithFeedback(state.activeRun!.task, "task");
	}
	const copyOutBtn = document.getElementById("copy-output-btn");
	if (copyOutBtn && state.activeRun) {
		copyOutBtn.onclick = () => {
			if (!state.activeRun) return;
			const outText = state.fullOutputByRun[state.activeRun.runId] ?? state.activeRun.outputText;
			if (outText) void actions.copyWithFeedback(outText, "output");
		};
	}

	document.querySelectorAll<HTMLButtonElement>("[data-copy-thinking-id]").forEach((btn) => {
		btn.onclick = () => {
			const id = btn.dataset.copyThinkingId;
			if (!id || !state.activeRun?.thinkingTrace) return;
			const found = state.activeRun.thinkingTrace.find((item) => item.id === id);
			if (found?.text) void actions.copyWithFeedback(found.text, `thinking:${id}`);
		};
	});

	document.querySelectorAll<HTMLDetailsElement>(".step-card[data-tool-id]").forEach((el) => {
		let lastOpen = el.open;
		el.ontoggle = () => {
			if (el.open === lastOpen) return;
			lastOpen = el.open;
			const id = el.dataset.toolId;
			if (!id) return;
			if (el.open) state.openToolIds.add(id);
			else state.openToolIds.delete(id);
		};
	});

	document.querySelectorAll<HTMLDetailsElement>(".thinking-card[data-thinking-id]").forEach((el) => {
		let lastOpen = el.open;
		el.ontoggle = () => {
			if (el.open === lastOpen) return;
			lastOpen = el.open;
			const id = el.dataset.thinkingId;
			if (!id) return;
			const isStreaming = el.dataset.thinkingStatus === "streaming";
			if (isStreaming) {
				if (el.open) {
					state.closedThinkingIds.delete(id);
				} else {
					state.closedThinkingIds.add(id);
					state.openThinkingIds.delete(id);
				}
			} else if (el.open) {
				state.openThinkingIds.add(id);
			} else {
				state.openThinkingIds.delete(id);
			}
		};
	});
}

export function bindMemoryBranchEvents({ actions }: BindDeps): void {
	document.querySelectorAll<HTMLButtonElement>("[data-switch-branch-id]").forEach((btn) => {
		btn.onclick = () => {
			const branchId = btn.dataset.switchBranchId;
			if (branchId) void actions.switchBranch(branchId);
		};
	});
	document.querySelectorAll<HTMLButtonElement>("[data-delete-branch-id]").forEach((btn) => {
		btn.onclick = () => {
			const branchId = btn.dataset.deleteBranchId;
			if (branchId) void actions.deleteBranch(branchId);
		};
	});
}

export function bindExecutionLogEvents({ state, actions }: BindDeps): void {
	const copyLogBtn = document.getElementById("copy-log-btn");
	if (copyLogBtn && state.activeRun?.logPath) {
		copyLogBtn.onclick = () => void actions.copyWithFeedback(state.activeRun!.logPath, "log");
	}
}

export function bindModelsTopEvents({ state, render, actions }: BindDeps): void {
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
}

export function bindModelsFilteredEvents({ state, render, actions }: BindDeps): void {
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
