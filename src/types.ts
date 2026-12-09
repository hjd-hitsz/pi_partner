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

export interface SessionSummary {
	conversationId: string;
	cwd: string;
	sessionFile: string;
	model?: string;
	thinkingLevel?: string;
	lastSyncedStepIndex: number;
	lastRunStatus?: RunState["status"];
	updatedAt: string;
}
