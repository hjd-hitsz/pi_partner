import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { AgentMessage, ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import {
	type AgentSession,
	createAgentSession,
	type ModelRuntime,
	SessionManager,
} from "@earendil-works/pi-coding-agent";
import { listBridgeContexts, readBridgeContext } from "./bridge.js";
import {
	createIsolatedModelRuntime,
	createIsolatedResourceLoader,
	createIsolatedSettingsManager,
	getIsolatedPaths,
} from "./runtime.js";
import { translateTranscriptDelta } from "./translator.js";
import type { RunState, SessionSummary } from "./types.js";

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

	private async resolveModel(provider?: string, modelId?: string) {
		if (!provider && !modelId) return undefined;
		const mr = await this.getModelRuntime();
		if (provider && modelId) {
			const m = mr.getModel(provider, modelId);
			if (!m) throw new Error(`Model not found: ${provider}/${modelId}`);
			return m;
		}
		const target = modelId!;
		const available = await mr.getAvailable();
		const found = available.find((m) => m.id === target || `${m.provider}/${m.id}` === target);
		if (!found) throw new Error(`Available model not found matching: ${target}`);
		return found;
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

		const requestedModel = await this.resolveModel(opts.provider, opts.model);
		const current = this.managed.get(cid);
		if (current && current.cwd === cwd && current.toolsKey === toolsKey) {
			if (requestedModel) await current.session.setModel(requestedModel);
			if (opts.thinkingLevel) current.session.setThinkingLevel(opts.thinkingLevel);
			return { cid, cwd, session: current.session, delta };
		}

		if (current) {
			current.session.dispose();
			this.managed.delete(cid);
		}

		const modelRuntime = await this.getModelRuntime();
		const settingsManager = createIsolatedSettingsManager(cwd, this.paths);
		const resourceLoader = await createIsolatedResourceLoader(cwd, this.paths.agentDir);
		const { session } = await createAgentSession({
			cwd,
			agentDir: this.paths.agentDir,
			modelRuntime,
			model: requestedModel,
			thinkingLevel: opts.thinkingLevel,
			tools,
			resourceLoader,
			sessionManager: sm,
			settingsManager,
		});

		if (!session.model) {
			session.dispose();
			throw new Error("No authenticated Pi model available. Configure a model/key in ~/.pi/agent/models.json or auth.json.");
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
	}): Promise<RunState> {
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
				log(`TOOL_START ${event.toolName} ${preview}`);
			} else if (event.type === "tool_execution_end") {
				const item = run.toolTrace.find((t) => t.id === event.toolCallId);
				const resPreview = summarize(event.result, 400);
				if (item) {
					item.status = event.isError ? "error" : "done";
					item.resultPreview = resPreview;
					item.endedAt = new Date().toISOString();
				}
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
				await session.prompt(params.task, { expandPromptTemplates: false });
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
				run.endedAt = new Date().toISOString();
				unsub();
				logStream.end();
			}
		})();

		if (params.mode === "async") return structuredClone(run);

		const waitMs = Math.max(1, params.waitSeconds ?? 240) * 1000;
		await Promise.race([runPromise, new Promise((resolve) => setTimeout(resolve, waitMs))]);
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

	listSessions(): SessionSummary[] {
		const bridgeMap = new Map(listBridgeContexts().map((b) => [b.conversationId, b]));
		const ids = new Set<string>([...bridgeMap.keys(), ...this.managed.keys()]);
		if (fs.existsSync(this.paths.sessionsDir)) {
			for (const f of fs.readdirSync(this.paths.sessionsDir)) {
				if (f.endsWith(".jsonl")) ids.add(f.slice(0, -6));
			}
		}

		const out: SessionSummary[] = [];
		for (const cid of ids) {
			const file = this.sessionFileFor(cid);
			const active = this.managed.get(cid);
			const bridge = bridgeMap.get(cid);
			let lastSyncedStepIndex = -1;
			let model = active?.session.model ? `${active.session.model.provider}/${active.session.model.id}` : undefined;
			let thinkingLevel: string | undefined = active?.session.thinkingLevel;

			if (fs.existsSync(file)) {
				const sm = active?.session.sessionManager ?? SessionManager.open(file, this.paths.sessionsDir, bridge?.cwd || process.cwd());
				lastSyncedStepIndex = readSyncCursor(sm).lastSyncedStepIndex;
				const ctx = sm.buildSessionContext();
				if (!model && ctx.model) model = `${ctx.model.provider}/${ctx.model.modelId}`;
				thinkingLevel ??= ctx.thinkingLevel;
			}

			out.push({
				conversationId: cid,
				cwd: active?.cwd || bridge?.cwd || process.cwd(),
				sessionFile: file,
				model,
				thinkingLevel,
				lastSyncedStepIndex,
				lastRunStatus: this.latestRunByConv.get(cid)?.status,
				updatedAt: bridge?.updatedAt || new Date().toISOString(),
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
		return { conversationId: cid, reset: true };
	}

	async listModels() {
		const mr = await this.getModelRuntime();
		const avail = await mr.getAvailable();
		return avail.map((m) => ({
			provider: m.provider,
			id: m.id,
			name: m.name,
			reasoning: m.reasoning,
			contextWindow: m.contextWindow,
		}));
	}

	async setModel(conversationId: string | undefined, provider: string, modelId: string, thinkingLevel?: ThinkingLevel) {
		const { cid, session } = await this.syncAndOpen({ conversationId, provider, model: modelId, thinkingLevel });
		return {
			conversationId: cid,
			model: session.model ? `${session.model.provider}/${session.model.id}` : undefined,
			thinkingLevel: session.thinkingLevel,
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
