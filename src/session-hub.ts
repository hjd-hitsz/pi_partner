import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import {
	type AgentSession,
	createAgentSession,
	type ModelRuntime,
	SessionManager,
} from "@earendil-works/pi-coding-agent";
import { findGitRepoRoot } from "./antigravity-skills.js";
import { listBridgeContexts, readBridgeContext } from "./bridge.js";
import { BranchStore, MAIN_BRANCH_ID } from "./hub/branch-store.js";
import { buildContextUsageSnapshot } from "./hub/context-usage.js";
import { captureGitBaseline, computeNetDeltaDiff, type GitBaseline } from "./hub/git-diff.js";
import {
	applyModelToSession,
	clampThinking,
	resolveEffectiveDefault,
	resolveTargetModelForRun,
} from "./hub/model-policy.js";
import { ModelService } from "./hub/model-service.js";
import {
	DEFAULT_MAX_OUTPUT_CHARS,
	readFullOutput,
	saveFullOutput,
	sliceOutputPage,
	truncateMarkdownBlockSafe,
} from "./hub/output-paging.js";
import {
	buildInspectSnapshot,
	buildSkillSyncContext,
	DEFAULT_TOOLS,
	expandExplicitSkillPrompt,
	type ManagedSession,
	readSyncCursor,
	resolveSkillsSnapshot,
	summarize,
	type SyncCursor,
} from "./hub/session-helpers.js";
import { SessionTitleResolver } from "./hub/session-title.js";
import { RunTraceTracker } from "./hub/thinking-trace.js";
import { WorktreeManager } from "./hub/worktree-manager.js";
import { ModelConfigStore, modelKey } from "./model-config.js";
import {
	createIsolatedModelRuntime,
	createIsolatedResourceLoader,
	createIsolatedSettingsManager,
	getIsolatedPaths,
} from "./runtime.js";
import { RuntimeConfigStore } from "./runtime-config.js";
import { translateTranscriptDelta } from "./translator.js";
import type {
	ContextUsageSnapshot,
	InspectInfo,
	ModelInfo,
	ModelsSnapshot,
	OutputPage,
	RunState,
	RunStreamDelta,
	SessionBranchMeta,
	SessionSummary,
	SkillsSnapshot,
	ThinkingLevelValue,
	UiLanguage,
	WorktreeMode,
	WorktreeRecord,
} from "./types.js";

const MAX_RUNS_PER_CONV = 20;
const LIVE_DIFF_THROTTLE_MS = 1500;
const DEFAULT_STREAM_COALESCE_MS = 35;
const MAX_STREAM_WAIT_MS = 5000;

export class SessionHub {
	private paths = getIsolatedPaths();
	private modelConfig = new ModelConfigStore(this.paths);
	private runtimeConfig = new RuntimeConfigStore(this.paths);
	private branchStore = new BranchStore(this.paths);
	private worktreeManager = new WorktreeManager(this.paths);
	private titleResolver = new SessionTitleResolver();
	private runtimePromise?: Promise<ModelRuntime>;
	private managed = new Map<string, ManagedSession>();
	private runs = new Map<string, RunState>();
	private latestRunByConv = new Map<string, RunState>();
	private activeRunsByConv = new Map<string, Set<string>>();
	private runHistoryByConv = new Map<string, string[]>();
	private activeInPlaceByRepo = new Map<string, string>();
	private runCwds = new Map<string, string>();
	private runBaselines = new Map<string, GitBaseline>();
	private runSymlinks = new Map<string, ReadonlySet<string>>();
	private runTouchedFiles = new Map<string, Set<string>>();
	private runFullOutputs = new Map<string, string>();
	private pendingCompactKeys = new Set<string>();
	private runWaiters = new Map<string, Set<(structural: boolean) => void>>();
	private convWaiters = new Map<string, Set<(structural: boolean) => void>>();
	private runPromises = new Map<string, Promise<void>>();
	private runProgressListeners = new Map<string, Set<(info: { progress: number; message: string }) => void>>();
	private activeWatcherCounts = new Map<string, number>();
	private activeWaitCancelers = new Set<() => void>();

	private modelService = new ModelService({
		getModelRuntime: () => this.getModelRuntime(),
		modelConfig: this.modelConfig,
		listManagedSessions: () => [...this.managed.values()],
		resolveConversationId: (cid) => this.resolveConversationId(cid),
	});

	constructor() {
		try {
			this.worktreeManager.pruneOrphans();
		} catch {
			// Best-effort cleanup of stale worktree records on startup.
		}
	}

	private getModelRuntime(): Promise<ModelRuntime> {
		this.runtimePromise ??= createIsolatedModelRuntime(this.paths);
		return this.runtimePromise;
	}

	private resolveConversationId(conversationId?: string): string {
		if (conversationId) return conversationId;
		return readBridgeContext()?.conversationId ?? "default";
	}

	private managedKey(cid: string, branchId: string, cwd: string): string {
		return `${cid}::${branchId}::${path.resolve(cwd)}`;
	}

	private compactKey(cid: string, branchId: string): string {
		return `${cid}::${branchId}`;
	}

	private isBranchStreaming(cid: string, branchId: string): boolean {
		for (const entry of this.managed.values()) {
			if (entry.conversationId === cid && entry.branchId === branchId && entry.session.isStreaming) {
				return true;
			}
		}
		const activeIds = this.activeRunsByConv.get(cid);
		if (activeIds) {
			for (const rid of activeIds) {
				const r = this.runs.get(rid);
				if (r && r.status === "running" && (r.branchId ?? MAIN_BRANCH_ID) === branchId) {
					return true;
				}
			}
		}
		return false;
	}

	private runningBranchIdsForConv(cid: string): Set<string> {
		const out = new Set<string>();
		const activeIds = this.activeRunsByConv.get(cid);
		if (activeIds) {
			for (const rid of activeIds) {
				const r = this.runs.get(rid);
				if (r && r.status === "running") {
					out.add(r.branchId ?? MAIN_BRANCH_ID);
				}
			}
		}
		for (const entry of this.managed.values()) {
			if (entry.conversationId === cid && entry.session.isStreaming) {
				out.add(entry.branchId);
			}
		}
		return out;
	}

	private findManagedForBranch(cid: string, branchId: string, cwd?: string): ManagedSession | undefined {
		if (cwd) {
			const exact = this.managed.get(this.managedKey(cid, branchId, cwd));
			if (exact) return exact;
		}
		for (const entry of this.managed.values()) {
			if (entry.conversationId === cid && entry.branchId === branchId) {
				return entry;
			}
		}
		return undefined;
	}

	private disposeManagedWhere(predicate: (entry: ManagedSession) => boolean): void {
		for (const [k, entry] of this.managed.entries()) {
			if (predicate(entry)) {
				entry.session.dispose();
				this.managed.delete(k);
			}
		}
	}

	private resolveBranchContextUsage(
		cid: string,
		branchId: string,
		cwd?: string,
		fallbackWindow?: number,
	): ContextUsageSnapshot {
		const pendingCompact = this.pendingCompactKeys.has(this.compactKey(cid, branchId));
		const active = this.findManagedForBranch(cid, branchId, cwd);
		if (active) {
			return buildContextUsageSnapshot({
				session: active.session,
				contextWindow: active.session.model?.contextWindow ?? fallbackWindow,
				pendingCompact,
			});
		}
		const branchMeta = this.branchStore.getBranch(cid, branchId);
		if (fs.existsSync(branchMeta.sessionFile)) {
			try {
				const sm = SessionManager.open(branchMeta.sessionFile, this.paths.sessionsDir, cwd || process.cwd());
				return buildContextUsageSnapshot({
					sm,
					contextWindow: fallbackWindow,
					pendingCompact,
				});
			} catch {
				// Fall through to unknown snapshot.
			}
		}
		return buildContextUsageSnapshot({ contextWindow: fallbackWindow, pendingCompact });
	}

	private async syncAndOpen(opts: {
		conversationId?: string;
		branchId: string;
		cwd: string;
		provider?: string;
		model?: string;
		thinkingLevel?: ThinkingLevel;
		tools?: string[];
	}) {
		const cid = this.resolveConversationId(opts.conversationId);
		const bridge = readBridgeContext(cid === "default" ? undefined : cid) ?? readBridgeContext();
		const cwd = path.resolve(opts.cwd);
		const tools = opts.tools ?? DEFAULT_TOOLS;
		const toolsKey = tools.join(",");
		const mKey = this.managedKey(cid, opts.branchId, cwd);

		const existing = this.managed.get(mKey);
		if (existing?.session.isStreaming) {
			throw new Error(
				`Pi Partner already has an active run on branch ${opts.branchId} for conversation ${cid}. Use steer, status, or abort.`,
			);
		}

		const branchMeta = this.branchStore.getBranch(cid, opts.branchId);
		const modelRuntime = await this.getModelRuntime();
		const avail = await modelRuntime.getAvailable();
		const config = this.modelConfig.read();
		const { targetModel, effectiveThinking } = resolveTargetModelForRun(avail, config, cid, opts);

		const sm = existing
			? existing.session.sessionManager
			: SessionManager.open(branchMeta.sessionFile, this.paths.sessionsDir, cwd);
		const skillsSnapshot = resolveSkillsSnapshot(cwd);
		const skillSyncContext = buildSkillSyncContext(skillsSnapshot);
		const cursor = readSyncCursor(sm);
		const delta = translateTranscriptDelta({
			transcriptPath: bridge?.transcriptPath,
			artifactDirectoryPath: bridge?.artifactDirectoryPath,
			afterStepIndex: cursor.lastSyncedStepIndex,
			prevArtifactHashes: cursor.artifactHashes,
			fallbackModel: bridge?.modelName,
			skillSyncContext,
		});

		if (delta.messages.length > 0 || delta.lastStepIndex > cursor.lastSyncedStepIndex) {
			if (existing) {
				existing.session.dispose();
				this.managed.delete(mKey);
			}
			for (const msg of delta.messages) {
				sm.appendMessage(msg as Parameters<SessionManager["appendMessage"]>[0]);
			}
			sm.appendCustomEntry("pi-partner-sync", {
				lastSyncedStepIndex: delta.lastStepIndex,
				artifactHashes: delta.artifactHashes,
			} satisfies SyncCursor);
		}

		const current = this.managed.get(mKey);
		if (
			current &&
			current.cwd === cwd &&
			current.toolsKey === toolsKey &&
			current.skillsFingerprint === skillsSnapshot.fingerprint
		) {
			await applyModelToSession(current.session, targetModel, effectiveThinking as ThinkingLevelValue);
			return { cid, branchId: opts.branchId, cwd, session: current.session, delta, skillsSnapshot };
		}

		if (current) {
			current.session.dispose();
			this.managed.delete(mKey);
		}

		const settingsManager = createIsolatedSettingsManager(cwd, this.paths);
		const resourceLoader = await createIsolatedResourceLoader(cwd, this.paths.agentDir, skillsSnapshot);
		const { session } = await createAgentSession({
			cwd,
			agentDir: this.paths.agentDir,
			modelRuntime,
			model: targetModel,
			thinkingLevel: effectiveThinking,
			tools,
			resourceLoader,
			sessionManager: sm,
			settingsManager,
		});

		if (!session.model) {
			session.dispose();
			throw new Error("No authenticated Pi model available. Configure a model/key in ~/.pi/agent/models.json or auth.json.");
		}
		await applyModelToSession(session, targetModel, effectiveThinking as ThinkingLevelValue);

		this.managed.set(mKey, {
			conversationId: cid,
			branchId: opts.branchId,
			session,
			cwd,
			toolsKey,
			skillsFingerprint: skillsSnapshot.fingerprint,
			skillsSnapshot,
		});
		return { cid, branchId: opts.branchId, cwd, session, delta, skillsSnapshot };
	}

	async execute(params: {
		task: string;
		conversationId?: string;
		cwd?: string;
		mode?: "sync" | "async";
		waitSeconds?: number;
		waitMs?: number;
		provider?: string;
		model?: string;
		thinkingLevel?: ThinkingLevel;
		tools?: string[];
		label?: string;
		branchId?: string;
		fork?: boolean;
		forkLabel?: string;
		worktree?: boolean | "auto";
		maxOutputChars?: number;
		signal?: AbortSignal;
		onProgress?: (info: { progress: number; message: string }) => void;
	}): Promise<RunState> {
		if (params.signal?.aborted) {
			throw new Error("Pi Partner execution was aborted before start.");
		}

		const cid = this.resolveConversationId(params.conversationId);
		const bridge = readBridgeContext(cid === "default" ? undefined : cid) ?? readBridgeContext();
		const primaryCwd = path.resolve(params.cwd || bridge?.cwd || process.cwd());
		const repoRoot = findGitRepoRoot(primaryCwd);
		const repoLockKey = repoRoot || primaryCwd;
		const repoBusyInPlace = this.activeInPlaceByRepo.has(repoLockKey);

		const effectivePolicy: WorktreeMode =
			typeof params.worktree === "boolean"
				? params.worktree
					? "always"
					: "in_place"
				: this.runtimeConfig.read().worktreeMode;

		if (effectivePolicy === "in_place" && repoBusyInPlace) {
			const holder = this.activeInPlaceByRepo.get(repoLockKey);
			throw new Error(
				`Workspace already has an active in-place run (${holder}). Wait for completion or pass worktree=true for isolated concurrent execution.`,
			);
		}
		if (effectivePolicy === "smart" && repoBusyInPlace && !repoRoot) {
			const holder = this.activeInPlaceByRepo.get(repoLockKey);
			throw new Error(
				`Non-Git workspace already has an active in-place run (${holder}). Wait for it to finish before starting another.`,
			);
		}

		const useWorktree = effectivePolicy === "always" || (effectivePolicy === "smart" && repoBusyInPlace);
		const runId = randomUUID().slice(0, 8);

		// Resolve branch & fork (auto-fork if requested or if target branch is already streaming)
		const baseBranchId = params.branchId ?? this.branchStore.getActiveBranchId(cid);
		this.branchStore.getBranch(cid, baseBranchId);

		let targetBranchId = baseBranchId;
		if (params.fork) {
			const forked = this.branchStore.forkBranch(cid, {
				fromBranchId: baseBranchId,
				label: params.forkLabel ?? params.label,
				cwd: primaryCwd,
				setActive: false,
			});
			targetBranchId = forked.branchId;
		} else if (this.isBranchStreaming(cid, baseBranchId)) {
			const forked = this.branchStore.forkBranch(cid, {
				fromBranchId: baseBranchId,
				label: params.label || `worker-${runId}`,
				cwd: primaryCwd,
				setActive: false,
			});
			targetBranchId = forked.branchId;
		}

		let inPlaceLockReserved = false;
		let wtRecord: WorktreeRecord | undefined;
		let baseline: GitBaseline;
		let runCwd: string;
		let ignoredDirs: ReadonlySet<string> = new Set();

		try {
			if (useWorktree) {
				const wt = this.worktreeManager.createWorktree({
					primaryCwd,
					runId,
					conversationId: cid,
					branchId: targetBranchId,
					copyDirty: !repoBusyInPlace,
				});
				wtRecord = wt.record;
				baseline = wt.baseline;
				runCwd = wtRecord.worktreeCwd;
				ignoredDirs = new Set(wtRecord.symlinkedDirs);
			} else {
				this.activeInPlaceByRepo.set(repoLockKey, runId);
				inPlaceLockReserved = true;
				runCwd = primaryCwd;
				baseline = captureGitBaseline(primaryCwd);
			}
		} catch (err) {
			if (inPlaceLockReserved && this.activeInPlaceByRepo.get(repoLockKey) === runId) {
				this.activeInPlaceByRepo.delete(repoLockKey);
			}
			throw err;
		}

		const logPath = path.join(this.paths.logsDir, `${runId}.log`);
		const touchedByPi = new Set<string>();
		const prevLatest = this.latestRunByConv.get(cid);

		const run: RunState = {
			runId,
			conversationId: cid,
			status: "running",
			task: params.task,
			...(params.label?.trim() ? { label: params.label.trim() } : {}),
			branchId: targetBranchId,
			executionMode: useWorktree ? "worktree" : "in_place",
			...(wtRecord ? { worktree: wtRecord } : {}),
			model: params.provider && params.model ? `${params.provider}/${params.model}` : params.model,
			thinkingLevel: params.thinkingLevel,
			startedAt: new Date().toISOString(),
			syncedSteps: 0,
			translatedMessages: 0,
			toolTrace: [],
			thinkingTrace: [],
			streamRev: 1,
			structureRev: 1,
			outputText: "",
			modifiedFiles: [],
			logPath,
		};
		const traceTracker = new RunTraceTracker(run);

		this.runs.set(runId, run);
		this.latestRunByConv.set(cid, run);
		this.runCwds.set(runId, runCwd);
		this.runBaselines.set(runId, baseline);
		this.runSymlinks.set(runId, ignoredDirs);
		this.runTouchedFiles.set(runId, touchedByPi);

		const history = this.runHistoryByConv.get(cid) ?? [];
		history.unshift(runId);
		if (history.length > MAX_RUNS_PER_CONV) history.length = MAX_RUNS_PER_CONV;
		this.runHistoryByConv.set(cid, history);

		let activeSet = this.activeRunsByConv.get(cid);
		if (!activeSet) {
			activeSet = new Set<string>();
			this.activeRunsByConv.set(cid, activeSet);
		}
		activeSet.add(runId);
		this.notifyRunUpdate(run, true);

		let session: AgentSession;
		let delta: ReturnType<typeof translateTranscriptDelta>;
		let skillsSnapshot: SkillsSnapshot;
		try {
			({ session, delta, skillsSnapshot } = await this.syncAndOpen({
				conversationId: cid,
				branchId: targetBranchId,
				cwd: runCwd,
				provider: params.provider,
				model: params.model,
				thinkingLevel: params.thinkingLevel,
				tools: params.tools,
			}));
		} catch (err) {
			activeSet.delete(runId);
			if (activeSet.size === 0) this.activeRunsByConv.delete(cid);
			if (inPlaceLockReserved && this.activeInPlaceByRepo.get(repoLockKey) === runId) {
				this.activeInPlaceByRepo.delete(repoLockKey);
			}
			if (wtRecord) {
				try {
					this.worktreeManager.cleanupWorktree(runId, { force: true });
				} catch {
					// Ignore cleanup errors on startup failure.
				}
			}
			this.runs.delete(runId);
			this.runCwds.delete(runId);
			this.runBaselines.delete(runId);
			this.runSymlinks.delete(runId);
			this.runTouchedFiles.delete(runId);
			const hIdx = history.indexOf(runId);
			if (hIdx !== -1) history.splice(hIdx, 1);
			if (prevLatest) this.latestRunByConv.set(cid, prevLatest);
			else this.latestRunByConv.delete(cid);
			this.wakeWaiters(runId, cid, true);
			throw err;
		}

		run.model = session.model ? `${session.model.provider}/${session.model.id}` : run.model;
		run.thinkingLevel = session.thinkingLevel;
		run.syncedSteps = delta.stats.syncedSteps;
		run.translatedMessages = delta.messages.length;
		run.contextUsage = buildContextUsageSnapshot({
			session,
			contextWindow: session.model?.contextWindow,
			pendingCompact: this.pendingCompactKeys.has(this.compactKey(cid, targetBranchId)),
		});
		this.branchStore.recordRun(cid, targetBranchId, runId, "running");
		this.notifyRunUpdate(run, true);

		const logStream = fs.createWriteStream(logPath, { flags: "a" });
		const log = (line: string) => logStream.write(`[${new Date().toISOString()}] ${line}\n`);
		log(
			`RUN ${runId} cid=${cid} branch=${targetBranchId} mode=${run.executionMode} cwd=${runCwd} model=${run.model} syncedSteps=${run.syncedSteps}`,
		);

		let progressStep = 0;
		const emitProgress = (message: string) => {
			const listeners = this.runProgressListeners.get(runId);
			if (!listeners || listeners.size === 0) return;
			for (const listener of [...listeners]) {
				try {
					listener({ progress: progressStep, message });
				} catch {
					// Ignore progress notification transport failures.
				}
			}
		};

		let assistantAborted = false;
		let lastDiffSyncMs = 0;
		let lastThinkingProgressMs = 0;
		let rawOutputAccumulator = "";

		const refreshLiveDiff = () => {
			const now = Date.now();
			if (now - lastDiffSyncMs < LIVE_DIFF_THROTTLE_MS) return;
			lastDiffSyncMs = now;
			try {
				const net = computeNetDeltaDiff(runCwd, baseline, touchedByPi, { ignoredDirs });
				run.modifiedFiles = net.modifiedFiles;
				run.diffSummary = net.diffSummary;
			} catch {
				// Ignore transient git lock during live execution.
			}
		};

		const unsub = session.subscribe((event) => {
			const traceUpdate = traceTracker.handleEvent(event);
			let isStructural = Boolean(traceUpdate.structuralChange);
			let hasUpdate = Boolean(
				traceUpdate.thinkingStarted ||
					traceUpdate.thinkingDelta ||
					traceUpdate.structuralChange ||
					traceUpdate.activityTouched,
			);

			if (traceUpdate.thinkingStarted) {
				lastThinkingProgressMs = Date.now();
				emitProgress("Thinking...");
				log(`THINKING_START turn=${traceTracker.currentTurn()}`);
			} else if (traceUpdate.thinkingDelta) {
				const nowMs = Date.now();
				if (nowMs - lastThinkingProgressMs >= 5000) {
					lastThinkingProgressMs = nowMs;
					emitProgress("Thinking...");
				}
			}

			if (event.type === "message_update" && event.assistantMessageEvent.type === "thinking_end") {
				const chars = event.assistantMessageEvent.content?.length ?? 0;
				if (chars > 0) log(`THINKING_END turn=${traceTracker.currentTurn()} chars=${chars}`);
			} else if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
				const wasEmpty = rawOutputAccumulator.length === 0;
				rawOutputAccumulator += event.assistantMessageEvent.delta;
				run.outputText = rawOutputAccumulator;
				if (event.assistantMessageEvent.delta.length > 0) {
					hasUpdate = true;
					if (wasEmpty) isStructural = true;
				}
			} else if (event.type === "tool_execution_start") {
				const args = (event.args ?? {}) as Record<string, unknown>;
				if ((event.toolName === "edit" || event.toolName === "write") && typeof args.path === "string") {
					touchedByPi.add(args.path);
				}
				const preview = summarize(args);
				run.toolTrace.push({
					id: event.toolCallId,
					seq: traceTracker.nextSeq(),
					turn: traceTracker.currentTurn(),
					name: event.toolName,
					argsPreview: preview,
					status: "running",
					startedAt: new Date().toISOString(),
				});
				progressStep++;
				emitProgress(`Running ${event.toolName}: ${summarize(args, 120)}`);
				log(`TOOL_START ${event.toolName} ${preview}`);
				hasUpdate = true;
				isStructural = true;
			} else if (event.type === "tool_execution_end") {
				const item = run.toolTrace.find((t) => t.id === event.toolCallId);
				const resPreview = summarize(event.result, 400);
				if (item) {
					item.status = event.isError ? "error" : "done";
					item.resultPreview = resPreview;
					item.endedAt = new Date().toISOString();
				}
				if (event.toolName === "edit" || event.toolName === "write" || event.toolName === "bash") {
					refreshLiveDiff();
				}
				emitProgress(`Finished ${event.toolName} (${event.isError ? "error" : "ok"})`);
				log(`TOOL_END ${event.toolName} error=${event.isError} ${resPreview}`);
				hasUpdate = true;
				isStructural = true;
			} else if (event.type === "message_end" && event.message.role === "assistant") {
				const msg = event.message as AssistantMessage;
				run.usage = {
					input: (run.usage?.input ?? 0) + msg.usage.input,
					output: (run.usage?.output ?? 0) + msg.usage.output,
					cacheRead: (run.usage?.cacheRead ?? 0) + msg.usage.cacheRead,
					cacheWrite: (run.usage?.cacheWrite ?? 0) + msg.usage.cacheWrite,
					totalTokens: (run.usage?.totalTokens ?? 0) + msg.usage.totalTokens,
				};
				if (msg.stopReason === "aborted") assistantAborted = true;
				if (msg.stopReason === "error" && msg.errorMessage) run.error = msg.errorMessage;
				run.contextUsage = buildContextUsageSnapshot({
					session,
					contextWindow: session.model?.contextWindow,
					pendingCompact: this.pendingCompactKeys.has(this.compactKey(cid, targetBranchId)),
				});
				hasUpdate = true;
				isStructural = true;
			}

			if (hasUpdate) {
				this.notifyRunUpdate(run, isStructural);
			}
		});

		const runPromise = (async () => {
			try {
				if (params.signal?.aborted) {
					run.status = "aborted";
				} else {
					const effectivePrompt = expandExplicitSkillPrompt(params.task, skillsSnapshot);
					await session.prompt(effectivePrompt, { expandPromptTemplates: false });
				}

				const fullOutput = session.getLastAssistantText() || rawOutputAccumulator || run.outputText;
				this.runFullOutputs.set(runId, fullOutput);
				try {
					saveFullOutput(this.paths.logsDir, runId, fullOutput);
				} catch {
					// Keep full output in memory even if disk write fails.
				}

				const paged = truncateMarkdownBlockSafe(
					fullOutput,
					params.maxOutputChars ?? DEFAULT_MAX_OUTPUT_CHARS,
				);
				run.outputText = paged.preview;
				run.outputTotalChars = paged.totalChars;
				run.outputTruncated = paged.truncated;
				run.outputNextOffset = paged.nextOffset;

				const net = computeNetDeltaDiff(runCwd, baseline, touchedByPi, { ignoredDirs });
				run.modifiedFiles = net.modifiedFiles;
				run.diffSummary = net.diffSummary;

				if (run.status === "running") {
					run.status = assistantAborted ? "aborted" : run.error ? "failed" : "completed";
				}

				if (wtRecord) {
					run.worktree = this.worktreeManager.markStatus(runId, "ready") ?? wtRecord;
				}

				const cKey = this.compactKey(cid, targetBranchId);
				if (run.status === "completed" && this.pendingCompactKeys.has(cKey)) {
					this.pendingCompactKeys.delete(cKey);
					try {
						await session.compact();
						run.compactedAfterRun = true;
					} catch (compactErr) {
						log(`QUEUED_COMPACT_ERROR ${compactErr instanceof Error ? compactErr.message : String(compactErr)}`);
					}
				}

				run.contextUsage = buildContextUsageSnapshot({
					session,
					contextWindow: session.model?.contextWindow,
					pendingCompact: this.pendingCompactKeys.has(cKey),
				});
				this.branchStore.recordRun(cid, targetBranchId, runId, run.status);
				log(`DONE status=${run.status}\n${fullOutput}`);
			} catch (err) {
				run.status = run.status === "aborted" ? "aborted" : "failed";
				run.error = err instanceof Error ? err.message : String(err);
				const fullOutput = rawOutputAccumulator || run.outputText;
				if (fullOutput) {
					this.runFullOutputs.set(runId, fullOutput);
					try {
						saveFullOutput(this.paths.logsDir, runId, fullOutput);
					} catch {
						// Ignore disk error.
					}
					const paged = truncateMarkdownBlockSafe(
						fullOutput,
						params.maxOutputChars ?? DEFAULT_MAX_OUTPUT_CHARS,
					);
					run.outputText = paged.preview;
					run.outputTotalChars = paged.totalChars;
					run.outputTruncated = paged.truncated;
					run.outputNextOffset = paged.nextOffset;
				}
				if (wtRecord) {
					run.worktree = this.worktreeManager.markStatus(runId, "ready") ?? wtRecord;
				}
				this.branchStore.recordRun(cid, targetBranchId, runId, run.status);
				log(`ERROR ${run.error}`);
			} finally {
				traceTracker.finish();
				if (inPlaceLockReserved && this.activeInPlaceByRepo.get(repoLockKey) === runId) {
					this.activeInPlaceByRepo.delete(repoLockKey);
				}
				const setForConv = this.activeRunsByConv.get(cid);
				if (setForConv) {
					setForConv.delete(runId);
					if (setForConv.size === 0) this.activeRunsByConv.delete(cid);
				}
				run.endedAt = new Date().toISOString();
				this.notifyRunUpdate(run, true);
				emitProgress(`Completed run ${runId} [${run.status}]`);
				this.runPromises.delete(runId);
				this.runProgressListeners.delete(runId);
				this.activeWatcherCounts.delete(runId);
				unsub();
				logStream.end();
			}
		})();

		this.runPromises.set(runId, runPromise);

		if (params.mode === "async") return structuredClone(run);

		return this.awaitRunOrTimer(runId, {
			waitSeconds: params.waitSeconds,
			waitMs: params.waitMs,
			signal: params.signal,
			onProgress: params.onProgress,
			initialProgressMessage: `Started Pi Partner run ${runId} (${run.model ?? "default"}, branch=${targetBranchId})`,
		});
	}

	private async awaitRunOrTimer(
		runId: string,
		opts?: {
			waitSeconds?: number;
			waitMs?: number;
			signal?: AbortSignal;
			onProgress?: (info: { progress: number; message: string }) => void;
			initialProgressMessage?: string;
		},
	): Promise<RunState> {
		const run = this.runs.get(runId);
		if (!run) throw new Error(`Run not found: ${runId}`);

		const runPromise = this.runPromises.get(runId);
		if (run.status !== "running" || !runPromise) {
			return structuredClone(run);
		}

		let listeners = this.runProgressListeners.get(runId);
		if (!listeners) {
			listeners = new Set();
			this.runProgressListeners.set(runId, listeners);
		}
		if (opts?.onProgress) {
			listeners.add(opts.onProgress);
			if (opts.initialProgressMessage) {
				try {
					opts.onProgress({ progress: 0, message: opts.initialProgressMessage });
				} catch {
					// Ignore progress notification transport failures.
				}
			}
		}

		const onSignalAbort = () => {
			void this.abort(run.conversationId, runId).catch(() => undefined);
		};
		if (opts?.signal) {
			if (opts.signal.aborted) onSignalAbort();
			else opts.signal.addEventListener("abort", onSignalAbort, { once: true });
		}

		this.activeWatcherCounts.set(runId, (this.activeWatcherCounts.get(runId) ?? 0) + 1);

		const timeoutMs =
			opts?.waitMs !== undefined
				? Math.max(1, opts.waitMs)
				: opts?.waitSeconds !== undefined
					? Math.max(1, opts.waitSeconds) * 1000
					: undefined;

		let timer: ReturnType<typeof setTimeout> | undefined;
		let cancelWait: (() => void) | undefined;
		let runSettled = false;
		const trackedRun = runPromise.finally(() => {
			runSettled = true;
		});

		try {
			if (timeoutMs !== undefined) {
				await Promise.race([
					trackedRun,
					new Promise<void>((resolve) => {
						cancelWait = () => {
							if (timer !== undefined) {
								clearTimeout(timer);
								timer = undefined;
							}
							resolve();
						};
						this.activeWaitCancelers.add(cancelWait);
						timer = setTimeout(cancelWait, timeoutMs);
					}),
				]);
			} else {
				await trackedRun;
			}
		} finally {
			if (timer !== undefined) clearTimeout(timer);
			if (cancelWait) this.activeWaitCancelers.delete(cancelWait);
			opts?.signal?.removeEventListener("abort", onSignalAbort);
			if (opts?.onProgress) {
				listeners.delete(opts.onProgress);
				if (listeners.size === 0) this.runProgressListeners.delete(runId);
			}
			const nextCount = (this.activeWatcherCounts.get(runId) ?? 1) - 1;
			if (nextCount <= 0) this.activeWatcherCounts.delete(runId);
			else this.activeWatcherCounts.set(runId, nextCount);
		}

		if (!runSettled && run.status === "running") {
			const runCwd = this.runCwds.get(runId);
			const baseline = this.runBaselines.get(runId);
			if (runCwd && baseline && run.worktree?.status !== "cleaned" && fs.existsSync(runCwd)) {
				try {
					const touched = this.runTouchedFiles.get(runId) ?? new Set<string>();
					const ignoredDirs = this.runSymlinks.get(runId);
					const net = computeNetDeltaDiff(runCwd, baseline, touched, { ignoredDirs });
					run.modifiedFiles = net.modifiedFiles;
					run.diffSummary = net.diffSummary;
				} catch {
					// Ignore transient git lock during live execution.
				}
			}
		}

		return structuredClone(run);
	}

	async wait(params: {
		conversationId?: string;
		runId?: string;
		waitSeconds?: number;
		waitMs?: number;
		signal?: AbortSignal;
		onProgress?: (info: { progress: number; message: string }) => void;
	}): Promise<RunState> {
		if (params.signal?.aborted) {
			throw new Error("Pi Partner wait was aborted before start.");
		}
		const { cid, run } = this.resolveTargetRunOrSession(params.conversationId, params.runId);
		if (!run) {
			throw new Error(`No Pi Partner run found for conversation ${cid}${params.runId ? ` (run ${params.runId})` : ""}.`);
		}
		return this.awaitRunOrTimer(run.runId, {
			waitSeconds: params.waitSeconds,
			waitMs: params.waitMs,
			signal: params.signal,
			onProgress: params.onProgress,
			initialProgressMessage: `Watching Pi Partner run ${run.runId} (${run.model ?? "default"})`,
		});
	}

	private wakeWaiters(runId: string, conversationId: string, structural: boolean): void {
		const runSet = this.runWaiters.get(runId);
		if (runSet) {
			for (const cb of [...runSet]) cb(structural);
		}
		const convSet = this.convWaiters.get(conversationId);
		if (convSet) {
			for (const cb of [...convSet]) cb(structural);
		}
	}

	private notifyRunUpdate(run: RunState, structural: boolean): void {
		run.streamRev = (run.streamRev ?? 0) + 1;
		if (structural) {
			run.structureRev = (run.structureRev ?? 0) + 1;
		}
		this.wakeWaiters(run.runId, run.conversationId, structural);
	}

	async waitForRunUpdate(
		conversationId?: string,
		runId?: string,
		opts?: {
			sinceRev?: number;
			waitMs?: number;
			coalesceMs?: number;
			signal?: AbortSignal;
		},
	): Promise<void> {
		const waitMs = Math.max(0, Math.min(MAX_STREAM_WAIT_MS, Math.floor(opts?.waitMs ?? 0)));
		if (waitMs <= 0 || opts?.signal?.aborted) return;

		const cid = runId ? this.runs.get(runId)?.conversationId : this.resolveConversationId(conversationId);
		const target = runId ? this.runs.get(runId) : cid ? this.latestRunByConv.get(cid) : undefined;
		if (target) {
			if (target.status !== "running") return;
			if (opts?.sinceRev !== undefined && (target.streamRev ?? 0) > opts.sinceRev) return;
		} else if (runId || !cid) {
			return;
		}

		const coalesceMs = Math.max(0, Math.min(200, Math.floor(opts?.coalesceMs ?? DEFAULT_STREAM_COALESCE_MS)));

		await new Promise<void>((resolve) => {
			let settled = false;
			let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
			let coalesceTimer: ReturnType<typeof setTimeout> | undefined;

			const waiterMap = target ? this.runWaiters : this.convWaiters;
			const waiterKey = target ? target.runId : cid!;

			const cleanup = () => {
				if (settled) return;
				settled = true;
				if (timeoutTimer !== undefined) clearTimeout(timeoutTimer);
				if (coalesceTimer !== undefined) clearTimeout(coalesceTimer);
				const set = waiterMap.get(waiterKey);
				if (set) {
					set.delete(onNotify);
					if (set.size === 0) waiterMap.delete(waiterKey);
				}
				opts?.signal?.removeEventListener("abort", onAbort);
				resolve();
			};

			const onAbort = () => cleanup();

			const onNotify = (structural: boolean) => {
				if (settled) return;
				if (structural || coalesceMs <= 0) {
					cleanup();
					return;
				}
				if (coalesceTimer === undefined) {
					coalesceTimer = setTimeout(cleanup, coalesceMs);
				}
			};

			let set = waiterMap.get(waiterKey);
			if (!set) {
				set = new Set();
				waiterMap.set(waiterKey, set);
			}
			set.add(onNotify);
			opts?.signal?.addEventListener("abort", onAbort, { once: true });
			timeoutTimer = setTimeout(cleanup, waitMs);
		});
	}

	getStatusDelta(
		conversationId?: string,
		runId?: string,
		opts?: {
			sinceRev?: number;
			sinceStructureRev?: number;
			thinkingId?: string;
			thinkingChars?: number;
			outputChars?: number;
		},
	): RunStreamDelta | undefined {
		if (opts?.sinceRev === undefined || opts?.sinceStructureRev === undefined) return undefined;
		const r = runId
			? this.runs.get(runId)
			: this.latestRunByConv.get(this.resolveConversationId(conversationId));
		if (!r || r.status !== "running") return undefined;

		const streamRev = r.streamRev ?? 0;
		const structureRev = r.structureRev ?? 0;
		if (structureRev !== opts.sinceStructureRev) return undefined;

		if (streamRev === opts.sinceRev) {
			return {
				delta: true,
				unchanged: true,
				runId: r.runId,
				conversationId: r.conversationId,
				status: r.status,
				streamRev,
				structureRev,
			};
		}

		let thinkingDelta: RunStreamDelta["thinkingDelta"];
		const activeThinking = r.thinkingTrace?.find((item) => item.status === "streaming");
		if (activeThinking) {
			if (opts.thinkingId !== activeThinking.id || typeof opts.thinkingChars !== "number") {
				return undefined;
			}
			if (opts.thinkingChars > activeThinking.totalChars) return undefined;
			const deltaLen = activeThinking.totalChars - opts.thinkingChars;
			if (deltaLen > activeThinking.text.length) return undefined;
			if (deltaLen > 0) {
				thinkingDelta = {
					id: activeThinking.id,
					append: activeThinking.text.slice(activeThinking.text.length - deltaLen),
					totalChars: activeThinking.totalChars,
					...(activeThinking.truncated ? { truncated: true } : {}),
					updatedAt: activeThinking.updatedAt,
				};
			}
		} else if (opts.thinkingId) {
			return undefined;
		}

		let outputDelta: RunStreamDelta["outputDelta"];
		const prevOutputChars = opts.outputChars ?? 0;
		if (r.outputText.length < prevOutputChars) return undefined;
		if (r.outputText.length > prevOutputChars) {
			outputDelta = {
				append: r.outputText.slice(prevOutputChars),
				totalChars: r.outputText.length,
			};
		}

		return {
			delta: true,
			runId: r.runId,
			conversationId: r.conversationId,
			status: r.status,
			streamRev,
			structureRev,
			...(thinkingDelta ? { thinkingDelta } : {}),
			...(outputDelta ? { outputDelta } : {}),
			...(r.liveActivity?.updatedAt ? { liveActivityUpdatedAt: r.liveActivity.updatedAt } : {}),
		};
	}

	getConversationRuns(conversationId?: string): RunState[] {
		const cid = this.resolveConversationId(conversationId);
		const ids = this.runHistoryByConv.get(cid) ?? [];
		const out: RunState[] = [];
		for (const rid of ids) {
			const r = this.runs.get(rid);
			if (r) out.push(structuredClone(r));
		}
		return out;
	}

	getStatus(
		conversationId?: string,
		runId?: string,
		opts?: {
			includeDiff?: boolean;
			diffFile?: string;
			offset?: number;
			limit?: number;
			includeRuns?: boolean;
		},
	): (RunState & { outputPage?: OutputPage; runs?: RunState[] }) | undefined {
		const r = runId
			? this.runs.get(runId)
			: this.latestRunByConv.get(this.resolveConversationId(conversationId));
		if (!r) return undefined;

		const cloned: RunState & { outputPage?: OutputPage; runs?: RunState[] } = structuredClone(r);
		const baseline = this.runBaselines.get(r.runId);
		const ignoredDirs = this.runSymlinks.get(r.runId);
		const runCwd = this.runCwds.get(r.runId);

		if (opts?.includeDiff || opts?.diffFile) {
			if (runCwd && baseline && r.worktree?.status !== "cleaned" && fs.existsSync(runCwd)) {
				const touched = this.runTouchedFiles.get(r.runId) ?? new Set<string>();
				if (opts.diffFile) {
					const single = computeNetDeltaDiff(runCwd, baseline, touched, {
						ignoredDirs,
						targetFile: opts.diffFile,
					});
					const foundFile = single.diffSummary.files[0];
					if (foundFile) {
						const baseFiles = cloned.diffSummary?.files ? [...cloned.diffSummary.files] : [];
						const idx = baseFiles.findIndex((f) => f.path === foundFile.path);
						if (idx !== -1) baseFiles[idx] = foundFile;
						else baseFiles.push(foundFile);
						cloned.diffSummary = {
							isGitRepo: single.diffSummary.isGitRepo,
							filesCount: Math.max(cloned.diffSummary?.filesCount ?? 0, baseFiles.length),
							totalAdditions: cloned.diffSummary?.totalAdditions ?? foundFile.additions,
							totalDeletions: cloned.diffSummary?.totalDeletions ?? foundFile.deletions,
							truncated: false,
							files: baseFiles,
						};
					}
				} else {
					const liveNet = computeNetDeltaDiff(runCwd, baseline, touched, { ignoredDirs });
					cloned.modifiedFiles = liveNet.modifiedFiles;
					cloned.diffSummary = liveNet.diffSummary;
				}
			}
		}

		if (opts?.offset !== undefined || opts?.limit !== undefined) {
			const fullText =
				this.runFullOutputs.get(r.runId) ?? readFullOutput(this.paths.logsDir, r.runId) ?? r.outputText;
			cloned.outputPage = sliceOutputPage(fullText, opts.offset ?? 0, opts.limit ?? DEFAULT_MAX_OUTPUT_CHARS);
		}

		if (opts?.includeRuns) {
			cloned.runs = this.getConversationRuns(r.conversationId);
		}

		return cloned;
	}

	private resolveTargetRunOrSession(conversationId: string | undefined, runId?: string): {
		cid: string;
		run?: RunState;
		entry?: ManagedSession;
	} {
		if (runId) {
			const run = this.runs.get(runId);
			if (!run) throw new Error(`Run not found: ${runId}`);
			const entry = this.findManagedForBranch(
				run.conversationId,
				run.branchId ?? MAIN_BRANCH_ID,
				this.runCwds.get(run.runId),
			);
			return { cid: run.conversationId, run, entry };
		}

		const cid = this.resolveConversationId(conversationId);
		const activeIds = [...(this.activeRunsByConv.get(cid) ?? [])];
		if (activeIds.length > 1) {
			throw new Error(
				`Multiple active Pi Partner runs for conversation ${cid}: ${activeIds.join(", ")}. Specify runId.`,
			);
		}
		if (activeIds.length === 1) {
			const run = this.runs.get(activeIds[0]);
			const entry = run
				? this.findManagedForBranch(cid, run.branchId ?? MAIN_BRANCH_ID, this.runCwds.get(run.runId))
				: undefined;
			return { cid, run, entry };
		}

		const activeBranchId = this.branchStore.getActiveBranchId(cid);
		const entry = this.findManagedForBranch(cid, activeBranchId);
		return { cid, run: this.latestRunByConv.get(cid), entry };
	}

	async steer(
		conversationId: string | undefined,
		message: string,
		delivery: "steer" | "followUp",
		runId?: string,
	) {
		const { cid, run, entry } = this.resolveTargetRunOrSession(conversationId, runId);
		if (!entry) throw new Error(`No active Pi session for conversation ${cid}${runId ? ` (run ${runId})` : ""}`);
		const isActive = (!run || run.status === "running") && entry.session.isStreaming;
		if (!isActive) {
			return {
				conversationId: cid,
				runId: run?.runId,
				delivery,
				delivered: false,
				isStreaming: false,
				runStatus: run?.status,
				watcherAttached: false,
			};
		}
		if (delivery === "followUp") await entry.session.followUp(message);
		else await entry.session.steer(message);
		return {
			conversationId: cid,
			runId: run?.runId,
			delivery,
			delivered: true,
			isStreaming: entry.session.isStreaming,
			runStatus: run?.status,
			watcherAttached: run ? (this.activeWatcherCounts.get(run.runId) ?? 0) > 0 : false,
		};
	}

	async abort(conversationId?: string, runId?: string) {
		const { cid, run, entry } = this.resolveTargetRunOrSession(conversationId, runId);
		if (run && run.status === "running") {
			run.status = "aborted";
			this.notifyRunUpdate(run, true);
		}
		if (!entry) {
			return { conversationId: cid, runId: run?.runId, aborted: false };
		}
		await entry.session.abort();
		return { conversationId: cid, runId: run?.runId, aborted: true };
	}

	async listSessions(): Promise<SessionSummary[]> {
		const bridgeMap = new Map(listBridgeContexts().map((b) => [b.conversationId, b]));
		const ids = new Set<string>([...bridgeMap.keys()]);
		for (const entry of this.managed.values()) {
			ids.add(entry.conversationId);
		}
		if (fs.existsSync(this.paths.sessionsDir)) {
			for (const f of fs.readdirSync(this.paths.sessionsDir)) {
				if (f.endsWith(".jsonl") && !f.includes("__fork_")) {
					ids.add(f.slice(0, -6));
				}
			}
		}

		const mr = await this.getModelRuntime();
		const avail = await mr.getAvailable();
		const config = this.modelConfig.read();
		for (const cid of Object.keys(config.sessionOverrides)) ids.add(cid);
		const disabledSet = new Set(config.disabledModels);
		const effectiveDefault = resolveEffectiveDefault(avail, config);

		const out: SessionSummary[] = [];
		for (const cid of ids) {
			const activeBranchId = this.branchStore.getActiveBranchId(cid);
			const activeBranch = this.branchStore.getBranch(cid, activeBranchId);
			const runningBranches = this.runningBranchIdsForConv(cid);
			const branches = this.branchStore.listBranches(cid, runningBranches);
			const active = this.findManagedForBranch(cid, activeBranchId);
			const bridge = bridgeMap.get(cid);
			const sessionCwd = active?.cwd || bridge?.cwd || process.cwd();
			let sm: SessionManager | undefined = active?.session.sessionManager;
			if (!sm && fs.existsSync(activeBranch.sessionFile)) {
				try {
					sm = SessionManager.open(activeBranch.sessionFile, this.paths.sessionsDir, sessionCwd);
				} catch {
					sm = undefined;
				}
			}
			const lastSyncedStepIndex = sm ? readSyncCursor(sm).lastSyncedStepIndex : -1;

			const ov = config.sessionOverrides[cid];
			const ovKey = ov ? modelKey(ov.provider, ov.model) : undefined;
			const ovAvailable =
				ov && ovKey && !disabledSet.has(ovKey)
					? avail.find((m) => m.provider === ov.provider && m.id === ov.model)
					: undefined;

			let model: string | undefined;
			let modelSource: SessionSummary["modelSource"];
			let overrideModel: string | undefined;
			let overrideThinkingLevel: string | undefined;
			let thinkingLevel: string | undefined;
			let contextWindow: number | undefined;

			if (ov && ovAvailable) {
				modelSource = "override";
				model = modelKey(ovAvailable.provider, ovAvailable.id);
				overrideModel = model;
				overrideThinkingLevel = ov.thinkingLevel;
				contextWindow = ovAvailable.contextWindow;
				thinkingLevel = clampThinking(
					ovAvailable,
					ov.thinkingLevel ?? config.defaultThinkingLevel ?? (ovAvailable.reasoning ? "medium" : "off"),
				);
			} else {
				modelSource = "default";
				model = effectiveDefault.model ? modelKey(effectiveDefault.model.provider, effectiveDefault.model.id) : undefined;
				contextWindow = effectiveDefault.model?.contextWindow;
				thinkingLevel = effectiveDefault.thinkingLevel;
			}

			const pendingCompact = this.pendingCompactKeys.has(this.compactKey(cid, activeBranchId));
			const contextUsage = active
				? buildContextUsageSnapshot({
						session: active.session,
						contextWindow: active.session.model?.contextWindow ?? contextWindow,
						pendingCompact,
					})
				: buildContextUsageSnapshot({
						sm,
						contextWindow,
						pendingCompact,
					});

			const runIds = this.runHistoryByConv.get(cid);
			const latestRun = this.latestRunByConv.get(cid) ?? (runIds?.[0] ? this.runs.get(runIds[0]) : undefined);
			const earliestRunId = runIds && runIds.length > 0 ? runIds[runIds.length - 1] : undefined;
			const earliestRun = earliestRunId ? this.runs.get(earliestRunId) : undefined;
			const title = this.titleResolver.resolve({
				conversationId: cid,
				bridge,
				sessionManager: sm,
				runLabel: latestRun?.label ?? earliestRun?.label,
				runTask: earliestRun?.task ?? latestRun?.task,
			});

			out.push({
				conversationId: cid,
				...(title ? { title } : {}),
				cwd: sessionCwd,
				sessionFile: activeBranch.sessionFile,
				model,
				modelSource,
				overrideModel,
				overrideThinkingLevel,
				thinkingLevel,
				lastSyncedStepIndex,
				lastRunStatus: this.latestRunByConv.get(cid)?.status,
				activeBranchId,
				branchCount: branches.length,
				activeRunCount: this.activeRunsByConv.get(cid)?.size ?? 0,
				contextUsage,
				updatedAt: bridge?.updatedAt || ov?.updatedAt || activeBranch.updatedAt || new Date().toISOString(),
			});
		}
		return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
	}

	getSkillsSnapshot(opts?: { conversationId?: string; cwd?: string }): SkillsSnapshot {
		const cid = this.resolveConversationId(opts?.conversationId);
		const activeBranchId = this.branchStore.getActiveBranchId(cid);
		const active = this.findManagedForBranch(cid, activeBranchId);
		const bridge = readBridgeContext(cid === "default" ? undefined : cid) ?? readBridgeContext();
		const cwd = opts?.cwd || active?.cwd || bridge?.cwd || process.cwd();
		return resolveSkillsSnapshot(cwd);
	}

	inspectSync(conversationId?: string): InspectInfo {
		const cid = this.resolveConversationId(conversationId);
		const activeBranchId = this.branchStore.getActiveBranchId(cid);
		const branchMeta = this.branchStore.getBranch(cid, activeBranchId);
		const active = this.findManagedForBranch(cid, activeBranchId);
		const bridge = readBridgeContext(cid === "default" ? undefined : cid) ?? readBridgeContext();
		const cwd = active?.cwd || bridge?.cwd || process.cwd();
		const skillsSnapshot = resolveSkillsSnapshot(cwd);
		let sm: SessionManager | undefined = active?.session.sessionManager;
		if (!sm && fs.existsSync(branchMeta.sessionFile)) {
			try {
				sm = SessionManager.open(branchMeta.sessionFile, this.paths.sessionsDir, cwd);
			} catch {
				sm = undefined;
			}
		}
		const snapshot = buildInspectSnapshot({
			cid,
			bridge,
			sessionFile: branchMeta.sessionFile,
			sessionsDir: this.paths.sessionsDir,
			active,
			sessionManager: sm,
			skillsSnapshot,
			skillSyncContext: buildSkillSyncContext(skillsSnapshot),
		});

		const runningBranches = this.runningBranchIdsForConv(cid);
		const branches = this.branchStore.listBranches(cid, runningBranches);
		const contextUsage = active
			? buildContextUsageSnapshot({
					session: active.session,
					contextWindow: active.session.model?.contextWindow,
					pendingCompact: this.pendingCompactKeys.has(this.compactKey(cid, activeBranchId)),
				})
			: buildContextUsageSnapshot({
					sm,
					pendingCompact: this.pendingCompactKeys.has(this.compactKey(cid, activeBranchId)),
				});

		const runIds = this.runHistoryByConv.get(cid);
		const latestRun = this.latestRunByConv.get(cid) ?? (runIds?.[0] ? this.runs.get(runIds[0]) : undefined);
		const earliestRunId = runIds && runIds.length > 0 ? runIds[runIds.length - 1] : undefined;
		const earliestRun = earliestRunId ? this.runs.get(earliestRunId) : undefined;
		const cidBridge = bridge?.conversationId === cid ? bridge : undefined;
		const title = this.titleResolver.resolve({
			conversationId: cid,
			bridge: cidBridge,
			sessionManager: sm,
			runLabel: latestRun?.label ?? earliestRun?.label,
			runTask: earliestRun?.task ?? latestRun?.task,
		});

		const runtimeCfg = this.runtimeConfig.read();
		return {
			...snapshot,
			...(title ? { title } : {}),
			activeBranchId,
			branches,
			contextUsage,
			worktreeMode: runtimeCfg.worktreeMode,
			uiLanguage: runtimeCfg.uiLanguage,
			worktrees: this.worktreeManager.listWorktrees(cid),
		};
	}

	async compact(
		conversationId?: string,
		opts?: { branchId?: string; queueIfRunning?: boolean },
	): Promise<{
		conversationId: string;
		branchId: string;
		queued: boolean;
		tokensBefore: number;
		summary: string;
		contextUsage?: ContextUsageSnapshot;
	}> {
		const cid = this.resolveConversationId(conversationId);
		const branchId = opts?.branchId ?? this.branchStore.getActiveBranchId(cid);
		this.branchStore.getBranch(cid, branchId);
		const cKey = this.compactKey(cid, branchId);

		if (this.isBranchStreaming(cid, branchId)) {
			if (opts?.queueIfRunning) {
				this.pendingCompactKeys.add(cKey);
				const latest = this.latestRunByConv.get(cid);
				if (latest && (latest.branchId ?? MAIN_BRANCH_ID) === branchId && latest.contextUsage) {
					latest.contextUsage.pendingCompact = true;
				}
				return {
					conversationId: cid,
					branchId,
					queued: true,
					tokensBefore: 0,
					summary: "",
					contextUsage: this.resolveBranchContextUsage(cid, branchId),
				};
			}
			throw new Error(
				`Pi Partner is currently running on branch ${branchId} for conversation ${cid}. Pass queueIfRunning=true to compact after completion.`,
			);
		}

		this.pendingCompactKeys.delete(cKey);
		const bridge = readBridgeContext(cid === "default" ? undefined : cid) ?? readBridgeContext();
		const existing = this.findManagedForBranch(cid, branchId);
		const cwd = existing?.cwd || bridge?.cwd || process.cwd();
		const { session } = await this.syncAndOpen({ conversationId: cid, branchId, cwd });
		const result = await session.compact();
		const contextUsage = buildContextUsageSnapshot({
			session,
			contextWindow: session.model?.contextWindow,
			pendingCompact: false,
		});

		const latest = this.latestRunByConv.get(cid);
		if (latest && (latest.branchId ?? MAIN_BRANCH_ID) === branchId) {
			latest.contextUsage = contextUsage;
		}

		return {
			conversationId: cid,
			branchId,
			queued: false,
			tokensBefore: result.tokensBefore,
			summary: result.summary,
			contextUsage,
		};
	}

	cancelQueuedCompact(conversationId?: string, branchId?: string) {
		const cid = this.resolveConversationId(conversationId);
		const targetBranchId = branchId ?? this.branchStore.getActiveBranchId(cid);
		const cKey = this.compactKey(cid, targetBranchId);
		const cancelled = this.pendingCompactKeys.delete(cKey);
		const latest = this.latestRunByConv.get(cid);
		if (latest && (latest.branchId ?? MAIN_BRANCH_ID) === targetBranchId && latest.contextUsage) {
			latest.contextUsage.pendingCompact = false;
		}
		return {
			conversationId: cid,
			branchId: targetBranchId,
			cancelled,
			pendingCompact: false,
		};
	}

	listBranches(conversationId?: string): {
		conversationId: string;
		activeBranchId: string;
		branches: SessionBranchMeta[];
	} {
		const cid = this.resolveConversationId(conversationId);
		const activeBranchId = this.branchStore.getActiveBranchId(cid);
		const branches = this.branchStore.listBranches(cid, this.runningBranchIdsForConv(cid));
		return { conversationId: cid, activeBranchId, branches };
	}

	forkBranch(
		conversationId?: string,
		opts?: { fromBranchId?: string; label?: string; setActive?: boolean },
	): SessionBranchMeta & { conversationId: string } {
		const cid = this.resolveConversationId(conversationId);
		const bridge = readBridgeContext(cid === "default" ? undefined : cid) ?? readBridgeContext();
		const cwd = bridge?.cwd || process.cwd();
		const created = this.branchStore.forkBranch(cid, {
			fromBranchId: opts?.fromBranchId,
			label: opts?.label,
			cwd,
			setActive: opts?.setActive,
		});
		return { conversationId: cid, ...created };
	}

	switchBranch(conversationId: string | undefined, branchId: string): SessionBranchMeta & { conversationId: string } {
		const cid = this.resolveConversationId(conversationId);
		const switched = this.branchStore.switchBranch(cid, branchId);
		return { conversationId: cid, ...switched };
	}

	deleteBranch(conversationId: string | undefined, branchId: string) {
		const cid = this.resolveConversationId(conversationId);
		const running = this.runningBranchIdsForConv(cid);
		const res = this.branchStore.deleteBranch(cid, branchId, running);
		this.disposeManagedWhere((e) => e.conversationId === cid && e.branchId === branchId);
		this.pendingCompactKeys.delete(this.compactKey(cid, branchId));
		return { conversationId: cid, branchId, ...res };
	}

	getWorktreeMode(): WorktreeMode {
		return this.runtimeConfig.read().worktreeMode;
	}

	setWorktreeMode(mode: WorktreeMode): { worktreeMode: WorktreeMode } {
		const cfg = this.runtimeConfig.setWorktreeMode(mode);
		return { worktreeMode: cfg.worktreeMode };
	}

	getUiLanguage(): UiLanguage {
		return this.runtimeConfig.read().uiLanguage;
	}

	setUiLanguage(lang: UiLanguage): { uiLanguage: UiLanguage } {
		const cfg = this.runtimeConfig.setUiLanguage(lang);
		return { uiLanguage: cfg.uiLanguage };
	}

	listWorktrees(conversationId?: string): WorktreeRecord[] {
		const cid = conversationId ? this.resolveConversationId(conversationId) : undefined;
		return this.worktreeManager.listWorktrees(cid);
	}

	applyWorktree(runId: string, opts?: { cleanupAfter?: boolean }) {
		const res = this.worktreeManager.applyWorktreeToPrimary(runId, opts);
		const run = this.runs.get(runId);
		if (run) {
			run.worktree = res.record;
		}
		if (res.cleaned) {
			this.disposeManagedWhere((e) => path.resolve(e.cwd) === path.resolve(res.record.worktreeCwd));
		}
		return res;
	}

	cleanupWorktree(runId: string, opts?: { force?: boolean }) {
		const record = this.worktreeManager.getRecord(runId);
		if (record) {
			this.disposeManagedWhere((e) => path.resolve(e.cwd) === path.resolve(record.worktreeCwd));
		}
		const res = this.worktreeManager.cleanupWorktree(runId, opts);
		const run = this.runs.get(runId);
		if (run) {
			run.worktree = res.record;
		}
		return res;
	}

	reset(conversationId?: string, branchId?: string) {
		const cid = this.resolveConversationId(conversationId);
		if (branchId && branchId !== MAIN_BRANCH_ID) {
			return this.deleteBranch(cid, branchId);
		}
		const running = this.runningBranchIdsForConv(cid);
		if (running.size > 0) {
			throw new Error(`Cannot reset conversation ${cid} while runs are active. Abort active runs first.`);
		}

		this.disposeManagedWhere((e) => e.conversationId === cid);
		this.branchStore.resetConversation(cid);

		const history = this.runHistoryByConv.get(cid) ?? [];
		for (const rid of history) {
			const wt = this.worktreeManager.getRecord(rid);
			if (wt && wt.status !== "cleaned") {
				try {
					this.worktreeManager.cleanupWorktree(rid, { force: true });
				} catch {
					// Ignore stale worktree cleanup errors.
				}
			}
			this.runs.delete(rid);
			this.runCwds.delete(rid);
			this.runBaselines.delete(rid);
			this.runSymlinks.delete(rid);
			this.runTouchedFiles.delete(rid);
			this.runFullOutputs.delete(rid);
		}
		this.runHistoryByConv.delete(cid);
		this.latestRunByConv.delete(cid);
		for (const k of [...this.pendingCompactKeys]) {
			if (k.startsWith(`${cid}::`)) this.pendingCompactKeys.delete(k);
		}
		this.modelConfig.clearSessionOverride(cid);
		return { conversationId: cid, reset: true };
	}

	getModelsSnapshot(opts?: { includeDisabled?: boolean }): Promise<ModelsSnapshot> {
		return this.modelService.getModelsSnapshot(opts);
	}

	listModels(opts?: { includeDisabled?: boolean }): Promise<ModelInfo[]> {
		return this.modelService.listModels(opts);
	}

	setDefaultModel(opts: { provider?: string; model?: string; thinkingLevel?: ThinkingLevelValue }) {
		return this.modelService.setDefaultModel(opts);
	}

	setModel(
		conversationId: string | undefined,
		provider: string | undefined,
		modelId: string,
		thinkingLevel?: ThinkingLevelValue,
	) {
		return this.modelService.setModel(conversationId, provider, modelId, thinkingLevel);
	}

	clearSessionModel(conversationId?: string) {
		return this.modelService.clearSessionModel(conversationId);
	}

	setEnabledModels(opts: {
		provider?: string;
		model?: string;
		enabled?: boolean;
		enable?: string[];
		disable?: string[];
		enabledModels?: string[];
		disabledModels?: string[];
	}) {
		return this.modelService.setEnabledModels(opts);
	}

	hasActiveRuns(): boolean {
		for (const run of this.runs.values()) {
			if (run.status === "running") return true;
		}
		for (const entry of this.managed.values()) {
			if (entry.session.isStreaming) return true;
		}
		return false;
	}

	disposeAll() {
		for (const cancel of [...this.activeWaitCancelers]) {
			cancel();
		}
		this.activeWaitCancelers.clear();
		this.runProgressListeners.clear();
		this.activeWatcherCounts.clear();
		for (const set of this.runWaiters.values()) {
			for (const cb of [...set]) cb(true);
		}
		this.runWaiters.clear();
		for (const set of this.convWaiters.values()) {
			for (const cb of [...set]) cb(true);
		}
		this.convWaiters.clear();
		for (const entry of this.managed.values()) {
			entry.session.dispose();
		}
		this.managed.clear();
	}
}
