export interface BridgeContext {
	conversationId: string;
	transcriptPath?: string;
	artifactDirectoryPath?: string;
	workspacePaths: string[];
	cwd: string;
	modelName?: string;
	lastUserInput?: string;
	stepIdx?: number;
	updatedAt: string;
}

export interface ToolTraceItem {
	id: string;
	name: string;
	argsPreview: string;
	status: "running" | "done" | "error";
	resultPreview?: string;
	startedAt: string;
	endedAt?: string;
}

export interface UsageSummary {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	totalTokens: number;
}

export interface RunState {
	runId: string;
	conversationId: string;
	status: "running" | "completed" | "failed" | "aborted";
	task: string;
	model?: string;
	thinkingLevel?: string;
	startedAt: string;
	endedAt?: string;
	syncedSteps: number;
	translatedMessages: number;
	toolTrace: ToolTraceItem[];
	outputText: string;
	modifiedFiles: string[];
	usage?: UsageSummary;
	error?: string;
	logPath: string;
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
	cwd: string;
	sessionFile: string;
	model?: string;
	modelSource?: ModelSource;
	overrideModel?: string;
	overrideThinkingLevel?: string;
	thinkingLevel?: string;
	lastSyncedStepIndex: number;
	lastRunStatus?: RunState["status"];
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

export interface InspectInfo {
	conversationId: string;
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
}

