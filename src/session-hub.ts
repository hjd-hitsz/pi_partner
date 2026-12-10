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
import { listBridgeContexts, readBridgeContext } from "./bridge.js";
import { ModelService } from "./hub/model-service.js";
import {
	applyModelToSession,
	clampThinking,
	resolveEffectiveDefault,
	resolveTargetModelForRun,
} from "./hub/model-policy.js";
import {
	buildInspectSnapshot,
	buildSkillSyncContext,
	collectModifiedFiles,
	DEFAULT_TOOLS,
	expandExplicitSkillPrompt,
	type ManagedSession,
	readSyncCursor,
	resolveSkillsSnapshot,
	safeId,
	summarize,
	type SyncCursor,
} from "./hub/session-helpers.js";
import { ModelConfigStore, modelKey } from "./model-config.js";
import {
	createIsolatedModelRuntime,
	createIsolatedResourceLoader,
	createIsolatedSettingsManager,
	getIsolatedPaths,
} from "./runtime.js";
import { translateTranscriptDelta } from "./translator.js";
import type {
	InspectInfo,
	ModelInfo,
	ModelsSnapshot,
	RunState,
	SessionSummary,
	SkillsSnapshot,
	ThinkingLevelValue,
} from "./types.js";

export class SessionHub {
	private paths = getIsolatedPaths();
	private modelConfig = new ModelConfigStore(this.paths);
	private runtimePromise?: Promise<ModelRuntime>;
	private managed = new Map<string, ManagedSession>();
	private runs = new Map<string, RunState>();
	private latestRunByConv = new Map<string, RunState>();
	private modelService = new ModelService({
		getModelRuntime: () => this.getModelRuntime(),
		modelConfig: this.modelConfig,
		managed: this.managed,
		resolveConversationId: (cid) => this.resolveConversationId(cid),
	});

	private getModelRuntime(): Promise<ModelRuntime> {
		this.runtimePromise ??= createIsolatedModelRuntime(this.paths);
		return this.runtimePromise;
	}

	private resolveConversationId(conversationId?: string): string {
		if (conversationId) return conversationId;
		return readBridgeContext()?.conversationId ?? "default";
	}

	private sessionFileFor(cid: string): string {
		return path.join(this.paths.sessionsDir, `${safeId(cid)}.jsonl`);
	}

	private async syncAndOpen(opts: {
		conversationId?: string;
		cwd?: string;
		provider?: string;
		model?: string;
		thinkingLevel?: ThinkingLevel;
		tools?: string[];
	}) {
		const cid = this.resolveConversationId(opts.conversationId);
		const bridge = readBridgeContext(cid === "default" ? undefined : cid) ?? readBridgeContext();
		const cwd = opts.cwd || bridge?.cwd || process.cwd();
		const tools = opts.tools ?? DEFAULT_TOOLS;
		const toolsKey = tools.join(",");

		const existing = this.managed.get(cid);
		if (existing?.session.isStreaming) {
			throw new Error(`Pi Partner already has an active run for conversation ${cid}. Use steer, status, or abort.`);
		}

		const modelRuntime = await this.getModelRuntime();
		const avail = await modelRuntime.getAvailable();
		const config = this.modelConfig.read();
		const { targetModel, effectiveThinking } = resolveTargetModelForRun(avail, config, cid, opts);

		const sm = existing ? existing.session.sessionManager : SessionManager.open(this.sessionFileFor(cid), this.paths.sessionsDir, cwd);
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
				this.managed.delete(cid);
			}
			for (const msg of delta.messages) {
				sm.appendMessage(msg as Parameters<SessionManager["appendMessage"]>[0]);
			}
			sm.appendCustomEntry("pi-partner-sync", {
				lastSyncedStepIndex: delta.lastStepIndex,
				artifactHashes: delta.artifactHashes,
			} satisfies SyncCursor);
		}

		const current = this.managed.get(cid);
		if (
			current &&
			current.cwd === cwd &&
			current.toolsKey === toolsKey &&
			current.skillsFingerprint === skillsSnapshot.fingerprint
		) {
			await applyModelToSession(current.session, targetModel, effectiveThinking as ThinkingLevelValue);
			return { cid, cwd, session: current.session, delta, skillsSnapshot };
		}

		if (current) {
			current.session.dispose();
			this.managed.delete(cid);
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

		this.managed.set(cid, {
			session,
			cwd,
			toolsKey,
			skillsFingerprint: skillsSnapshot.fingerprint,
			skillsSnapshot,
		});
		return { cid, cwd, session, delta, skillsSnapshot };
	}

	async execute(params: {
		task: string;
		conversationId?: string;
		cwd?: string;
		mode?: "sync" | "async";
		waitSeconds?: number;
		provider?: string;
		model?: string;
		thinkingLevel?: ThinkingLevel;
		tools?: string[];
		signal?: AbortSignal;
		onProgress?: (info: { progress: number; message: string }) => void;
	}): Promise<RunState> {
		if (params.signal?.aborted) {
			throw new Error("Pi Partner execution was aborted before start.");
		}
		const prelimCid = this.resolveConversationId(params.conversationId);
		const existingPrelim = this.managed.get(prelimCid);
		if (existingPrelim?.session.isStreaming) {
			throw new Error(`Pi Partner already has an active run for conversation ${prelimCid}. Use steer, status, or abort.`);
		}

		const runId = randomUUID().slice(0, 8);
		const logPath = path.join(this.paths.logsDir, `${runId}.log`);
		const touchedByPi = new Set<string>();
		const prevLatest = this.latestRunByConv.get(prelimCid);

		const run: RunState = {
			runId,
			conversationId: prelimCid,
			status: "running",
			task: params.task,
			model: params.provider && params.model ? `${params.provider}/${params.model}` : params.model,
			thinkingLevel: params.thinkingLevel,
			startedAt: new Date().toISOString(),
			syncedSteps: 0,
			translatedMessages: 0,
			toolTrace: [],
			outputText: "",
			modifiedFiles: [],
			logPath,
		};

		this.runs.set(runId, run);
		this.latestRunByConv.set(prelimCid, run);

		let cid: string;
		let cwd: string;
		let session: AgentSession;
		let delta: ReturnType<typeof translateTranscriptDelta>;
		let skillsSnapshot: SkillsSnapshot;
		try {
			({ cid, cwd, session, delta, skillsSnapshot } = await this.syncAndOpen(params));
		} catch (err) {
			this.runs.delete(runId);
			if (prevLatest) this.latestRunByConv.set(prelimCid, prevLatest);
			else this.latestRunByConv.delete(prelimCid);
			throw err;
		}

		if (cid !== prelimCid) {
			if (prevLatest) this.latestRunByConv.set(prelimCid, prevLatest);
			else this.latestRunByConv.delete(prelimCid);
		}
		run.conversationId = cid;
		run.model = session.model ? `${session.model.provider}/${session.model.id}` : run.model;
		run.thinkingLevel = session.thinkingLevel;
		run.syncedSteps = delta.stats.syncedSteps;
		run.translatedMessages = delta.messages.length;
		this.latestRunByConv.set(cid, run);

		const logStream = fs.createWriteStream(logPath, { flags: "a" });
		const log = (line: string) => logStream.write(`[${new Date().toISOString()}] ${line}\n`);
		log(`RUN ${runId} cid=${cid} cwd=${cwd} model=${run.model} syncedSteps=${run.syncedSteps}`);

		let progressStep = 0;
		const emitProgress = (message: string) => {
			if (!params.onProgress) return;
			try {
				params.onProgress({ progress: progressStep, message });
			} catch {
				// Ignore progress notification transport failures
			}
		};
		emitProgress(`Started Pi Partner run ${runId} (${run.model ?? "default"})`);

		const onSignalAbort = () => {
			log(`SIGNAL_ABORT cid=${cid} runId=${runId}`);
			void this.abort(cid).catch(() => undefined);
		};
		if (params.signal) {
			if (params.signal.aborted) onSignalAbort();
			else params.signal.addEventListener("abort", onSignalAbort, { once: true });
		}

		let assistantAborted = false;
		const unsub = session.subscribe((event) => {
			if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
				run.outputText += event.assistantMessageEvent.delta;
			} else if (event.type === "tool_execution_start") {
				const args = (event.args ?? {}) as Record<string, unknown>;
				if ((event.toolName === "edit" || event.toolName === "write") && typeof args.path === "string") {
					touchedByPi.add(args.path);
				}
				const preview = summarize(args);
				run.toolTrace.push({
					id: event.toolCallId,
					name: event.toolName,
					argsPreview: preview,
					status: "running",
					startedAt: new Date().toISOString(),
				});
				progressStep++;
				emitProgress(`Running ${event.toolName}: ${summarize(args, 120)}`);
				log(`TOOL_START ${event.toolName} ${preview}`);
			} else if (event.type === "tool_execution_end") {
				const item = run.toolTrace.find((t) => t.id === event.toolCallId);
				const resPreview = summarize(event.result, 400);
				if (item) {
					item.status = event.isError ? "error" : "done";
					item.resultPreview = resPreview;
					item.endedAt = new Date().toISOString();
				}
				emitProgress(`Finished ${event.toolName} (${event.isError ? "error" : "ok"})`);
				log(`TOOL_END ${event.toolName} error=${event.isError} ${resPreview}`);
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
				run.outputText = session.getLastAssistantText() || run.outputText;
				run.modifiedFiles = collectModifiedFiles(cwd, touchedByPi);
				if (run.status === "running") {
					run.status = assistantAborted ? "aborted" : run.error ? "failed" : "completed";
				}
				log(`DONE status=${run.status}\n${run.outputText}`);
			} catch (err) {
				run.status = run.status === "aborted" ? "aborted" : "failed";
				run.error = err instanceof Error ? err.message : String(err);
				log(`ERROR ${run.error}`);
			} finally {
				params.signal?.removeEventListener("abort", onSignalAbort);
				run.endedAt = new Date().toISOString();
				emitProgress(`Completed run ${runId} [${run.status}]`);
				unsub();
				logStream.end();
			}
		})();

		if (params.mode === "async") return structuredClone(run);

		if (params.waitSeconds !== undefined) {
			const waitMs = Math.max(1, params.waitSeconds) * 1000;
			let timer: ReturnType<typeof setTimeout> | undefined;
			await Promise.race([
				runPromise,
				new Promise<void>((resolve) => {
					timer = setTimeout(resolve, waitMs);
				}),
			]).finally(() => {
				if (timer !== undefined) clearTimeout(timer);
			});
			return structuredClone(run);
		}

		await runPromise;
		return structuredClone(run);
	}

	getStatus(conversationId?: string, runId?: string): RunState | undefined {
		if (runId) {
			const r = this.runs.get(runId);
			return r ? structuredClone(r) : undefined;
		}
		const cid = this.resolveConversationId(conversationId);
		const r = this.latestRunByConv.get(cid);
		return r ? structuredClone(r) : undefined;
	}

	async steer(conversationId: string | undefined, message: string, delivery: "steer" | "followUp") {
		const cid = this.resolveConversationId(conversationId);
		const entry = this.managed.get(cid);
		if (!entry) throw new Error(`No active Pi session for conversation ${cid}`);
		if (delivery === "followUp") await entry.session.followUp(message);
		else await entry.session.steer(message);
		return { conversationId: cid, delivery, isStreaming: entry.session.isStreaming };
	}

	async abort(conversationId?: string) {
		const cid = this.resolveConversationId(conversationId);
		const active = this.latestRunByConv.get(cid);
		if (active && active.status === "running") active.status = "aborted";
		const entry = this.managed.get(cid);
		if (!entry) return { conversationId: cid, aborted: false };
		await entry.session.abort();
		return { conversationId: cid, aborted: true };
	}

	async listSessions(): Promise<SessionSummary[]> {
		const bridgeMap = new Map(listBridgeContexts().map((b) => [b.conversationId, b]));
		const ids = new Set<string>([...bridgeMap.keys(), ...this.managed.keys()]);
		if (fs.existsSync(this.paths.sessionsDir)) {
			for (const f of fs.readdirSync(this.paths.sessionsDir)) {
				if (f.endsWith(".jsonl")) ids.add(f.slice(0, -6));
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
			const file = this.sessionFileFor(cid);
			const active = this.managed.get(cid);
			const bridge = bridgeMap.get(cid);
			let lastSyncedStepIndex = -1;

			if (fs.existsSync(file)) {
				const sm = active?.session.sessionManager ?? SessionManager.open(file, this.paths.sessionsDir, bridge?.cwd || process.cwd());
				lastSyncedStepIndex = readSyncCursor(sm).lastSyncedStepIndex;
			}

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

			if (ov && ovAvailable) {
				modelSource = "override";
				model = modelKey(ovAvailable.provider, ovAvailable.id);
				overrideModel = model;
				overrideThinkingLevel = ov.thinkingLevel;
				thinkingLevel = clampThinking(
					ovAvailable,
					ov.thinkingLevel ?? config.defaultThinkingLevel ?? (ovAvailable.reasoning ? "medium" : "off"),
				);
			} else {
				modelSource = "default";
				model = effectiveDefault.model ? modelKey(effectiveDefault.model.provider, effectiveDefault.model.id) : undefined;
				thinkingLevel = effectiveDefault.thinkingLevel;
			}

			out.push({
				conversationId: cid,
				cwd: active?.cwd || bridge?.cwd || process.cwd(),
				sessionFile: file,
				model,
				modelSource,
				overrideModel,
				overrideThinkingLevel,
				thinkingLevel,
				lastSyncedStepIndex,
				lastRunStatus: this.latestRunByConv.get(cid)?.status,
				updatedAt: bridge?.updatedAt || ov?.updatedAt || new Date().toISOString(),
			});
		}
		return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
	}

	getSkillsSnapshot(opts?: { conversationId?: string; cwd?: string }): SkillsSnapshot {
		const cid = this.resolveConversationId(opts?.conversationId);
		const active = this.managed.get(cid);
		const bridge = readBridgeContext(cid === "default" ? undefined : cid) ?? readBridgeContext();
		const cwd = opts?.cwd || active?.cwd || bridge?.cwd || process.cwd();
		return resolveSkillsSnapshot(cwd);
	}

	inspectSync(conversationId?: string): InspectInfo {
		const cid = this.resolveConversationId(conversationId);
		const active = this.managed.get(cid);
		const bridge = readBridgeContext(cid === "default" ? undefined : cid) ?? readBridgeContext();
		const cwd = active?.cwd || bridge?.cwd || process.cwd();
		const skillsSnapshot = resolveSkillsSnapshot(cwd);
		return buildInspectSnapshot({
			cid,
			bridge,
			sessionFile: this.sessionFileFor(cid),
			sessionsDir: this.paths.sessionsDir,
			active,
			skillsSnapshot,
			skillSyncContext: buildSkillSyncContext(skillsSnapshot),
		});
	}

	async compact(conversationId?: string) {
		const { cid, session } = await this.syncAndOpen({ conversationId });
		const result = await session.compact();
		return { conversationId: cid, tokensBefore: result.tokensBefore, summary: result.summary };
	}

	reset(conversationId?: string) {
		const cid = this.resolveConversationId(conversationId);
		const active = this.managed.get(cid);
		if (active) {
			active.session.dispose();
			this.managed.delete(cid);
		}
		const file = this.sessionFileFor(cid);
		if (fs.existsSync(file)) fs.unlinkSync(file);
		this.latestRunByConv.delete(cid);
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

	setModel(conversationId: string | undefined, provider: string | undefined, modelId: string, thinkingLevel?: ThinkingLevelValue) {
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
		for (const entry of this.managed.values()) {
			entry.session.dispose();
		}
		this.managed.clear();
	}
}
