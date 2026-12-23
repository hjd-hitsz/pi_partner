import type { App } from "@modelcontextprotocol/ext-apps";
import type {
	InspectInfo,
	OutputPage,
	RunState,
	SessionSummary,
	ThinkingLevelValue,
	UpdateCheckResult,
	UpdateInstallResult,
	WorktreeMode,
} from "../../src/types.js";
import { formatCompactNumber, formatThinkingLevel, t } from "../i18n.js";
import { copyToClipboard, extractToolError } from "../shared/dom.js";
import { parseModelKey } from "../shared/format.js";
import type { LanguageSyncController } from "../shared/lang-sync.js";
import { shouldAcceptIncomingRunSnapshot } from "../shared/live-stream.js";
import { clampThinkingToSupported, resolveThinkingCapabilities } from "../shared/thinking.js";
import {
	type BusyAction,
	type DashboardState,
	type DashboardTab,
	FOLLOW_DEFAULT_VALUE,
	hydrateModelsState,
} from "./state.js";
import type { ToastController } from "./toast.js";

export const UPDATE_INSTALL_TIMEOUT_MS = 8 * 60 * 1000;
export const UPDATE_INSTALL_MAX_TOTAL_TIMEOUT_MS = 10 * 60 * 1000;

export interface DashboardActions {
	loadInspect: () => Promise<void>;
	refreshCurrent: (opts?: { skipInspect?: boolean }) => Promise<void>;
	refreshAll: () => Promise<void>;
	refreshWithToast: () => Promise<void>;
	activateTab: (nextTab: DashboardTab, moveFocus?: boolean) => Promise<void>;
	selectSession: (cid: string) => Promise<void>;
	selectRun: (runId: string) => Promise<void>;
	toggleFileDiff: (runId: string, filePath: string) => Promise<void>;
	loadFullOutput: (runId: string) => Promise<void>;
	saveDefaultModel: (provider: string, model: string, thinkingLevel: ThinkingLevelValue) => Promise<void>;
	applySessionModel: () => Promise<void>;
	useSessionDefault: () => Promise<void>;
	updateEnabledModels: (args: Record<string, unknown>, toastBuilder: (res: Record<string, unknown>) => string) => Promise<void>;
	compactSession: () => Promise<void>;
	cancelQueuedCompact: () => Promise<void>;
	createFork: (label?: string) => Promise<void>;
	switchBranch: (branchId: string) => Promise<void>;
	deleteBranch: (branchId: string) => Promise<void>;
	setWorktreeMode: (mode: WorktreeMode) => Promise<void>;
	applyWorktree: (runId: string) => Promise<void>;
	cleanupWorktree: (runId: string) => Promise<void>;
	resetSession: () => Promise<void>;
	sendSteer: () => Promise<void>;
	abortRun: () => Promise<void>;
	checkUpdate: (force: boolean, silent: boolean) => Promise<void>;
	runUpgrade: () => Promise<void>;
	copyWithFeedback: (value: string, key: string) => Promise<void>;
	openReleaseLink: () => void;
}

export function createDashboardActions(deps: {
	app: App;
	state: DashboardState;
	render: () => void;
	toast: ToastController;
	langSync?: LanguageSyncController;
	onRunTargetChanged?: () => void;
}): DashboardActions {
	const { app, state, render, toast, langSync, onRunTargetChanged } = deps;

	async function runBusy(action: Exclude<BusyAction, null>, work: () => Promise<void>) {
		state.busyAction = action;
		render();
		try {
			await work();
		} catch (err) {
			toast.show("err", t(state.lang, "toast.error", { message: err instanceof Error ? err.message : String(err) }));
		} finally {
			state.busyAction = null;
			render();
		}
	}

	async function loadInspect() {
		if (!state.selectedCid && !state.sessions.length) return;
		const langSeq = langSync?.captureSeq();
		const res = await app.callServerTool({
			name: "sessions",
			arguments: { action: "inspect", conversationId: state.selectedCid },
		});
		const errMsg = extractToolError(res);
		if (errMsg) throw new Error(errMsg);
		if (res.structuredContent) {
			const info = res.structuredContent as unknown as InspectInfo;
			state.inspectData = info;
			if (info.branches) state.branches = info.branches;
			if (info.activeBranchId) state.activeBranchId = info.activeBranchId;
			if (info.contextUsage) state.contextUsage = info.contextUsage;
			if (info.worktreeMode) state.worktreeMode = info.worktreeMode;
			if (info.worktrees) state.worktrees = info.worktrees;
			if (info.uiLanguage) langSync?.applyServerLanguage(info.uiLanguage, langSeq);
		}
	}

	async function refreshCurrent(opts?: { skipInspect?: boolean }) {
		if (state.polling) return;
		state.polling = true;
		const wasRunning = state.activeRun?.status === "running";
		const targetCid = state.selectedCid;
		const targetRunId = state.selectedRunId;
		try {
			const statusPromise = app.callServerTool({
				name: "status",
				arguments: {
					conversationId: targetCid,
					runId: targetRunId,
					includeRuns: true,
				},
			});
			const [statusRes] = opts?.skipInspect
				? [await statusPromise]
				: await Promise.all([statusPromise, loadInspect().catch(() => {})]);
			if (state.selectedCid !== targetCid || state.selectedRunId !== targetRunId) {
				return;
			}
			const sc = statusRes.structuredContent as (RunState & { runs?: RunState[] }) | undefined;
			const incomingRun = sc && "runId" in sc ? (sc as RunState) : undefined;
			if (sc && Array.isArray(sc.runs)) {
				state.runs = sc.runs;
			} else if (!incomingRun) {
				state.runs = [];
			}
			if (incomingRun) {
				if (shouldAcceptIncomingRunSnapshot(state.activeRun, incomingRun)) {
					if (state.activeRun?.runId !== incomingRun.runId) {
						state.taskPanelOpen = false;
					}
					state.activeRun = incomingRun;
					state.liveSnapshotRev += 1;
				}
				state.selectedRunId = incomingRun.runId;
				if (
					incomingRun.contextUsage &&
					(!state.contextUsage || incomingRun.contextUsage.updatedAt >= state.contextUsage.updatedAt)
				) {
					state.contextUsage = incomingRun.contextUsage;
				}
			} else {
				state.activeRun = undefined;
				state.selectedRunId = undefined;
			}
			if (opts?.skipInspect && wasRunning && incomingRun?.status !== "running") {
				await loadInspect().catch(() => {});
			}
			render();
			onRunTargetChanged?.();
		} finally {
			state.polling = false;
		}
	}

	async function refreshAll() {
		const langSeq = langSync?.captureSeq();
		const [sessRes, modRes] = await Promise.all([
			app.callServerTool({ name: "sessions", arguments: { action: "list" } }),
			app.callServerTool({ name: "models", arguments: { action: "list", includeDisabled: true } }),
		]);
		if (sessRes.structuredContent && "uiLanguage" in sessRes.structuredContent) {
			langSync?.applyServerLanguage(sessRes.structuredContent.uiLanguage, langSeq);
		}
		if (sessRes.structuredContent && "sessions" in sessRes.structuredContent) {
			state.sessions = sessRes.structuredContent.sessions as SessionSummary[];
			if ((!state.selectedCid || !state.sessions.some((s) => s.conversationId === state.selectedCid)) && state.sessions[0]) {
				state.selectedCid = state.sessions[0].conversationId;
			}
		}
		if (modRes.structuredContent && "models" in modRes.structuredContent) {
			hydrateModelsState(state, modRes.structuredContent as Record<string, unknown>);
		}
		state.initialLoaded = true;
		await refreshCurrent();
	}

	async function refreshWithToast() {
		state.moreMenuOpen = false;
		await runBusy("refresh", async () => {
			await refreshAll();
			toast.show("ok", t(state.lang, "toast.refreshed"));
		});
	}

	async function activateTab(nextTab: DashboardTab, moveFocus = false) {
		state.tab = nextTab;
		state.moreMenuOpen = false;
		if (moveFocus) state.pendingFocusSelector = `#tab-${nextTab}`;
		render();
		if (nextTab === "context") {
			try {
				await loadInspect();
			} catch (err) {
				toast.show("err", t(state.lang, "toast.error", { message: err instanceof Error ? err.message : String(err) }));
			}
			if (moveFocus) state.pendingFocusSelector = "#tab-context";
			render();
		}
	}

	async function selectSession(cid: string) {
		state.sessionsPopoverOpen = false;
		if (cid === state.selectedCid) {
			render();
			return;
		}
		state.selectedCid = cid;
		state.selectedRunId = undefined;
		state.activeRun = undefined;
		state.runs = [];
		state.sessionModelDirty = false;
		state.confirmReset = false;
		state.inspectData = undefined;
		state.branches = [];
		state.activeBranchId = undefined;
		state.worktrees = [];
		state.contextUsage = undefined;
		state.taskPanelOpen = false;
		state.openToolIds.clear();
		state.openThinkingIds.clear();
		state.closedThinkingIds.clear();
		state.openDiffFiles.clear();
		onRunTargetChanged?.();
		await refreshCurrent();
	}

	async function selectRun(runId: string) {
		if (!runId || runId === state.selectedRunId) return;
		state.selectedRunId = runId;
		const matched = state.runs.find((r) => r.runId === runId);
		if (matched) state.activeRun = matched;
		state.taskPanelOpen = false;
		state.openToolIds.clear();
		state.openThinkingIds.clear();
		state.closedThinkingIds.clear();
		render();
		onRunTargetChanged?.();
		await refreshCurrent();
	}

	async function toggleFileDiff(runId: string, filePath: string) {
		if (!runId || !filePath) return;
		if (state.openDiffFiles.has(filePath)) {
			state.openDiffFiles.delete(filePath);
			render();
			return;
		}
		state.openDiffFiles.add(filePath);
		const existing =
			state.diffCache[runId]?.[filePath] ??
			state.activeRun?.diffSummary?.files.find((f) => f.path === filePath);
		if (existing && (existing.patch || existing.binary || existing.status === "D")) {
			render();
			return;
		}
		const loadingKey = `${runId}:${filePath}`;
		state.loadingDiffFiles.add(loadingKey);
		render();
		try {
			const res = await app.callServerTool({
				name: "status",
				arguments: { conversationId: state.selectedCid, runId, diffFile: filePath },
			});
			const sc = res.structuredContent as RunState | undefined;
			const fetched = sc?.diffSummary?.files.find((f) => f.path === filePath);
			if (fetched) {
				state.diffCache[runId] ??= {};
				state.diffCache[runId][filePath] = fetched;
			}
		} catch (err) {
			toast.show("err", t(state.lang, "toast.error", { message: err instanceof Error ? err.message : String(err) }));
		} finally {
			state.loadingDiffFiles.delete(loadingKey);
			render();
		}
	}

	async function loadFullOutput(runId: string) {
		if (!runId || state.loadingFullOutputRunId === runId) return;
		state.loadingFullOutputRunId = runId;
		render();
		try {
			let offset = 0;
			let assembled = "";
			for (let pageCount = 0; pageCount < 200; pageCount++) {
				const res = await app.callServerTool({
					name: "status",
					arguments: { conversationId: state.selectedCid, runId, offset, limit: 12000 },
				});
				const errMsg = extractToolError(res);
				if (errMsg) throw new Error(errMsg);
				const sc = res.structuredContent as (RunState & { outputPage?: OutputPage }) | undefined;
				const page = sc?.outputPage;
				if (!page) {
					if (sc?.outputText && assembled.length === 0) assembled = sc.outputText;
					break;
				}
				assembled += page.chunk;
				if (!page.hasMore || page.nextOffset <= offset) break;
				offset = page.nextOffset;
			}
			state.fullOutputByRun[runId] = assembled;
		} catch (err) {
			toast.show("err", t(state.lang, "toast.error", { message: err instanceof Error ? err.message : String(err) }));
		} finally {
			state.loadingFullOutputRunId = null;
			render();
		}
	}

	async function saveDefaultModel(provider: string, model: string, thinkingLevel: ThinkingLevelValue) {
		await runBusy("saveDefault", async () => {
			const res = await app.callServerTool({
				name: "models",
				arguments: { action: "set_default", provider, model, thinkingLevel },
			});
			const errMsg = extractToolError(res);
			if (errMsg) throw new Error(errMsg);
			const sc = (res.structuredContent ?? {}) as {
				defaultModel?: string;
				defaultThinkingLevel?: string;
				autoEnabled?: boolean;
			};
			state.defaultDirty = false;
			await refreshAll();
			const targetModel = sc.defaultModel ?? `${provider}/${model}`;
			if (sc.autoEnabled) {
				toast.show("ok", t(state.lang, "toast.defaultSavedAutoEnabled", { model: targetModel }));
			} else {
				toast.show(
					"ok",
					t(state.lang, "toast.defaultSaved", {
						model: targetModel,
						thinking: formatThinkingLevel(sc.defaultThinkingLevel ?? thinkingLevel, state.lang),
					}),
				);
			}
		});
	}

	async function useSessionDefault() {
		if (!state.selectedCid) return;
		await runBusy("useDefault", async () => {
			const res = await app.callServerTool({
				name: "models",
				arguments: { action: "use_default", conversationId: state.selectedCid },
			});
			const errMsg = extractToolError(res);
			if (errMsg) throw new Error(errMsg);
			const sc = (res.structuredContent ?? {}) as { model?: string };
			state.sessionModelDirty = false;
			state.policyDrawerOpen = false;
			await refreshAll();
			toast.show("ok", t(state.lang, "toast.sessionUseDefault", { model: sc.model ?? state.defaultModel ?? "—" }));
		});
	}

	async function applySessionModel() {
		if (!state.selectedCid) return;
		if (state.draftSessionModel === FOLLOW_DEFAULT_VALUE) {
			await useSessionDefault();
			return;
		}
		const parsed = parseModelKey(state.draftSessionModel);
		if (!parsed) return;
		const caps = resolveThinkingCapabilities(state.allModels, state.draftSessionModel);
		const thinking = clampThinkingToSupported(state.draftSessionThinking, caps.levels);
		await runBusy("applyModel", async () => {
			const res = await app.callServerTool({
				name: "models",
				arguments: {
					action: "set",
					conversationId: state.selectedCid,
					provider: parsed.provider,
					model: parsed.model,
					thinkingLevel: thinking,
				},
			});
			const errMsg = extractToolError(res);
			if (errMsg) throw new Error(errMsg);
			state.sessionModelDirty = false;
			state.policyDrawerOpen = false;
			await refreshAll();
			toast.show("ok", t(state.lang, "toast.modelApplied", { model: state.draftSessionModel }));
		});
	}

	async function updateEnabledModels(
		args: Record<string, unknown>,
		toastBuilder: (res: Record<string, unknown>) => string,
	) {
		await runBusy("toggleModels", async () => {
			const res = await app.callServerTool({
				name: "models",
				arguments: { action: "set_enabled", ...args },
			});
			const errMsg = extractToolError(res);
			if (errMsg) throw new Error(errMsg);
			const sc = (res.structuredContent ?? {}) as Record<string, unknown>;
			hydrateModelsState(state, sc);
			state.defaultDirty = false;
			state.sessionModelDirty = false;
			await refreshAll();
			toast.show("ok", toastBuilder(sc));
		});
	}

	async function compactSession() {
		state.moreMenuOpen = false;
		if (!state.selectedCid) return;
		const activeBranch = state.activeBranchId ?? "main";
		await runBusy("compact", async () => {
			const res = await app.callServerTool({
				name: "sessions",
				arguments: {
					action: "compact",
					conversationId: state.selectedCid,
					branchId: activeBranch,
					queueIfRunning: true,
				},
			});
			const errMsg = extractToolError(res);
			if (errMsg) throw new Error(errMsg);
			const sc = (res.structuredContent ?? {}) as { queued?: boolean; tokensBefore?: number };
			await refreshAll();
			if (sc.queued) {
				toast.show("ok", t(state.lang, "toast.compactQueued"));
			} else {
				toast.show("ok", t(state.lang, "toast.compacted", { tokens: formatCompactNumber(sc.tokensBefore ?? 0) }));
			}
		});
	}

	async function cancelQueuedCompact() {
		if (!state.selectedCid) return;
		await runBusy("cancelCompact", async () => {
			const res = await app.callServerTool({
				name: "sessions",
				arguments: {
					action: "cancel_compact",
					conversationId: state.selectedCid,
					branchId: state.activeBranchId ?? "main",
				},
			});
			const errMsg = extractToolError(res);
			if (errMsg) throw new Error(errMsg);
			await refreshAll();
			toast.show("ok", t(state.lang, "toast.compactCancelled"));
		});
	}

	async function createFork(label?: string) {
		if (!state.selectedCid) return;
		const cleanLabel = (label ?? state.forkLabelDraft).trim() || undefined;
		await runBusy("fork", async () => {
			const res = await app.callServerTool({
				name: "sessions",
				arguments: {
					action: "fork",
					conversationId: state.selectedCid,
					fromBranchId: state.activeBranchId,
					label: cleanLabel,
				},
			});
			const errMsg = extractToolError(res);
			if (errMsg) throw new Error(errMsg);
			state.forkLabelDraft = "";
			const sc = (res.structuredContent ?? {}) as { branchId?: string; label?: string };
			await refreshAll();
			toast.show("ok", t(state.lang, "toast.forkCreated", { branch: sc.label ?? sc.branchId ?? "fork" }));
		});
	}

	async function switchBranch(branchId: string) {
		if (!state.selectedCid || !branchId) return;
		await runBusy("switchBranch", async () => {
			const res = await app.callServerTool({
				name: "sessions",
				arguments: {
					action: "switch_branch",
					conversationId: state.selectedCid,
					branchId,
				},
			});
			const errMsg = extractToolError(res);
			if (errMsg) throw new Error(errMsg);
			state.openDiffFiles.clear();
			const sc = (res.structuredContent ?? {}) as { branchId?: string; label?: string };
			await refreshAll();
			toast.show("ok", t(state.lang, "toast.branchSwitched", { branch: sc.label ?? sc.branchId ?? branchId }));
		});
	}

	async function deleteBranch(branchId: string) {
		if (!state.selectedCid || !branchId) return;
		await runBusy("deleteBranch", async () => {
			const res = await app.callServerTool({
				name: "sessions",
				arguments: {
					action: "delete_branch",
					conversationId: state.selectedCid,
					branchId,
				},
			});
			const errMsg = extractToolError(res);
			if (errMsg) throw new Error(errMsg);
			await refreshAll();
			toast.show("ok", t(state.lang, "toast.branchDeleted", { branch: branchId }));
		});
	}

	async function setWorktreeMode(mode: WorktreeMode) {
		await runBusy("setWorktreeMode", async () => {
			const res = await app.callServerTool({
				name: "sessions",
				arguments: {
					action: "set_worktree_mode",
					worktreeMode: mode,
				},
			});
			const errMsg = extractToolError(res);
			if (errMsg) throw new Error(errMsg);
			state.worktreeMode = mode;
			await refreshAll();
			const modeKey =
				mode === "in_place" ? "policy.worktreeInPlace" : mode === "always" ? "policy.worktreeAlways" : "policy.worktreeSmart";
			toast.show("ok", t(state.lang, "toast.worktreeModeSaved", { mode: t(state.lang, modeKey) }));
		});
	}

	async function applyWorktree(runId: string) {
		if (!runId) return;
		await runBusy("applyWorktree", async () => {
			const res = await app.callServerTool({
				name: "sessions",
				arguments: {
					action: "apply_worktree",
					runId,
				},
			});
			const errMsg = extractToolError(res);
			if (errMsg) throw new Error(errMsg);
			const sc = (res.structuredContent ?? {}) as {
				applied?: boolean;
				filesApplied?: string[];
				message?: string;
			};
			await refreshAll();
			if (sc.applied === false) {
				toast.show("err", t(state.lang, "toast.error", { message: sc.message ?? "Worktree apply conflict" }));
			} else {
				toast.show("ok", t(state.lang, "toast.worktreeApplied", { count: sc.filesApplied?.length ?? 0 }));
			}
		});
	}

	async function cleanupWorktree(runId: string) {
		if (!runId) return;
		await runBusy("cleanupWorktree", async () => {
			const res = await app.callServerTool({
				name: "sessions",
				arguments: {
					action: "cleanup_worktree",
					runId,
					force: true,
				},
			});
			const errMsg = extractToolError(res);
			if (errMsg) throw new Error(errMsg);
			await refreshAll();
			toast.show("ok", t(state.lang, "toast.worktreeCleaned"));
		});
	}

	async function resetSession() {
		if (!state.selectedCid) return;
		await runBusy("reset", async () => {
			const res = await app.callServerTool({
				name: "sessions",
				arguments: { action: "reset", conversationId: state.selectedCid },
			});
			const errMsg = extractToolError(res);
			if (errMsg) throw new Error(errMsg);
			state.selectedRunId = undefined;
			state.activeRun = undefined;
			state.runs = [];
			state.inspectData = undefined;
			state.taskPanelOpen = false;
			state.openToolIds.clear();
			state.openThinkingIds.clear();
			state.closedThinkingIds.clear();
			state.openDiffFiles.clear();
			state.diffCache = {};
			state.fullOutputByRun = {};
			state.confirmReset = false;
			state.sessionModelDirty = false;
			onRunTargetChanged?.();
			await refreshAll();
			toast.show("ok", t(state.lang, "toast.reset"));
		});
	}

	async function sendSteer() {
		const msg = state.steerDraft.trim();
		if (!msg || !state.selectedCid) return;
		await runBusy("steer", async () => {
			const res = await app.callServerTool({
				name: "steer",
				arguments: {
					conversationId: state.selectedCid,
					runId: state.activeRun?.runId,
					message: msg,
					delivery: state.deliveryDraft,
				},
			});
			const errMsg = extractToolError(res);
			if (errMsg) throw new Error(errMsg);
			state.steerDraft = "";
			await refreshCurrent();
			toast.show(
				"ok",
				t(state.lang, "toast.steered", {
					mode: t(state.lang, state.deliveryDraft === "followUp" ? "steer.followUp" : "steer.steer"),
				}),
			);
		});
	}

	async function abortRun() {
		if (!state.selectedCid) return;
		await runBusy("abort", async () => {
			const res = await app.callServerTool({
				name: "abort",
				arguments: {
					conversationId: state.selectedCid,
					runId: state.activeRun?.runId,
				},
			});
			const errMsg = extractToolError(res);
			if (errMsg) throw new Error(errMsg);
			const aborted = Boolean((res.structuredContent as { aborted?: boolean } | undefined)?.aborted);
			await refreshCurrent();
			toast.show("ok", t(state.lang, aborted ? "toast.aborted" : "toast.noActiveRun"));
		});
	}

	async function checkUpdate(force: boolean, silent: boolean) {
		if (state.checkingUpdate || state.installingUpdate) return;
		state.checkingUpdate = true;
		if (!silent) {
			state.updateNoticeVisible = true;
			state.updateDrawerOpen = true;
			state.installError = undefined;
		}
		render();
		try {
			const res = await app.callServerTool({ name: "update", arguments: { action: "check", force } });
			const errMsg = extractToolError(res);
			if (errMsg) {
				if (!silent) {
					state.updateInfo = {
						currentVersion: state.runningVersion,
						onDiskVersion: state.runningVersion,
						hasUpdate: false,
						repo: "hjd-hitsz/pi_partner",
						pluginRoot: "",
						installKind: "unknown",
						canAutoInstall: false,
						checkedAt: new Date().toISOString(),
						cached: false,
						error: errMsg,
					};
				}
				return;
			}
			if (res.structuredContent && "currentVersion" in res.structuredContent) {
				state.updateInfo = res.structuredContent as unknown as UpdateCheckResult;
				if (state.updateInfo.currentVersion) state.runningVersion = state.updateInfo.currentVersion;
				if (!silent) state.updateNoticeVisible = true;
			}
		} catch (err) {
			if (!silent) {
				state.updateInfo = {
					currentVersion: state.runningVersion,
					onDiskVersion: state.runningVersion,
					hasUpdate: false,
					repo: "hjd-hitsz/pi_partner",
					pluginRoot: "",
					installKind: "unknown",
					canAutoInstall: false,
					checkedAt: new Date().toISOString(),
					cached: false,
					error: err instanceof Error ? err.message : String(err),
				};
			}
		} finally {
			state.checkingUpdate = false;
			render();
		}
	}

	async function runUpgrade() {
		if (state.installingUpdate || state.checkingUpdate) return;
		state.installingUpdate = true;
		state.updateDrawerOpen = true;
		state.installError = undefined;
		state.installProgressMessage = undefined;
		render();
		try {
			const res = await app.callServerTool(
				{ name: "update", arguments: { action: "install" } },
				{
					timeout: UPDATE_INSTALL_TIMEOUT_MS,
					resetTimeoutOnProgress: true,
					maxTotalTimeout: UPDATE_INSTALL_MAX_TOTAL_TIMEOUT_MS,
					onprogress: (progress) => {
						const msg = typeof progress.message === "string" ? progress.message.trim() : "";
						if (msg && msg !== state.installProgressMessage) {
							state.installProgressMessage = msg;
							render();
						}
					},
				},
			);
			const errMsg = extractToolError(res);
			if (errMsg) {
				state.installError = errMsg;
			} else if (res.structuredContent && "upgraded" in res.structuredContent) {
				state.installResult = res.structuredContent as unknown as UpdateInstallResult;
				state.updateNoticeVisible = true;
				if (state.updateInfo) {
					state.updateInfo = {
						...state.updateInfo,
						onDiskVersion: state.installResult.installedVersion,
						pendingRestartVersion: state.installResult.installedVersion,
						hasUpdate: false,
					};
				}
			}
		} catch (err) {
			state.installError = err instanceof Error ? err.message : String(err);
		} finally {
			state.installingUpdate = false;
			state.installProgressMessage = undefined;
			render();
		}
	}

	async function copyWithFeedback(value: string, key: string) {
		if (!(await copyToClipboard(value))) return;
		state.copiedKey = key;
		if (state.copiedTimer !== undefined) window.clearTimeout(state.copiedTimer);
		state.copiedTimer = window.setTimeout(() => {
			state.copiedKey = null;
			render();
		}, 1600);
		render();
	}

	function openReleaseLink() {
		if (state.updateInfo?.releaseUrl) {
			void app.openLink({ url: state.updateInfo.releaseUrl }).catch(() => undefined);
		}
	}

	return {
		loadInspect,
		refreshCurrent,
		refreshAll,
		refreshWithToast,
		activateTab,
		selectSession,
		selectRun,
		toggleFileDiff,
		loadFullOutput,
		saveDefaultModel,
		applySessionModel,
		useSessionDefault,
		updateEnabledModels,
		compactSession,
		cancelQueuedCompact,
		createFork,
		switchBranch,
		deleteBranch,
		setWorktreeMode,
		applyWorktree,
		cleanupWorktree,
		resetSession,
		sendSteer,
		abortRun,
		checkUpdate,
		runUpgrade,
		copyWithFeedback,
		openReleaseLink,
	};
}
