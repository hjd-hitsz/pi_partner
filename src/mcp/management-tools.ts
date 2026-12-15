import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { SessionHub } from "../session-hub.js";
import { checkForUpdate, installUpdate } from "../updater.js";
import {
	formatBranchesText,
	formatModelsListText,
	formatUpdateCheckText,
	formatWorktreesText,
	THINKING_LEVEL_ENUM,
	UI_LANGUAGE_ENUM,
	WORKTREE_MODE_ENUM,
} from "./formatters.js";

export function registerManagementTools(server: McpServer, hub: SessionHub): void {
	server.registerTool(
		"sessions",
		{
			title: "Manage Pi Partner Sessions",
			description:
				"List mapped sessions, inspect synced context/branches/worktrees, compact or queue compaction, reset, fork/switch/delete warm branches, and manage or apply Git worktrees.",
			inputSchema: {
				action: z.enum([
					"list",
					"inspect",
					"compact",
					"cancel_compact",
					"reset",
					"branches",
					"fork",
					"switch_branch",
					"delete_branch",
					"set_worktree_mode",
					"get_ui_language",
					"set_ui_language",
					"worktrees",
					"apply_worktree",
					"cleanup_worktree",
				]),
				conversationId: z.string().optional(),
				branchId: z.string().optional().describe("Target branch ID for compact, reset, switch_branch, delete_branch"),
				fromBranchId: z.string().optional().describe("Source branch ID to fork from (defaults to active branch)"),
				label: z.string().optional().describe("Human-readable label for a newly forked branch"),
				queueIfRunning: z.boolean().optional().describe("For action='compact': queue compaction after active run finishes"),
				worktreeMode: WORKTREE_MODE_ENUM.optional().describe("Global worktree policy for action='set_worktree_mode'"),
				uiLanguage: UI_LANGUAGE_ENUM.optional().describe("Global UI language ('en' or 'zh') for action='set_ui_language'"),
				runId: z.string().optional().describe("Worktree run ID for action='apply_worktree' or 'cleanup_worktree'"),
				cleanupAfter: z.boolean().optional().describe("For action='apply_worktree': remove worktree immediately after clean apply"),
				force: z.boolean().optional().describe("For action='cleanup_worktree': force cleanup"),
			},
		},
		async ({
			action,
			conversationId,
			branchId,
			fromBranchId,
			label,
			queueIfRunning,
			worktreeMode,
			uiLanguage,
			runId,
			cleanupAfter,
			force,
		}) => {
			if (action === "list") {
				const sessions = await hub.listSessions();
				return {
					content: [{ type: "text", text: JSON.stringify(sessions, null, 2) }],
					structuredContent: { sessions, uiLanguage: hub.getUiLanguage() },
				};
			}
			if (action === "inspect") {
				const info = hub.inspectSync(conversationId);
				return {
					content: [{ type: "text", text: JSON.stringify(info, null, 2) }],
					structuredContent: info as unknown as Record<string, unknown>,
				};
			}
			if (action === "compact") {
				const res = await hub.compact(conversationId, { branchId, queueIfRunning });
				const text = res.queued
					? `Queued compaction for ${res.conversationId} (${res.branchId}) after current run completes.`
					: `Compacted ${res.conversationId} (${res.branchId}, ${res.tokensBefore} tokens).`;
				return {
					content: [{ type: "text", text }],
					structuredContent: res as unknown as Record<string, unknown>,
				};
			}
			if (action === "cancel_compact") {
				const res = hub.cancelQueuedCompact(conversationId, branchId);
				return {
					content: [
						{
							type: "text",
							text: res.cancelled
								? `Cancelled queued compaction for ${res.conversationId} (${res.branchId}).`
								: `No queued compaction for ${res.conversationId} (${res.branchId}).`,
						},
					],
					structuredContent: res as unknown as Record<string, unknown>,
				};
			}
			if (action === "branches") {
				const res = hub.listBranches(conversationId);
				return {
					content: [{ type: "text", text: formatBranchesText(res.conversationId, res.activeBranchId, res.branches) }],
					structuredContent: res as unknown as Record<string, unknown>,
				};
			}
			if (action === "fork") {
				const created = hub.forkBranch(conversationId, { fromBranchId, label });
				return {
					content: [
						{
							type: "text",
							text: `Forked branch ${created.branchId} ("${created.label}") from ${created.parentBranchId ?? "main"} in ${created.conversationId}.`,
						},
					],
					structuredContent: created as unknown as Record<string, unknown>,
				};
			}
			if (action === "switch_branch") {
				if (!branchId) throw new Error("branchId is required for sessions action='switch_branch'.");
				const switched = hub.switchBranch(conversationId, branchId);
				return {
					content: [
						{
							type: "text",
							text: `Switched active branch of ${switched.conversationId} to ${switched.branchId} ("${switched.label}").`,
						},
					],
					structuredContent: switched as unknown as Record<string, unknown>,
				};
			}
			if (action === "delete_branch") {
				if (!branchId) throw new Error("branchId is required for sessions action='delete_branch'.");
				const deleted = hub.deleteBranch(conversationId, branchId);
				return {
					content: [
						{
							type: "text",
							text: `Deleted branch ${branchId} from ${deleted.conversationId} (active=${deleted.activeBranchId}).`,
						},
					],
					structuredContent: deleted as unknown as Record<string, unknown>,
				};
			}
			if (action === "set_worktree_mode") {
				if (!worktreeMode) throw new Error("worktreeMode is required for sessions action='set_worktree_mode'.");
				const res = hub.setWorktreeMode(worktreeMode);
				return {
					content: [{ type: "text", text: `Global worktree mode set to ${res.worktreeMode}.` }],
					structuredContent: res as unknown as Record<string, unknown>,
				};
			}
			if (action === "get_ui_language") {
				const current = hub.getUiLanguage();
				return {
					content: [{ type: "text", text: `UI language is ${current}.` }],
					structuredContent: { uiLanguage: current },
				};
			}
			if (action === "set_ui_language") {
				if (!uiLanguage) throw new Error("uiLanguage is required for sessions action='set_ui_language'.");
				const res = hub.setUiLanguage(uiLanguage);
				return {
					content: [{ type: "text", text: `Global UI language set to ${res.uiLanguage}.` }],
					structuredContent: res as unknown as Record<string, unknown>,
				};
			}
			if (action === "worktrees") {
				const worktrees = hub.listWorktrees(conversationId);
				return {
					content: [{ type: "text", text: formatWorktreesText(worktrees) }],
					structuredContent: { worktrees },
				};
			}
			if (action === "apply_worktree") {
				if (!runId) throw new Error("runId is required for sessions action='apply_worktree'.");
				const res = hub.applyWorktree(runId, { cleanupAfter });
				return {
					content: [{ type: "text", text: res.message }],
					structuredContent: res as unknown as Record<string, unknown>,
				};
			}
			if (action === "cleanup_worktree") {
				if (!runId) throw new Error("runId is required for sessions action='cleanup_worktree'.");
				const res = hub.cleanupWorktree(runId, { force });
				return {
					content: [{ type: "text", text: `Cleaned up worktree for run ${runId}.` }],
					structuredContent: res as unknown as Record<string, unknown>,
				};
			}

			const res = hub.reset(conversationId, branchId);
			return {
				content: [{ type: "text", text: `Reset Pi Partner session for ${res.conversationId}.` }],
				structuredContent: res as unknown as Record<string, unknown>,
			};
		},
	);

	server.registerTool(
		"models",
		{
			title: "Manage Pi Partner Models",
			description:
				"List models from ~/.pi/agent/, configure the global default model/thinking level, set or clear a per-conversation model override, or enable/disable models in the model list.",
			inputSchema: {
				action: z.enum(["list", "set_default", "set", "use_default", "set_enabled"]),
				conversationId: z.string().optional().describe("Conversation UUID (used for action='set' and 'use_default')"),
				provider: z.string().optional().describe("Pi provider ID"),
				model: z.string().optional().describe("Model ID or provider/model key"),
				thinkingLevel: THINKING_LEVEL_ENUM.optional().describe("Thinking level override or default"),
				includeDisabled: z.boolean().optional().describe("Include disabled models when action='list'"),
				enabled: z.boolean().optional().describe("Enable/disable target model or provider for action='set_enabled'"),
				enable: z.array(z.string()).optional().describe("Model keys/IDs to enable for action='set_enabled'"),
				disable: z.array(z.string()).optional().describe("Model keys/IDs to disable for action='set_enabled'"),
				enabledModels: z.array(z.string()).optional().describe("Exact allowlist of model keys/IDs to keep enabled"),
				disabledModels: z.array(z.string()).optional().describe("Exact list of model keys/IDs to disable"),
			},
		},
		async ({
			action,
			conversationId,
			provider,
			model,
			thinkingLevel,
			includeDisabled,
			enabled,
			enable,
			disable,
			enabledModels,
			disabledModels,
		}) => {
			if (action === "list") {
				const snapshot = await hub.getModelsSnapshot({ includeDisabled });
				return {
					content: [{ type: "text", text: formatModelsListText(snapshot, includeDisabled) }],
					structuredContent: snapshot as unknown as Record<string, unknown>,
				};
			}
			if (action === "set_default") {
				const res = await hub.setDefaultModel({ provider, model, thinkingLevel });
				const autoNote = res.autoEnabled ? " (auto-enabled in model list)" : "";
				return {
					content: [
						{
							type: "text",
							text: `Global default model set to ${res.defaultModel ?? "none"} (thinking=${res.defaultThinkingLevel})${autoNote}.`,
						},
					],
					structuredContent: res as unknown as Record<string, unknown>,
				};
			}
			if (action === "set") {
				if (!model) {
					throw new Error("model (with optional provider or provider/model key) is required for models action='set'.");
				}
				const res = await hub.setModel(conversationId, provider, model, thinkingLevel);
				return {
					content: [
						{
							type: "text",
							text: `Switched conversation ${res.conversationId} to custom override ${res.model} (thinking=${res.thinkingLevel}).`,
						},
					],
					structuredContent: res as unknown as Record<string, unknown>,
				};
			}
			if (action === "use_default") {
				const res = await hub.clearSessionModel(conversationId);
				return {
					content: [
						{
							type: "text",
							text: `Conversation ${res.conversationId} now follows global default ${res.model ?? "none"} (thinking=${res.thinkingLevel}).`,
						},
					],
					structuredContent: res as unknown as Record<string, unknown>,
				};
			}
			const res = await hub.setEnabledModels({
				provider,
				model,
				enabled,
				enable,
				disable,
				enabledModels,
				disabledModels,
			});
			const notes: string[] = [];
			if (res.defaultChangedTo === null) notes.push("global default cleared (no enabled models left)");
			else if (res.defaultChangedTo) notes.push(`global default switched to ${res.defaultChangedTo}`);
			if (res.clearedOverrides.length > 0) notes.push(`cleared ${res.clearedOverrides.length} session override(s)`);
			const suffix = notes.length > 0 ? ` (${notes.join("; ")})` : "";
			return {
				content: [
					{
						type: "text",
						text: `Updated enabled models: ${res.enabledCount}/${res.totalCount} enabled${suffix}.`,
					},
				],
				structuredContent: res as unknown as Record<string, unknown>,
			};
		},
	);

	server.registerTool(
		"update",
		{
			title: "Check or Install Pi Partner Updates",
			description: "Check GitHub Releases for a newer Pi Partner version or download, verify, and install an upgrade.",
			inputSchema: {
				action: z.enum(["check", "install"]),
				force: z.boolean().optional().describe("Bypass cache on check or force reinstall of the latest release"),
			},
			_meta: {
				ui: { visibility: ["app"] },
			},
		},
		async ({ action, force }, extra) => {
			if (action === "check") {
				const res = await checkForUpdate({ force, signal: extra.signal });
				return {
					content: [{ type: "text", text: formatUpdateCheckText(res) }],
					structuredContent: res as unknown as Record<string, unknown>,
				};
			}
			const progressToken = extra._meta?.progressToken;
			const onProgress =
				progressToken !== undefined
					? ({ progress, total, message }: { progress: number; total: number; message: string }) => {
							void extra
								.sendNotification({
									method: "notifications/progress",
									params: {
										progressToken,
										progress,
										total,
										message,
									},
								})
								.catch(() => undefined);
						}
					: undefined;
			const res = await installUpdate({
				force,
				hasActiveRuns: () => hub.hasActiveRuns(),
				signal: extra.signal,
				onProgress,
			});
			return {
				content: [
					{
						type: "text",
						text: `Upgraded Pi Partner from v${res.previousVersion} to v${res.installedVersion} via ${res.method}. ${res.restartHint}`,
					},
				],
				structuredContent: res as unknown as Record<string, unknown>,
			};
		},
	);
}
