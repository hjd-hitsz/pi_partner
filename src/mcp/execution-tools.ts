import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { SessionHub } from "../session-hub.js";
import type { RunState } from "../types.js";
import { getRunningVersion } from "../updater.js";
import { formatOutputPageText, formatRunText, THINKING_LEVEL_ENUM } from "./formatters.js";

function stripHeavyPatches(run: RunState): RunState {
	if (!run.diffSummary?.files.length) return run;
	return {
		...run,
		diffSummary: {
			...run.diffSummary,
			files: run.diffSummary.files.map((f) => ({ ...f, patch: "" })),
		},
	};
}

function stripRunForList(run: RunState): RunState {
	const base = stripHeavyPatches(run);
	if (!base.thinkingTrace?.length) return base;
	return {
		...base,
		thinkingTrace: undefined,
	};
}

function compactStatusPayload<T extends RunState & { runs?: RunState[] }>(run: T, keepPatches: boolean): T {
	const base = (keepPatches ? run : stripHeavyPatches(run)) as T;
	if (!base.runs?.length) return base;
	return {
		...base,
		runs: base.runs.map(stripRunForList),
	};
}

function createProgressForwarder(extra: {
	_meta?: { progressToken?: string | number };
	sendNotification: (notification: {
		method: "notifications/progress";
		params: { progressToken: string | number; progress: number; message: string };
	}) => Promise<void>;
}) {
	const progressToken = extra._meta?.progressToken;
	if (progressToken === undefined) return undefined;
	return ({ progress, message }: { progress: number; message: string }) => {
		void extra
			.sendNotification({
				method: "notifications/progress",
				params: {
					progressToken,
					progress,
					message,
				},
			})
			.catch(() => undefined);
	};
}

export function registerExecutionTools(server: McpServer, hub: SessionHub): void {
	registerAppTool(
		server,
		"execute",
		{
			title: "Execute in Pi Partner",
			description:
				"Sync active Antigravity context into Pi SessionManager and execute a substantial coding, refactoring, or build/test verification task with the user's configured Pi model (avoid delegating trivial single-file writes whose exact content is already known). Supports warm context forking (`fork`, `branchId`), isolated Git Worktree concurrency (`worktree`), and an optional wake-up timer (`waitSeconds`). Runs automatically as a native background task—call `monitor` once in the same turn to open the right-hand live dashboard and yield the turn to wait for automatic wakeup. If `waitSeconds` expires while Pi is still running, you wake up with live progress while Pi keeps running; inspect/steer/abort or call `wait` to keep watching.",
			inputSchema: {
				task: z
					.string()
					.min(1)
					.describe(
						"Contract prompt for Pi specifying functional goal, target files/boundaries, constraints, and verification commands (avoid pasting full verbatim file contents for trivial writes)",
					),
				conversationId: z.string().optional().describe("Antigravity conversation UUID (auto-injected by hook)"),
				cwd: z.string().optional().describe("Workspace directory override"),
				mode: z
					.enum(["sync", "async"])
					.optional()
					.describe(
						"Omit by default (runs to completion inside Antigravity's native background task). Only pass 'async' on non-Antigravity hosts lacking background MCP support.",
					),
				waitSeconds: z
					.number()
					.int()
					.min(1)
					.max(3600)
					.optional()
					.describe(
						"Optional wake-up timer in seconds (e.g. expected completion time such as 120-300). If Pi finishes earlier, wakes immediately; if still running when time is up, wakes you up while Pi keeps running so you can inspect, steer, abort, or call `wait`. Omit to wait until full completion.",
					),
				provider: z.string().optional().describe("Optional Pi provider override"),
				model: z.string().optional().describe("Optional Pi model ID override"),
				thinkingLevel: THINKING_LEVEL_ENUM.optional().describe("Optional thinking level override"),
				tools: z.array(z.string()).optional().describe("Optional Pi built-in tool allowlist override"),
				label: z.string().optional().describe("Optional short label shown in the multi-run dashboard switcher"),
				branchId: z.string().optional().describe("Optional target branch ID (defaults to active conversation branch)"),
				fork: z
					.boolean()
					.optional()
					.describe("Fork a warm child branch from the current synced leaf before executing (preserves prompt cache)"),
				forkLabel: z.string().optional().describe("Optional label for the newly forked branch"),
				worktree: z
					.union([z.boolean(), z.literal("auto")])
					.optional()
					.describe("Isolation override: true forces Git worktree, false forces in-place, omit/'auto' follows global policy (default 'smart')"),
				maxOutputChars: z
					.number()
					.int()
					.min(500)
					.max(50000)
					.optional()
					.describe("Optional block-safe output truncation budget in chars (default 6000); read remainder via status(offset, limit)"),
			},
			_meta: {
				ui: { resourceUri: "ui://pi-partner/run-card.html" },
			},
		},
		async (args, extra) => {
			const onProgress = createProgressForwarder(extra);
			const run = await hub.execute({
				...args,
				signal: extra.signal,
				onProgress,
			});
			const compactRun = stripHeavyPatches(run);
			return {
				content: [
					{
						type: "text",
						text: formatRunText(run, {
							maxOutputChars: args.maxOutputChars,
							wakeAfterSeconds: args.waitSeconds,
						}),
					},
				],
				structuredContent: compactRun as unknown as Record<string, unknown>,
			};
		},
	);

	server.registerTool(
		"wait",
		{
			title: "Wait for Pi Partner Run",
			description:
				"Re-attach to an active Pi Partner run in the background until it finishes or an optional wake-up timer (`waitSeconds`) expires. Use after waking up from a `waitSeconds` timer on `execute`/`wait` (optionally after `steer`) so Antigravity wakes you automatically when Pi completes or at the next wake-up time. Returns immediately if the run has already ended.",
			inputSchema: {
				conversationId: z.string().optional(),
				runId: z.string().optional().describe("Target run ID (required if multiple concurrent runs are active)"),
				waitSeconds: z
					.number()
					.int()
					.min(1)
					.max(3600)
					.optional()
					.describe("Optional next wake-up timer in seconds; omit to wait until full completion."),
				maxOutputChars: z
					.number()
					.int()
					.min(500)
					.max(50000)
					.optional()
					.describe("Optional block-safe output truncation budget in chars (default 6000)"),
			},
		},
		async (args, extra) => {
			const onProgress = createProgressForwarder(extra);
			const run = await hub.wait({
				conversationId: args.conversationId,
				runId: args.runId,
				waitSeconds: args.waitSeconds,
				signal: extra.signal,
				onProgress,
			});
			const compactRun = stripHeavyPatches(run);
			return {
				content: [
					{
						type: "text",
						text: formatRunText(run, {
							maxOutputChars: args.maxOutputChars,
							wakeAfterSeconds: args.waitSeconds,
						}),
					},
				],
				structuredContent: compactRun as unknown as Record<string, unknown>,
			};
		},
	);

	server.registerTool(
		"status",
		{
			title: "Pi Partner Run Status",
			description:
				"Check live or latest Pi Partner run status, tool trace, net-delta diff, context usage, or paginated full output (`offset`, `limit`). Use for on-demand inspection only—never poll in a timer loop while execute runs in the background.",
			inputSchema: {
				conversationId: z.string().optional(),
				runId: z.string().optional(),
				offset: z.number().int().min(0).optional().describe("Character offset for paginated full output"),
				limit: z.number().int().min(200).max(50000).optional().describe("Page size in chars (default 6000)"),
				includeDiff: z.boolean().optional().describe("Include live net-delta patch content"),
				diffFile: z.string().optional().describe("Fetch detailed patch for a single relative file path"),
				includeRuns: z.boolean().optional().describe("Include recent runs list for the conversation"),
				sinceRev: z.number().int().min(0).optional().describe("Internal UI stream revision cursor"),
				sinceStructureRev: z.number().int().min(0).optional().describe("Internal UI structural revision cursor"),
				waitMs: z.number().int().min(0).max(5000).optional().describe("Internal UI long-poll wait budget in milliseconds"),
				deltaOnly: z.boolean().optional().describe("Internal UI mode returning incremental thinking/output deltas when structure is unchanged"),
				thinkingId: z.string().optional().describe("Internal UI active streaming thinking block ID"),
				thinkingChars: z.number().int().min(0).optional().describe("Internal UI received char count for active thinking block"),
				outputChars: z.number().int().min(0).optional().describe("Internal UI received char count for live outputText"),
			},
		},
		async (
			{
				conversationId,
				runId,
				offset,
				limit,
				includeDiff,
				diffFile,
				includeRuns,
				sinceRev,
				sinceStructureRev,
				waitMs,
				deltaOnly,
				thinkingId,
				thinkingChars,
				outputChars,
			},
			extra,
		) => {
			if (waitMs && waitMs > 0) {
				await hub.waitForRunUpdate(conversationId, runId, {
					sinceRev,
					waitMs,
					signal: extra.signal,
				});
			}

			if (
				deltaOnly &&
				!includeDiff &&
				!diffFile &&
				offset === undefined &&
				limit === undefined
			) {
				const delta = hub.getStatusDelta(conversationId, runId, {
					sinceRev,
					sinceStructureRev,
					thinkingId,
					thinkingChars,
					outputChars,
				});
				if (delta) {
					return {
						content: [{ type: "text", text: "" }],
						structuredContent: delta as unknown as Record<string, unknown>,
					};
				}
			}

			const run = hub.getStatus(conversationId, runId, {
				offset,
				limit,
				includeDiff,
				diffFile,
				includeRuns,
			});
			if (!run) {
				return {
					content: [{ type: "text", text: "No Pi Partner runs recorded for this conversation." }],
					structuredContent: { found: false },
				};
			}
			const payload = compactStatusPayload(run, Boolean(includeDiff || diffFile));
			const text = run.outputPage ? formatOutputPageText(run, run.outputPage) : formatRunText(run);
			return {
				content: [{ type: "text", text }],
				structuredContent: payload as unknown as Record<string, unknown>,
			};
		},
	);

	server.registerTool(
		"steer",
		{
			title: "Steer Pi Partner",
			description: "Send mid-run steering guidance or a follow-up prompt to an active Pi session.",
			inputSchema: {
				message: z.string().min(1),
				delivery: z.enum(["steer", "followUp"]).optional().describe("steer interrupts after current tool; followUp queues after run"),
				conversationId: z.string().optional(),
				runId: z.string().optional().describe("Target run ID when multiple concurrent runs are active"),
			},
		},
		async ({ conversationId, message, delivery, runId }) => {
			const res = await hub.steer(conversationId, message, delivery ?? "steer", runId);
			let text: string;
			if (!res.delivered) {
				text = `Run ${res.runId ?? ""} for conversation ${res.conversationId} is no longer running (${res.runStatus ?? "idle"}); ${res.delivery} message was not sent. Call status or wait to inspect the final result.`.replace("  ", " ");
			} else if (!res.watcherAttached) {
				const runArg = res.runId ? `runId="${res.runId}"` : "";
				text = `Sent ${res.delivery} message to conversation ${res.conversationId}${res.runId ? ` (run ${res.runId})` : ""}. No background watcher is currently attached—call wait(${runArg}) before ending your turn so you wake up on completion.`;
			} else {
				text = `Sent ${res.delivery} message to conversation ${res.conversationId}${res.runId ? ` (run ${res.runId})` : ""}.`;
			}
			return {
				content: [{ type: "text", text }],
				structuredContent: res,
			};
		},
	);

	server.registerTool(
		"abort",
		{
			title: "Abort Pi Partner Run",
			description: "Abort a currently running Pi Partner execution cleanly.",
			inputSchema: {
				conversationId: z.string().optional(),
				runId: z.string().optional().describe("Target run ID when multiple concurrent runs are active"),
			},
		},
		async ({ conversationId, runId }) => {
			const res = await hub.abort(conversationId, runId);
			return {
				content: [
					{
						type: "text",
						text: res.aborted
							? `Aborted run ${res.runId ?? ""} for ${res.conversationId}.`.replace("  ", " ")
							: `No active run for ${res.conversationId}.`,
					},
				],
				structuredContent: res,
			};
		},
	);

	registerAppTool(
		server,
		"monitor",
		{
			title: "Pi Partner Dashboard",
			description:
				"Open or refresh the interactive Pi Partner Side Panel (aux_pane) / Full-Page dashboard. Call once immediately after starting background `execute` to keep live progress docked on the right.",
			inputSchema: {
				conversationId: z.string().optional(),
			},
			_meta: {
				ui: { resourceUri: "ui://pi-partner/dashboard.html" },
				"com.google.antigravity/ui": {
					entrypoints: [
						{ type: "aux_pane", title: "Pi Partner" },
						{ type: "global", title: "Pi Partner" },
					],
				},
			},
		},
		async ({ conversationId }) => {
			const [sessions, modelsSnapshot] = await Promise.all([
				hub.listSessions(),
				hub.getModelsSnapshot({ includeDisabled: true }),
			]);
			const skillsSnapshot = hub.getSkillsSnapshot({ conversationId });
			const activeRaw = hub.getStatus(conversationId, undefined, { includeRuns: true });
			const active = activeRaw ? compactStatusPayload(activeRaw, false) : undefined;
			const runs = hub.getConversationRuns(conversationId).map(stripRunForList);
			const branchesSnapshot = hub.listBranches(conversationId);
			const worktreeMode = hub.getWorktreeMode();
			const uiLanguage = hub.getUiLanguage();
			const worktrees = hub.listWorktrees(conversationId);
			const inspect = hub.inspectSync(conversationId);
			const version = getRunningVersion();
			return {
				content: [
					{
						type: "text",
						text: `Pi Partner Dashboard v${version} (${sessions.length} session(s), branch=${branchesSnapshot.activeBranchId}, worktreeMode=${worktreeMode}, default=${modelsSnapshot.defaultModel ?? "none"}, enabled=${modelsSnapshot.enabledCount}/${modelsSnapshot.totalCount}, skills=${skillsSnapshot.loadedCount}/${skillsSnapshot.totalCount}).${active ? `\n${formatRunText(active)}` : ""}`,
					},
				],
				structuredContent: {
					version,
					sessions,
					active,
					runs,
					branches: branchesSnapshot.branches,
					activeBranchId: branchesSnapshot.activeBranchId,
					worktreeMode,
					uiLanguage,
					worktrees,
					contextUsage: inspect.contextUsage,
					skills: skillsSnapshot,
					models: modelsSnapshot.models,
					defaultModel: modelsSnapshot.defaultModel,
					defaultSource: modelsSnapshot.defaultSource,
					defaultThinkingLevel: modelsSnapshot.defaultThinkingLevel,
					enabledCount: modelsSnapshot.enabledCount,
					totalCount: modelsSnapshot.totalCount,
				},
			};
		},
	);
}
