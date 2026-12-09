import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { AgentMessage, ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { Api, AssistantMessage, Model } from "@earendil-works/pi-ai";
import {
	type AgentSession,
	createAgentSession,
	type ModelRuntime,
	SessionManager,
} from "@earendil-works/pi-coding-agent";
import { listBridgeContexts, readBridgeContext } from "./bridge.js";
import { ModelConfigStore, modelKey, parseModelKey, type ModelConfig, type ModelRef } from "./model-config.js";
import {
	createIsolatedModelRuntime,
	createIsolatedResourceLoader,
	createIsolatedSettingsManager,
	getIsolatedPaths,
} from "./runtime.js";
import { translateTranscriptDelta } from "./translator.js";
import type {
	DefaultModelSource,
	ModelInfo,
	ModelsSnapshot,
	RunState,
	SessionSummary,
	ThinkingLevelValue,
} from "./types.js";

const DEFAULT_TOOLS = ["read", "bash", "edit", "write", "grep", "find", "ls"];

interface SyncCursor {
	lastSyncedStepIndex: number;
	artifactHashes: Record<string, string>;
}

interface ManagedSession {
	session: AgentSession;
	cwd: string;
	toolsKey: string;
}

function safeId(id: string): string {
	return id.replace(/[^a-zA-Z0-9._-]/g, "_");
}

function summarize(value: unknown, max = 240): string {
	const str = typeof value === "string" ? value : JSON.stringify(value ?? "");
	return str.length <= max ? str : `${str.slice(0, max)}...`;
}

function summarizeMessage(m: AgentMessage): string {
	if ("content" in m) return summarize(m.content, 300);
	if ("summary" in m) return summarize(m.summary, 300);
	return summarize(m, 300);
}

function readSyncCursor(sm: SessionManager): SyncCursor {
	let cursor: SyncCursor = { lastSyncedStepIndex: -1, artifactHashes: {} };
	for (const entry of sm.getBranch()) {
		if (entry.type === "custom" && entry.customType === "pi-partner-sync" && entry.data) {
			cursor = entry.data as SyncCursor;
		}
	}
	return cursor;
}

function collectModifiedFiles(cwd: string, touchedByPi: Set<string>): string[] {
	const files = new Set<string>(touchedByPi);
	if (fs.existsSync(path.join(cwd, ".git"))) {
		const out = execFileSync("git", ["status", "--short"], { cwd, encoding: "utf8" });
		for (const line of out.split("\n")) {
			const trimmed = line.trim();
			if (trimmed) files.add(trimmed);
		}
	}
	return [...files];
}

export class SessionHub {
	private paths = getIsolatedPaths();
	private modelConfig = new ModelConfigStore(this.paths);
	private runtimePromise?: Promise<ModelRuntime>;
	private managed = new Map<string, ManagedSession>();
	private runs = new Map<string, RunState>();
	private latestRunByConv = new Map<string, RunState>();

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

	private findModel(avail: readonly Model<Api>[], provider?: string, modelId?: string): Model<Api> {
		if (provider && modelId) {
			const m = avail.find((item) => item.provider === provider && item.id === modelId);
			if (!m) throw new Error(`Model not found: ${provider}/${modelId}`);
			return m;
		}
		if (provider && !modelId) {
			const m = avail.find((item) => item.provider === provider);
			if (!m) throw new Error(`Model not found for provider: ${provider}`);
			return m;
		}
		const target = (modelId ?? "").trim();
		if (!target) {
			throw new Error("Model ID is required.");
		}
		const byFullKey = avail.find((m) => modelKey(m.provider, m.id) === target);
		if (byFullKey) return byFullKey;
		const byId = avail.find((m) => m.id === target);
		if (byId) return byId;
		const parsed = parseModelKey(target);
		if (parsed) {
			const byParsed = avail.find((m) => m.provider === parsed.provider && m.id === parsed.model);
			if (byParsed) return byParsed;
		}
		throw new Error(`Available model not found matching: ${target}`);
	}

	private clampThinking(model: Model<Api> | undefined, thinkingLevel?: ThinkingLevelValue): ThinkingLevelValue {
		if (!model || !model.reasoning) return "off";
		return thinkingLevel ?? "medium";
	}

	private resolveEffectiveDefault(
		avail: readonly Model<Api>[],
		config: ModelConfig,
	): {
		model: Model<Api> | undefined;
		source: DefaultModelSource;
		thinkingLevel: ThinkingLevelValue;
	} {
		const disabledSet = new Set(config.disabledModels);
		const enabledAvail = avail.filter((m) => !disabledSet.has(modelKey(m.provider, m.id)));

		let model: Model<Api> | undefined;
		let source: DefaultModelSource = "none";

		if (config.defaultModel) {
			const configured = enabledAvail.find(
				(m) => m.provider === config.defaultModel!.provider && m.id === config.defaultModel!.model,
			);
			if (configured) {
				model = configured;
				source = "configured";
			}
		}

		if (!model && enabledAvail.length > 0) {
			model = enabledAvail[0];
			source = "fallback";
		}

		const rawThinking: ThinkingLevelValue = config.defaultThinkingLevel ?? (model?.reasoning ? "medium" : "off");
		const thinkingLevel = model ? this.clampThinking(model, rawThinking) : rawThinking;
		return { model, source, thinkingLevel };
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
		const disabledSet = new Set(config.disabledModels);
		const effectiveDefault = this.resolveEffectiveDefault(avail, config);

		let targetModel: Model<Api> | undefined;
		let usingOverride = false;
		let overrideThinking: ThinkingLevelValue | undefined;

		if (opts.provider || opts.model) {
			if (opts.provider && !opts.model) {
				const enabledInProvider = avail.find(
					(m) => m.provider === opts.provider && !disabledSet.has(modelKey(m.provider, m.id)),
				);
				if (enabledInProvider) {
					targetModel = enabledInProvider;
				} else {
					const anyInProvider = avail.find((m) => m.provider === opts.provider);
					if (anyInProvider) {
						const k = modelKey(anyInProvider.provider, anyInProvider.id);
						throw new Error(`Model ${k} is disabled in Pi Partner settings. Enable it first or choose an enabled model.`);
					}
					throw new Error(`Model not found for provider: ${opts.provider}`);
				}
			} else {
				const found = this.findModel(avail, opts.provider, opts.model);
				const k = modelKey(found.provider, found.id);
				if (disabledSet.has(k)) {
					throw new Error(`Model ${k} is disabled in Pi Partner settings. Enable it first or choose an enabled model.`);
				}
				targetModel = found;
			}
		} else {
			const ov = config.sessionOverrides[cid];
			if (ov) {
				const ovKey = modelKey(ov.provider, ov.model);
				if (!disabledSet.has(ovKey)) {
					const foundOv = avail.find((m) => m.provider === ov.provider && m.id === ov.model);
					if (foundOv) {
						targetModel = foundOv;
						usingOverride = true;
						overrideThinking = ov.thinkingLevel;
					}
				}
			}
			if (!targetModel) {
				targetModel = effectiveDefault.model;
			}
		}

		if (!targetModel) {
			if (avail.length === 0) {
				throw new Error("No authenticated Pi model available. Configure a model/key in ~/.pi/agent/models.json or auth.json.");
			}
			throw new Error("All configured Pi models are disabled. Enable at least one model in Pi Partner.");
		}

		const rawThinking: ThinkingLevelValue =
			(opts.thinkingLevel as ThinkingLevelValue | undefined) ??
			(usingOverride ? overrideThinking : undefined) ??
			config.defaultThinkingLevel ??
			(targetModel.reasoning ? "medium" : "off");
		const effectiveThinking = this.clampThinking(targetModel, rawThinking) as ThinkingLevel;

		const sm = existing ? existing.session.sessionManager : SessionManager.open(this.sessionFileFor(cid), this.paths.sessionsDir, cwd);
		const cursor = readSyncCursor(sm);
		const delta = translateTranscriptDelta({
			transcriptPath: bridge?.transcriptPath,
			artifactDirectoryPath: bridge?.artifactDirectoryPath,
			afterStepIndex: cursor.lastSyncedStepIndex,
			prevArtifactHashes: cursor.artifactHashes,
			fallbackModel: bridge?.modelName,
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
		if (current && current.cwd === cwd && current.toolsKey === toolsKey) {
			const modelChanged =
				!current.session.model ||
				current.session.model.provider !== targetModel.provider ||
				current.session.model.id !== targetModel.id;
			if (modelChanged) {
				await current.session.setModel(targetModel);
			}
			if (current.session.thinkingLevel !== effectiveThinking) {
				current.session.setThinkingLevel(effectiveThinking);
			}
			return { cid, cwd, session: current.session, delta };
		}

		if (current) {
			current.session.dispose();
			this.managed.delete(cid);
		}

		const settingsManager = createIsolatedSettingsManager(cwd, this.paths);
		const resourceLoader = await createIsolatedResourceLoader(cwd, this.paths.agentDir);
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
		if (session.model.provider !== targetModel.provider || session.model.id !== targetModel.id) {
			await session.setModel(targetModel);
		}
		if (session.thinkingLevel !== effectiveThinking) {
			session.setThinkingLevel(effectiveThinking);
		}

		this.managed.set(cid, { session, cwd, toolsKey });
		return { cid, cwd, session, delta };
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
		const { cid, cwd, session, delta } = await this.syncAndOpen(params);
		const runId = randomUUID().slice(0, 8);
		const logPath = path.join(this.paths.logsDir, `${runId}.log`);
		const touchedByPi = new Set<string>();

		const run: RunState = {
			runId,
			conversationId: cid,
			status: "running",
			task: params.task,
			model: session.model ? `${session.model.provider}/${session.model.id}` : undefined,
			thinkingLevel: session.thinkingLevel,
			startedAt: new Date().toISOString(),
			syncedSteps: delta.stats.syncedSteps,
			translatedMessages: delta.messages.length,
			toolTrace: [],
			outputText: "",
			modifiedFiles: [],
			logPath,
		};

		this.runs.set(runId, run);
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
			if (params.signal.aborted) {
				onSignalAbort();
			} else {
				params.signal.addEventListener("abort", onSignalAbort, { once: true });
			}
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
					await session.prompt(params.task, { expandPromptTemplates: false });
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
		if (delivery === "followUp") {
			await entry.session.followUp(message);
		} else {
			await entry.session.steer(message);
		}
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
		for (const cid of Object.keys(config.sessionOverrides)) {
			ids.add(cid);
		}
		const disabledSet = new Set(config.disabledModels);
		const effectiveDefault = this.resolveEffectiveDefault(avail, config);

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
				thinkingLevel = this.clampThinking(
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

	inspectSync(conversationId?: string) {
		const cid = this.resolveConversationId(conversationId);
		const bridge = readBridgeContext(cid === "default" ? undefined : cid) ?? readBridgeContext();
		const file = this.sessionFileFor(cid);
		const active = this.managed.get(cid);
		const sm = active
			? active.session.sessionManager
			: fs.existsSync(file)
				? SessionManager.open(file, this.paths.sessionsDir, bridge?.cwd || process.cwd())
				: undefined;
		const cursor = sm ? readSyncCursor(sm) : { lastSyncedStepIndex: -1, artifactHashes: {} };
		const pendingDelta = translateTranscriptDelta({
			transcriptPath: bridge?.transcriptPath,
			artifactDirectoryPath: bridge?.artifactDirectoryPath,
			afterStepIndex: cursor.lastSyncedStepIndex,
			prevArtifactHashes: cursor.artifactHashes,
			fallbackModel: bridge?.modelName,
		});
		const persistedMessages: AgentMessage[] = sm ? sm.buildSessionContext().messages : [];
		return {
			conversationId: cid,
			bridge,
			cursor,
			persistedMessageCount: persistedMessages.length,
			persistedPreview: persistedMessages.slice(-8).map((m) => ({
				role: m.role,
				summary: summarizeMessage(m),
			})),
			pendingDeltaStats: pendingDelta.stats,
			pendingPreview: pendingDelta.messages.map((m) => ({
				role: m.role,
				summary: summarizeMessage(m),
			})),
		};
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

	async getModelsSnapshot(opts?: { includeDisabled?: boolean }): Promise<ModelsSnapshot> {
		const mr = await this.getModelRuntime();
		const avail = await mr.getAvailable();
		const config = this.modelConfig.read();
		const disabledSet = new Set(config.disabledModels);
		const effectiveDefault = this.resolveEffectiveDefault(avail, config);
		const defaultKey = effectiveDefault.model
			? modelKey(effectiveDefault.model.provider, effectiveDefault.model.id)
			: undefined;
		const configuredDefaultModel = config.defaultModel
			? modelKey(config.defaultModel.provider, config.defaultModel.model)
			: undefined;

		const allInfos: ModelInfo[] = avail.map((m) => {
			const key = modelKey(m.provider, m.id);
			return {
				provider: m.provider,
				id: m.id,
				key,
				name: m.name,
				reasoning: m.reasoning,
				contextWindow: m.contextWindow,
				enabled: !disabledSet.has(key),
				isDefault: key === defaultKey,
			};
		});

		const enabledCount = allInfos.filter((m) => m.enabled).length;
		const models = opts?.includeDisabled ? allInfos : allInfos.filter((m) => m.enabled);

		return {
			models,
			defaultModel: defaultKey,
			configuredDefaultModel,
			defaultSource: effectiveDefault.source,
			defaultThinkingLevel: effectiveDefault.thinkingLevel,
			enabledCount,
			totalCount: allInfos.length,
			disabledModels: config.disabledModels,
		};
	}

	async listModels(opts?: { includeDisabled?: boolean }): Promise<ModelInfo[]> {
		return (await this.getModelsSnapshot(opts)).models;
	}

	async setDefaultModel(opts: {
		provider?: string;
		model?: string;
		thinkingLevel?: ThinkingLevelValue;
	}) {
		if (!opts.provider && !opts.model && opts.thinkingLevel === undefined) {
			throw new Error("Provide model (with optional provider) and/or thinkingLevel for action='set_default'.");
		}
		const mr = await this.getModelRuntime();
		const avail = await mr.getAvailable();

		let resolvedModel: Model<Api> | undefined;
		if (opts.provider || opts.model) {
			if (!opts.model) {
				throw new Error("model is required when provider is specified for action='set_default'.");
			}
			resolvedModel = this.findModel(avail, opts.provider, opts.model);
		}

		const { config, autoEnabled } = this.modelConfig.setDefault({
			provider: resolvedModel?.provider,
			model: resolvedModel?.id,
			thinkingLevel: opts.thinkingLevel,
		});
		const effectiveDefault = this.resolveEffectiveDefault(avail, config);

		if (effectiveDefault.model) {
			const target = effectiveDefault.model;
			const targetThinking = effectiveDefault.thinkingLevel as ThinkingLevel;
			for (const [cid, entry] of this.managed.entries()) {
				if (entry.session.isStreaming) continue;
				if (config.sessionOverrides[cid]) continue;
				if (!entry.session.model || entry.session.model.provider !== target.provider || entry.session.model.id !== target.id) {
					await entry.session.setModel(target);
				}
				if (entry.session.thinkingLevel !== targetThinking) {
					entry.session.setThinkingLevel(targetThinking);
				}
			}
		}

		return {
			defaultModel: effectiveDefault.model
				? modelKey(effectiveDefault.model.provider, effectiveDefault.model.id)
				: undefined,
			defaultProvider: effectiveDefault.model?.provider,
			defaultModelId: effectiveDefault.model?.id,
			defaultThinkingLevel: effectiveDefault.thinkingLevel,
			defaultSource: effectiveDefault.source,
			autoEnabled,
		};
	}

	async setModel(
		conversationId: string | undefined,
		provider: string | undefined,
		modelId: string,
		thinkingLevel?: ThinkingLevelValue,
	) {
		const cid = this.resolveConversationId(conversationId);
		const mr = await this.getModelRuntime();
		const avail = await mr.getAvailable();
		const target = this.findModel(avail, provider, modelId);
		const key = modelKey(target.provider, target.id);
		const configBefore = this.modelConfig.read();

		if (configBefore.disabledModels.includes(key)) {
			throw new Error(`Model ${key} is disabled in Pi Partner settings. Enable it first or choose an enabled model.`);
		}

		const effectiveDefault = this.resolveEffectiveDefault(avail, configBefore);
		const effectiveThinking = this.clampThinking(
			target,
			thinkingLevel ?? configBefore.defaultThinkingLevel ?? effectiveDefault.thinkingLevel,
		);

		this.modelConfig.setSessionOverride(cid, {
			provider: target.provider,
			model: target.id,
			...(thinkingLevel !== undefined ? { thinkingLevel: effectiveThinking } : {}),
		});

		const entry = this.managed.get(cid);
		if (entry && !entry.session.isStreaming) {
			if (!entry.session.model || entry.session.model.provider !== target.provider || entry.session.model.id !== target.id) {
				await entry.session.setModel(target);
			}
			if (entry.session.thinkingLevel !== effectiveThinking) {
				entry.session.setThinkingLevel(effectiveThinking as ThinkingLevel);
			}
		}

		return {
			conversationId: cid,
			model: key,
			thinkingLevel: effectiveThinking,
			modelSource: "override" as const,
		};
	}

	async clearSessionModel(conversationId?: string) {
		const cid = this.resolveConversationId(conversationId);
		const { config, existed } = this.modelConfig.clearSessionOverride(cid);
		const mr = await this.getModelRuntime();
		const avail = await mr.getAvailable();
		const effectiveDefault = this.resolveEffectiveDefault(avail, config);

		const entry = this.managed.get(cid);
		if (entry && !entry.session.isStreaming && effectiveDefault.model) {
			const target = effectiveDefault.model;
			const targetThinking = effectiveDefault.thinkingLevel as ThinkingLevel;
			if (!entry.session.model || entry.session.model.provider !== target.provider || entry.session.model.id !== target.id) {
				await entry.session.setModel(target);
			}
			if (entry.session.thinkingLevel !== targetThinking) {
				entry.session.setThinkingLevel(targetThinking);
			}
		}

		return {
			conversationId: cid,
			model: effectiveDefault.model
				? modelKey(effectiveDefault.model.provider, effectiveDefault.model.id)
				: undefined,
			thinkingLevel: effectiveDefault.thinkingLevel,
			modelSource: "default" as const,
			cleared: existed,
		};
	}

	async setEnabledModels(opts: {
		provider?: string;
		model?: string;
		enabled?: boolean;
		enable?: string[];
		disable?: string[];
		enabledModels?: string[];
		disabledModels?: string[];
	}) {
		const mr = await this.getModelRuntime();
		const avail = await mr.getAvailable();
		const allKeys = avail.map((m) => modelKey(m.provider, m.id));
		const allKeySet = new Set(allKeys);
		const currentConfig = this.modelConfig.read();
		const nextDisabled = new Set<string>(currentConfig.disabledModels);
		let mutated = false;

		const resolveExplicitKey = (raw: string, explicitProvider?: string): string => {
			const found = this.findModel(avail, explicitProvider, raw);
			return modelKey(found.provider, found.id);
		};

		if (opts.enabledModels !== undefined) {
			mutated = true;
			const allowSet = new Set(opts.enabledModels.map((item) => resolveExplicitKey(item)));
			nextDisabled.clear();
			for (const k of allKeys) {
				if (!allowSet.has(k)) nextDisabled.add(k);
			}
		}

		if (opts.disabledModels !== undefined) {
			mutated = true;
			nextDisabled.clear();
			for (const item of opts.disabledModels) {
				const trimmed = item.trim();
				if (!trimmed) continue;
				if (allKeySet.has(trimmed)) {
					nextDisabled.add(trimmed);
				} else {
					const match = avail.find((m) => m.id === trimmed);
					nextDisabled.add(match ? modelKey(match.provider, match.id) : trimmed);
				}
			}
		}

		if (opts.enable !== undefined) {
			mutated = true;
			for (const item of opts.enable) {
				nextDisabled.delete(resolveExplicitKey(item));
			}
		}

		if (opts.disable !== undefined) {
			mutated = true;
			for (const item of opts.disable) {
				const trimmed = item.trim();
				if (!trimmed) continue;
				if (allKeySet.has(trimmed)) {
					nextDisabled.add(trimmed);
				} else {
					const match = avail.find((m) => m.id === trimmed);
					nextDisabled.add(match ? modelKey(match.provider, match.id) : trimmed);
				}
			}
		}

		if (opts.model !== undefined) {
			if (opts.enabled === undefined) {
				throw new Error("enabled boolean is required when toggling a model.");
			}
			mutated = true;
			const key = resolveExplicitKey(opts.model, opts.provider);
			if (opts.enabled) nextDisabled.delete(key);
			else nextDisabled.add(key);
		} else if (opts.provider !== undefined) {
			if (opts.enabled === undefined) {
				throw new Error("enabled boolean is required when toggling a provider.");
			}
			mutated = true;
			const matching = avail.filter((m) => m.provider === opts.provider);
			if (matching.length === 0) {
				throw new Error(`Provider not found or has no available models: ${opts.provider}`);
			}
			for (const m of matching) {
				const key = modelKey(m.provider, m.id);
				if (opts.enabled) nextDisabled.delete(key);
				else nextDisabled.add(key);
			}
		}

		if (!mutated) {
			throw new Error("Specify enabledModels, disabledModels, enable, disable, or (provider/model + enabled) for action='set_enabled'.");
		}

		const firstEnabled = avail.find((m) => !nextDisabled.has(modelKey(m.provider, m.id)));
		const enabledFallback: ModelRef | undefined = firstEnabled
			? { provider: firstEnabled.provider, model: firstEnabled.id }
			: undefined;

		const { config, defaultChangedTo, clearedOverrides } = this.modelConfig.updateDisabledModels(
			[...nextDisabled],
			enabledFallback,
		);

		const effectiveDefault = this.resolveEffectiveDefault(avail, config);
		if (effectiveDefault.model) {
			const clearedSet = new Set(clearedOverrides);
			const target = effectiveDefault.model;
			const targetThinking = effectiveDefault.thinkingLevel as ThinkingLevel;
			for (const [cid, entry] of this.managed.entries()) {
				if (entry.session.isStreaming) continue;
				const affectedByDefault = defaultChangedTo !== undefined && !config.sessionOverrides[cid];
				const affectedByClear = clearedSet.has(cid);
				if (!affectedByDefault && !affectedByClear) continue;
				if (!entry.session.model || entry.session.model.provider !== target.provider || entry.session.model.id !== target.id) {
					await entry.session.setModel(target);
				}
				if (entry.session.thinkingLevel !== targetThinking) {
					entry.session.setThinkingLevel(targetThinking);
				}
			}
		}

		const snapshot = await this.getModelsSnapshot({ includeDisabled: true });
		return {
			...snapshot,
			defaultChangedTo,
			clearedOverrides,
		};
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
