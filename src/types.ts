export interface BridgeContext {
	conversationId: string;
	transcriptPath?: string;
	artifactDirectoryPath?: string;
	workspacePaths: string[];
	cwd: string;
	modelName?: string;
	firstUserInput?: string;
	lastUserInput?: string;
	title?: string;
	stepIdx?: number;
	updatedAt: string;
}

export interface ToolTraceItem {
	id: string;
	seq?: number;
	turn?: number;
	name: string;
	argsPreview: string;
	status: "running" | "done" | "error";
	resultPreview?: string;
	startedAt: string;
	endedAt?: string;
}

export interface ThinkingTraceItem {
	id: string;
	seq: number;
	turn: number;
	text: string;
	totalChars: number;
	truncated?: boolean;
	redacted?: boolean;
	status: "streaming" | "done";
	startedAt: string;
	endedAt?: string;
	updatedAt: string;
}

export type RunActivityPhase =
	| "starting"
	| "waiting"
	| "thinking"
	| "calling_tool"
	| "running_tool"
	| "responding"
	| "retrying"
	| "compacting";

export interface RunLiveActivity {
	phase: RunActivityPhase;
	detail?: string;
	startedAt: string;
	updatedAt: string;
	turn: number;
}

export interface UsageSummary {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	totalTokens: number;
}

export type WorktreeMode = "smart" | "in_place" | "always";

export type UiLanguage = "en" | "zh";

export type WorktreeStatus = "active" | "ready" | "applied" | "cleaned" | "conflict";

export interface WorktreeRecord {
	runId: string;
	conversationId: string;
	branchId: string;
	repoRoot: string;
	primaryCwd: string;
	worktreeRoot: string;
	worktreeCwd: string;
	baselineSha: string;
	symlinkedDirs: string[];
	status: WorktreeStatus;
	createdAt: string;
	updatedAt: string;
	appliedAt?: string;
	cleanedAt?: string;
	conflictFiles?: string[];
}

export interface ContextUsageSnapshot {
	tokens: number | null;
	contextWindow: number | null;
	percent: number | null;
	level: "ok" | "warn" | "critical" | "unknown";
	pendingCompact: boolean;
	compactionCount: number;
	updatedAt: string;
}

export interface FileDiffItem {
	path: string;
	status: "A" | "M" | "D" | "R";
	additions: number;
	deletions: number;
	binary: boolean;
	truncated: boolean;
	patch: string;
}

export interface DiffSummary {
	isGitRepo: boolean;
	filesCount: number;
	totalAdditions: number;
	totalDeletions: number;
	truncated: boolean;
	files: FileDiffItem[];
}

export interface OutputPage {
	chunk: string;
	offset: number;
	limit: number;
	totalChars: number;
	hasMore: boolean;
	nextOffset: number;
}

export interface SessionBranchMeta {
	branchId: string;
	label: string;
	sessionFile: string;
	parentBranchId?: string;
	forkedFromLeafId?: string;
	createdAt: string;
	updatedAt: string;
	messageCount?: number;
	lastRunId?: string;
	lastRunStatus?: RunState["status"];
	isActive?: boolean;
	isRunning?: boolean;
}

export interface RunState {
	runId: string;
	conversationId: string;
	status: "running" | "completed" | "failed" | "aborted";
	task: string;
	label?: string;
	branchId?: string;
	executionMode?: "in_place" | "worktree";
	worktree?: WorktreeRecord;
	model?: string;
	thinkingLevel?: string;
	startedAt: string;
	endedAt?: string;
	syncedSteps: number;
	translatedMessages: number;
	toolTrace: ToolTraceItem[];
	thinkingTrace?: ThinkingTraceItem[];
	liveActivity?: RunLiveActivity;
	streamRev?: number;
	structureRev?: number;
	outputText: string;
	outputTotalChars?: number;
	outputTruncated?: boolean;
	outputNextOffset?: number;
	modifiedFiles: string[];
	diffSummary?: DiffSummary;
	usage?: UsageSummary;
	contextUsage?: ContextUsageSnapshot;
	compactedAfterRun?: boolean;
	error?: string;
	logPath: string;
}

export interface RunStreamDelta {
	delta: true;
	unchanged?: boolean;
	runId: string;
	conversationId: string;
	status: RunState["status"];
	streamRev: number;
	structureRev: number;
	thinkingDelta?: {
		id: string;
		append: string;
		totalChars: number;
		truncated?: boolean;
		updatedAt: string;
	};
	outputDelta?: {
		append: string;
		totalChars: number;
	};
	liveActivityUpdatedAt?: string;
}

export type ThinkingLevelValue = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export type ModelSource = "default" | "override";

export type DefaultModelSource = "configured" | "fallback" | "none";

export interface ModelInfo {
	provider: string;
	id: string;
	key: string;
	name: string;
	reasoning: boolean;
	supportedThinkingLevels: ThinkingLevelValue[];
	thinkingLevelsExact: boolean;
	contextWindow?: number;
	enabled: boolean;
	isDefault: boolean;
}

export interface ModelsSnapshot {
	models: ModelInfo[];
	defaultModel?: string;
	configuredDefaultModel?: string;
	defaultSource: DefaultModelSource;
	defaultThinkingLevel: ThinkingLevelValue;
	enabledCount: number;
	totalCount: number;
	disabledModels: string[];
}

export interface SessionSummary {
	conversationId: string;
	title?: string;
	cwd: string;
	sessionFile: string;
	model?: string;
	modelSource?: ModelSource;
	overrideModel?: string;
	overrideThinkingLevel?: string;
	thinkingLevel?: string;
	lastSyncedStepIndex: number;
	lastRunStatus?: RunState["status"];
	activeBranchId?: string;
	branchCount?: number;
	activeRunCount?: number;
	contextUsage?: ContextUsageSnapshot;
	updatedAt: string;
}

export type UpdateInstallKind = "installed-plugin" | "dev-repo" | "unknown";

export interface UpdateCheckResult {
	currentVersion: string;
	onDiskVersion: string;
	pendingRestartVersion?: string;
	latestVersion?: string;
	hasUpdate: boolean;
	repo: string;
	pluginRoot: string;
	installKind: UpdateInstallKind;
	canAutoInstall: boolean;
	cannotInstallReason?: string;
	releaseTag?: string;
	releaseName?: string;
	releaseNotes?: string;
	releaseUrl?: string;
	publishedAt?: string;
	assetName?: string;
	assetUrl?: string;
	assetSize?: number;
	sha256Url?: string;
	checkedAt: string;
	cached: boolean;
	error?: string;
}

export interface UpdateInstallResult {
	upgraded: boolean;
	previousVersion: string;
	installedVersion: string;
	method: "agy-cli" | "direct-swap";
	pluginRoot: string;
	releaseTag: string;
	releaseUrl?: string;
	restartRequired: boolean;
	restartHint: string;
}

export type SkillSourceTier =
	| "workspace-dir"
	| "workspace-plugin"
	| "workspace-config"
	| "global-dir"
	| "global-plugin"
	| "global-config";

export type SkillDecisionReason =
	| "allowed"
	| "frontmatter-allow"
	| "frontmatter-exclude"
	| "disable-model-invocation"
	| "self-plugin"
	| "builtin-host-skill"
	| "plugin-disabled"
	| "plugin-requires-mcp"
	| "host-tool-dependency"
	| "duplicate-shadowed";

export interface SkillAuditItem {
	name: string;
	description: string;
	filePath: string;
	dirPath: string;
	tier: SkillSourceTier;
	pluginName?: string;
	pluginHasMcp?: boolean;
	eligible: boolean;
	decisionLayer: 0 | 1 | 2 | 3;
	reason: SkillDecisionReason;
	matchedSignals: string[];
	shadowedBy?: string;
}

export interface SkillsSnapshot {
	cwd: string;
	configDir: string;
	fingerprint: string;
	loaded: SkillAuditItem[];
	excluded: SkillAuditItem[];
	loadedCount: number;
	excludedCount: number;
	totalCount: number;
	warnings: string[];
}

export interface InspectInfo {
	conversationId: string;
	title?: string;
	bridge?: BridgeContext;
	cursor: { lastSyncedStepIndex: number; artifactHashes?: Record<string, string> };
	persistedMessageCount: number;
	persistedPreview: Array<{ role: string; summary: string }>;
	pendingDeltaStats: {
		syncedSteps: number;
		mappedToolCalls: number;
		skippedEchoCalls: number;
		externalNotes: number;
		syncedArtifacts: number;
	};
	pendingPreview: Array<{ role: string; summary: string }>;
	skills?: SkillsSnapshot;
	activeBranchId?: string;
	branches?: SessionBranchMeta[];
	contextUsage?: ContextUsageSnapshot;
	worktreeMode?: WorktreeMode;
	uiLanguage?: UiLanguage;
	worktrees?: WorktreeRecord[];
}


