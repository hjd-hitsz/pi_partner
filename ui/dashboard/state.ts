import type {
	ContextUsageSnapshot,
	DefaultModelSource,
	FileDiffItem,
	InspectInfo,
	ModelInfo,
	RunState,
	SessionBranchMeta,
	SessionSummary,
	ThinkingLevelValue,
	UpdateCheckResult,
	UpdateInstallResult,
	WorktreeMode,
	WorktreeRecord,
} from "../../src/types.js";
import { getInitialLang, type Lang } from "../i18n.js";
import { clampThinkingToSupported, resolveThinkingCapabilities } from "../shared/thinking.js";

export const FOLLOW_DEFAULT_VALUE = "__default__";

export type DashboardTab = "live" | "context" | "models";

export type BusyAction =
	| "refresh"
	| "saveDefault"
	| "applyModel"
	| "useDefault"
	| "toggleModels"
	| "compact"
	| "cancelCompact"
	| "fork"
	| "switchBranch"
	| "deleteBranch"
	| "setWorktreeMode"
	| "applyWorktree"
	| "cleanupWorktree"
	| "reset"
	| "steer"
	| "abort"
	| null;

export interface DashboardState {
	lang: Lang;
	sessions: SessionSummary[];
	allModels: ModelInfo[];
	defaultModel: string | undefined;
	defaultSource: DefaultModelSource;
	defaultThinkingLevel: ThinkingLevelValue;
	enabledCount: number;
	totalCount: number;

	selectedCid: string | undefined;
	selectedRunId: string | undefined;
	activeRun: RunState | undefined;
	runs: RunState[];
	inspectData: InspectInfo | undefined;
	branches: SessionBranchMeta[];
	activeBranchId: string | undefined;
	worktreeMode: WorktreeMode;
	worktrees: WorktreeRecord[];
	contextUsage: ContextUsageSnapshot | undefined;
	tab: DashboardTab;
	polling: boolean;
	initialLoaded: boolean;

	runningVersion: string;
	updateInfo: UpdateCheckResult | undefined;
	installResult: UpdateInstallResult | undefined;
	checkingUpdate: boolean;
	installingUpdate: boolean;
	installProgressMessage: string | undefined;
	updateNoticeVisible: boolean;
	updateDrawerOpen: boolean;
	installError: string | undefined;

	sessionsPopoverOpen: boolean;
	moreMenuOpen: boolean;
	policyDrawerOpen: boolean;
	filesListOpen: boolean;
	taskPanelOpen: boolean;
	liveSnapshotRev: number;

	draftDefaultModel: string;
	draftDefaultThinking: ThinkingLevelValue;
	defaultDirty: boolean;

	draftSessionModel: string;
	draftSessionThinking: ThinkingLevelValue;
	sessionModelDirty: boolean;

	modelSearch: string;
	modelFilter: "all" | "enabled" | "disabled";

	steerDraft: string;
	deliveryDraft: "steer" | "followUp";
	forkLabelDraft: string;
	openToolIds: Set<string>;
	openThinkingIds: Set<string>;
	closedThinkingIds: Set<string>;
	openDiffFiles: Set<string>;
	diffCache: Record<string, Record<string, FileDiffItem>>;
	loadingDiffFiles: Set<string>;
	fullOutputByRun: Record<string, string>;
	loadingFullOutputRunId: string | null;
	confirmReset: boolean;
	busyAction: BusyAction;
	copiedKey: string | null;
	copiedTimer: number | undefined;
	pendingFocusSelector: string | null;
}

export function createDashboardState(version: string): DashboardState {
	return {
		lang: getInitialLang(),
		sessions: [],
		allModels: [],
		defaultModel: undefined,
		defaultSource: "none",
		defaultThinkingLevel: "medium",
		enabledCount: 0,
		totalCount: 0,

		selectedCid: undefined,
		selectedRunId: undefined,
		activeRun: undefined,
		runs: [],
		inspectData: undefined,
		branches: [],
		activeBranchId: undefined,
		worktreeMode: "smart",
		worktrees: [],
		contextUsage: undefined,
		tab: "live",
		polling: false,
		initialLoaded: false,

		runningVersion: version,
		updateInfo: undefined,
		installResult: undefined,
		checkingUpdate: false,
		installingUpdate: false,
		installProgressMessage: undefined,
		updateNoticeVisible: false,
		updateDrawerOpen: false,
		installError: undefined,

		sessionsPopoverOpen: false,
		moreMenuOpen: false,
		policyDrawerOpen: false,
		filesListOpen: false,
		taskPanelOpen: false,
		liveSnapshotRev: 0,

		draftDefaultModel: "",
		draftDefaultThinking: "medium",
		defaultDirty: false,

		draftSessionModel: FOLLOW_DEFAULT_VALUE,
		draftSessionThinking: "medium",
		sessionModelDirty: false,

		modelSearch: "",
		modelFilter: "all",

		steerDraft: "",
		deliveryDraft: "steer",
		forkLabelDraft: "",
		openToolIds: new Set<string>(),
		openThinkingIds: new Set<string>(),
		closedThinkingIds: new Set<string>(),
		openDiffFiles: new Set<string>(),
		diffCache: {},
		loadingDiffFiles: new Set<string>(),
		fullOutputByRun: {},
		loadingFullOutputRunId: null,
		confirmReset: false,
		busyAction: null,
		copiedKey: null,
		copiedTimer: undefined,
		pendingFocusSelector: null,
	};
}

export function getEnabledModels(s: DashboardState): ModelInfo[] {
	return s.allModels.filter((m) => m.enabled);
}

export function hydrateModelsState(s: DashboardState, payload: Record<string, unknown>): void {
	if (Array.isArray(payload.models)) {
		s.allModels = payload.models as ModelInfo[];
		s.enabledCount =
			typeof payload.enabledCount === "number"
				? payload.enabledCount
				: s.allModels.filter((m) => m.enabled !== false).length;
		s.totalCount = typeof payload.totalCount === "number" ? payload.totalCount : s.allModels.length;
	}
	if ("defaultModel" in payload) {
		s.defaultModel = typeof payload.defaultModel === "string" ? payload.defaultModel : undefined;
	}
	if (typeof payload.defaultSource === "string") {
		s.defaultSource = payload.defaultSource as DefaultModelSource;
	}
	if (typeof payload.defaultThinkingLevel === "string") {
		s.defaultThinkingLevel = payload.defaultThinkingLevel as ThinkingLevelValue;
	}
}

export function getEffectiveModelAndThinking(s: DashboardState) {
	const currentSession = s.sessions.find((item) => item.conversationId === s.selectedCid);
	const enabled = getEnabledModels(s);
	const fallbackModel = s.defaultModel ?? enabled[0]?.key ?? "";
	const isOverride = currentSession?.modelSource === "override" && Boolean(currentSession.overrideModel);
	const effectiveModel = s.activeRun?.model ?? currentSession?.model ?? fallbackModel;
	const effectiveThinking = (s.activeRun?.thinkingLevel ??
		currentSession?.thinkingLevel ??
		s.defaultThinkingLevel) as ThinkingLevelValue;
	const committedSessionModel = isOverride ? currentSession!.overrideModel! : FOLLOW_DEFAULT_VALUE;
	const committedSessionThinking = (
		isOverride
			? currentSession?.overrideThinkingLevel ?? currentSession?.thinkingLevel ?? s.defaultThinkingLevel
			: s.defaultThinkingLevel
	) as ThinkingLevelValue;

	return {
		currentSession,
		isOverride,
		effectiveModel,
		effectiveThinking,
		committedSessionModel,
		committedSessionThinking,
	};
}

export function syncDraftsFromEffective(s: DashboardState): void {
	const enabled = getEnabledModels(s);
	if (!s.defaultDirty) {
		s.draftDefaultModel = s.defaultModel ?? enabled[0]?.key ?? "";
		const caps = resolveThinkingCapabilities(s.allModels, s.draftDefaultModel);
		s.draftDefaultThinking = clampThinkingToSupported(s.defaultThinkingLevel, caps.levels);
	}
	if (!s.sessionModelDirty) {
		const { committedSessionModel, committedSessionThinking } = getEffectiveModelAndThinking(s);
		s.draftSessionModel = committedSessionModel;
		if (s.draftSessionModel !== FOLLOW_DEFAULT_VALUE) {
			const caps = resolveThinkingCapabilities(s.allModels, s.draftSessionModel);
			s.draftSessionThinking = clampThinkingToSupported(committedSessionThinking, caps.levels);
		} else {
			s.draftSessionThinking = committedSessionThinking;
		}
	}
}

export function getFilteredModels(s: DashboardState): ModelInfo[] {
	const q = s.modelSearch.trim().toLowerCase();
	return s.allModels.filter((m) => {
		if (s.modelFilter === "enabled" && !m.enabled) return false;
		if (s.modelFilter === "disabled" && m.enabled) return false;
		if (!q) return true;
		return (
			m.provider.toLowerCase().includes(q) ||
			m.id.toLowerCase().includes(q) ||
			m.name.toLowerCase().includes(q) ||
			m.key.toLowerCase().includes(q)
		);
	});
}
