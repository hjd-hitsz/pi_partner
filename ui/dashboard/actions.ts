import type { App } from "@modelcontextprotocol/ext-apps";
import type {
	InspectInfo,
	RunState,
	SessionSummary,
	ThinkingLevelValue,
	UpdateCheckResult,
	UpdateInstallResult,
} from "../../src/types.js";
import { formatCompactNumber, formatThinkingLevel, t } from "../i18n.js";
import { copyToClipboard, extractToolError } from "../shared/dom.js";
import { parseModelKey } from "../shared/format.js";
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
	refreshCurrent: () => Promise<void>;
	refreshAll: () => Promise<void>;
	refreshWithToast: () => Promise<void>;
	activateTab: (nextTab: DashboardTab, moveFocus?: boolean) => Promise<void>;
	selectSession: (cid: string) => Promise<void>;
	saveDefaultModel: (provider: string, model: string, thinkingLevel: ThinkingLevelValue) => Promise<void>;
	applySessionModel: () => Promise<void>;
	useSessionDefault: () => Promise<void>;
	updateEnabledModels: (args: Record<string, unknown>, toastBuilder: (res: Record<string, unknown>) => string) => Promise<void>;
	compactSession: () => Promise<void>;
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
}): DashboardActions {
	const { app, state, render, toast } = deps;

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
		const res = await app.callServerTool({
			name: "sessions",
			arguments: { action: "inspect", conversationId: state.selectedCid },
		});
		const errMsg = extractToolError(res);
		if (errMsg) throw new Error(errMsg);
		if (res.structuredContent) state.inspectData = res.structuredContent as unknown as InspectInfo;
	}

	async function refreshCurrent() {
		if (state.polling) return;
		state.polling = true;
		try {
			const [statusRes] = await Promise.all([
				app.callServerTool({ name: "status", arguments: { conversationId: state.selectedCid } }),
				loadInspect().catch(() => {}),
			]);
			state.activeRun =
				statusRes.structuredContent && "runId" in statusRes.structuredContent
					? (statusRes.structuredContent as unknown as RunState)
					: undefined;
			render();
		} finally {
			state.polling = false;
		}
	}

	async function refreshAll() {
		const [sessRes, modRes] = await Promise.all([
			app.callServerTool({ name: "sessions", arguments: { action: "list" } }),
			app.callServerTool({ name: "models", arguments: { action: "list", includeDisabled: true } }),
		]);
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
		state.sessionModelDirty = false;
		state.confirmReset = false;
		state.inspectData = undefined;
		state.openToolIds.clear();
		await refreshCurrent();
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
		await runBusy("compact", async () => {
			const res = await app.callServerTool({
				name: "sessions",
				arguments: { action: "compact", conversationId: state.selectedCid },
			});
			const errMsg = extractToolError(res);
			if (errMsg) throw new Error(errMsg);
			const tokens = (res.structuredContent as { tokensBefore?: number } | undefined)?.tokensBefore ?? 0;
			await refreshAll();
			toast.show("ok", t(state.lang, "toast.compacted", { tokens: formatCompactNumber(tokens) }));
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
			state.activeRun = undefined;
			state.inspectData = undefined;
			state.confirmReset = false;
			state.sessionModelDirty = false;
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
				arguments: { conversationId: state.selectedCid, message: msg, delivery: state.deliveryDraft },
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
			const res = await app.callServerTool({ name: "abort", arguments: { conversationId: state.selectedCid } });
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
		saveDefaultModel,
		applySessionModel,
		useSessionDefault,
		updateEnabledModels,
		compactSession,
		resetSession,
		sendSteer,
		abortRun,
		checkUpdate,
		runUpgrade,
		copyWithFeedback,
		openReleaseLink,
	};
}
