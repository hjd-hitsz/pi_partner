import fs from "node:fs";
import path from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, JsonObject, ToolCall, ToolResultMessage, Usage, UserMessage } from "@earendil-works/pi-ai";

interface TranscriptToolCall {
	id?: string;
	name: string;
	args?: Record<string, unknown>;
	arguments?: Record<string, unknown>;
}

interface TranscriptStep {
	step_index: number;
	source?: string;
	type?: string;
	created_at?: string;
	content?: string;
	tool_calls?: TranscriptToolCall[];
	truncated_fields?: string[];
	error?: string;
}

export interface TranslateResult {
	messages: AgentMessage[];
	lastStepIndex: number;
	artifactHashes: Record<string, string>;
	stats: {
		syncedSteps: number;
		mappedToolCalls: number;
		skippedEchoCalls: number;
		externalNotes: number;
		syncedArtifacts: number;
	};
}

const BOOKKEEPING_TYPES = new Set(["CONVERSATION_HISTORY", "CHECKPOINT", "SYSTEM_MESSAGE", "GENERIC"]);
const ZERO_USAGE: Usage = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 0,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function clipOutput(text: string, maxChars = 12_000): string {
	if (text.length <= maxChars) return text;
	const half = Math.floor(maxChars / 2) - 40;
	return `${text.slice(0, half)}\n... [truncated ${text.length - half * 2} chars] ...\n${text.slice(-half)}`;
}

function parseJsonl(filePath: string): TranscriptStep[] {
	if (!fs.existsSync(filePath)) return [];
	const steps: TranscriptStep[] = [];
	const lines = fs.readFileSync(filePath, "utf8").split("\n");
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i].trim();
		if (!line) continue;
		if (i === lines.length - 1 && !line.endsWith("}")) continue;
		try {
			const obj = JSON.parse(line) as TranscriptStep;
			if (typeof obj.step_index === "number") steps.push(obj);
		} catch {
			if (i < lines.length - 1) throw new SyntaxError(`Invalid JSONL at line ${i + 1} in ${filePath}`);
		}
	}
	return steps;
}

export function stripUserEnvelope(raw: string): string {
	const match = raw.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/);
	if (match) return match[1].trim();
	return raw
		.replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/g, "")
		.replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/g, "")
		.trim();
}

function isEchoCall(name: string, args: Record<string, unknown>): boolean {
	if (name.startsWith("mcp_pi-partner_")) return true;
	return name === "call_mcp_tool" && String(args.ServerName ?? "").startsWith("pi-partner_");
}

function cleanObj(obj: Record<string, unknown>): JsonObject {
	const out: JsonObject = {};
	for (const [k, v] of Object.entries(obj)) {
		if (v !== undefined) out[k] = v as JsonObject[string];
	}
	return out;
}

function mapToolCall(name: string, args: Record<string, unknown>): { name: string; arguments: JsonObject } | undefined {
	const str = (v: unknown) => (typeof v === "string" ? v : "");
	const optStr = (v: unknown) => (typeof v === "string" && v ? v : undefined);
	const optNum = (v: unknown) => (typeof v === "number" ? v : undefined);

	switch (name) {
		case "read_file":
		case "view_file": {
			const start = optNum(args.StartLine);
			const end = optNum(args.EndLine);
			return {
				name: "read",
				arguments: cleanObj({
					path: str(args.Path ?? args.AbsolutePath),
					offset: start,
					limit: start !== undefined && end !== undefined ? Math.max(1, end - start + 1) : undefined,
				}),
			};
		}
		case "write_file":
		case "write_to_file":
			return {
				name: "write",
				arguments: {
					path: str(args.Path ?? args.TargetFile),
					content: str(args.Content ?? args.CodeContent),
				},
			};
		case "edit_file":
		case "replace_file_content":
			return {
				name: "edit",
				arguments: {
					path: str(args.Path ?? args.TargetFile),
					edits: [
						{
							oldText: str(args.Target ?? args.TargetContent),
							newText: str(args.Replacement ?? args.ReplacementContent),
						},
					],
				},
			};
		case "multi_replace_file_content": {
			const chunks = Array.isArray(args.ReplacementChunks) ? args.ReplacementChunks : [];
			return {
				name: "edit",
				arguments: {
					path: str(args.TargetFile),
					edits: chunks.map((c: Record<string, unknown>) => ({
						oldText: str(c.TargetContent),
						newText: str(c.ReplacementContent),
					})),
				},
			};
		}
		case "run_command":
			return { name: "bash", arguments: { command: str(args.CommandLine) } };
		case "grep_search":
		case "search_directory": {
			const inc = Array.isArray(args.Includes) ? optStr(args.Includes[0]) : optStr(args.Includes);
			return {
				name: "grep",
				arguments: cleanObj({
					pattern: str(args.Query),
					path: optStr(args.SearchPath),
					glob: inc,
					ignoreCase: typeof args.CaseInsensitive === "boolean" ? args.CaseInsensitive : undefined,
				}),
			};
		}
		case "find_by_name":
		case "find_file":
			return {
				name: "find",
				arguments: cleanObj({ pattern: str(args.Pattern), path: optStr(args.SearchDirectory) }),
			};
		case "list_dir":
		case "list_directory":
			return {
				name: "ls",
				arguments: cleanObj({ path: optStr(args.DirectoryPath) }),
			};
		default:
			return undefined;
	}
}

export interface SkillSyncContext {
	eligibleByName: ReadonlyMap<string, { name: string; filePath: string; dirPath: string }>;
	excludedNames: ReadonlySet<string>;
}

const SKILL_TOOL_NAMES = new Set(["list_skills", "lookup_skill", "lookup_skills", "get_skill_resources"]);

function formatSkillSyncNote(
	toolName: string,
	args: Record<string, unknown>,
	ctx: SkillSyncContext,
): string | undefined {
	if (toolName === "list_skills") {
		return undefined;
	}
	if (toolName === "lookup_skill") {
		const rawName = typeof args.skill_name === "string" ? args.skill_name : typeof args.name === "string" ? args.name : "";
		const info = ctx.eligibleByName.get(rawName.trim().toLowerCase());
		if (!info) return undefined;
		return `[Antigravity consulted skill "${info.name}" -> read ${info.filePath} for full instructions]`;
	}
	if (toolName === "lookup_skills") {
		const rawNames = Array.isArray(args.skill_names) ? args.skill_names : [];
		const lines: string[] = [];
		for (const item of rawNames) {
			if (typeof item !== "string") continue;
			const info = ctx.eligibleByName.get(item.trim().toLowerCase());
			if (info) {
				lines.push(`[Antigravity consulted skill "${info.name}" -> read ${info.filePath} for full instructions]`);
			}
		}
		return lines.length > 0 ? lines.join("\n") : undefined;
	}
	if (toolName === "get_skill_resources") {
		const rawName = typeof args.name === "string" ? args.name : typeof args.skill_name === "string" ? args.skill_name : "";
		const info = ctx.eligibleByName.get(rawName.trim().toLowerCase());
		if (!info) return undefined;
		const files = Array.isArray(args.filenames)
			? args.filenames.filter((f): f is string => typeof f === "string" && f.trim().length > 0)
			: [];
		const suffix = files.length > 0 ? `: ${files.join(", ")}` : "";
		return `[Antigravity consulted skill resources for "${info.name}" in ${info.dirPath}${suffix}]`;
	}
	return undefined;
}

export function translateTranscriptDelta(options: {
	transcriptPath?: string;
	artifactDirectoryPath?: string;
	afterStepIndex: number;
	prevArtifactHashes?: Record<string, string>;
	fallbackModel?: string;
	skillSyncContext?: SkillSyncContext;
}): TranslateResult {
	const { transcriptPath, artifactDirectoryPath, afterStepIndex, fallbackModel, skillSyncContext } = options;
	const artifactHashes: Record<string, string> = { ...(options.prevArtifactHashes ?? {}) };
	const messages: AgentMessage[] = [];
	const stats = { syncedSteps: 0, mappedToolCalls: 0, skippedEchoCalls: 0, externalNotes: 0, syncedArtifacts: 0 };
	let lastStepIndex = afterStepIndex;

	if (transcriptPath && fs.existsSync(transcriptPath)) {
		const steps = parseJsonl(transcriptPath)
			.filter((s) => s.step_index > afterStepIndex)
			.sort((a, b) => a.step_index - b.step_index);

		const needFull = steps.some((s) => s.truncated_fields?.includes("content"));
		const fullPath = path.join(path.dirname(transcriptPath), "transcript_full.jsonl");
		const fullByIdx = new Map<number, string>();
		if (needFull && fs.existsSync(fullPath)) {
			for (const s of parseJsonl(fullPath)) {
				if (typeof s.content === "string") fullByIdx.set(s.step_index, s.content);
			}
		}

		const contentOf = (s: TranscriptStep) => fullByIdx.get(s.step_index) ?? s.content ?? "";

		for (let i = 0; i < steps.length; i++) {
			const step = steps[i];
			lastStepIndex = Math.max(lastStepIndex, step.step_index);
			stats.syncedSteps++;

			if (step.type === "USER_INPUT") {
				const text = stripUserEnvelope(contentOf(step));
				if (text) {
					const userMsg: UserMessage = {
						role: "user",
						content: text,
						timestamp: step.created_at ? Date.parse(step.created_at) : Date.now(),
					};
					messages.push(userMsg);
				}
				continue;
			}

			if (step.type !== "PLANNER_RESPONSE") continue;

			const toolSteps: TranscriptStep[] = [];
			while (i + 1 < steps.length && steps[i + 1].type !== "USER_INPUT" && steps[i + 1].type !== "PLANNER_RESPONSE") {
				i++;
				const next = steps[i];
				lastStepIndex = Math.max(lastStepIndex, next.step_index);
				stats.syncedSteps++;
				if (!BOOKKEEPING_TYPES.has(next.type ?? "")) toolSteps.push(next);
			}

			const ts = step.created_at ? Date.parse(step.created_at) : Date.now();
			const assistantTextParts: string[] = [];
			const mainText = contentOf(step).trim();
			if (mainText) assistantTextParts.push(mainText);

			const toolCalls: ToolCall[] = [];
			const toolResults: ToolResultMessage[] = [];

			const calls = step.tool_calls ?? [];
			for (let j = 0; j < calls.length; j++) {
				const tc = calls[j];
				const args = tc.args ?? tc.arguments ?? {};
				const resStep = toolSteps[j];
				const resText = resStep ? contentOf(resStep) : "";

				if (isEchoCall(tc.name, args)) {
					stats.skippedEchoCalls++;
					continue;
				}

				if (skillSyncContext && SKILL_TOOL_NAMES.has(tc.name)) {
					const skillNote = formatSkillSyncNote(tc.name, args, skillSyncContext);
					if (skillNote) {
						assistantTextParts.push(skillNote);
						stats.externalNotes++;
					} else {
						stats.skippedEchoCalls++;
					}
					continue;
				}

				const mapped = mapToolCall(tc.name, args);
				if (mapped) {
					const id = `ag_${step.step_index}_${j}`;
					toolCalls.push({ type: "toolCall", id, name: mapped.name, arguments: mapped.arguments });
					toolResults.push({
						role: "toolResult",
						toolCallId: id,
						toolName: mapped.name,
						content: [{ type: "text", text: clipOutput(resText || "(no output)") }],
						isError: Boolean(resStep?.error),
						timestamp: resStep?.created_at ? Date.parse(resStep.created_at) : ts + 1,
					});
					stats.mappedToolCalls++;
				} else {
					const brief = Object.entries(args)
						.slice(0, 3)
						.map(([k, v]) => `${k}=${JSON.stringify(v).slice(0, 80)}`)
						.join(", ");
					assistantTextParts.push(`[External tool ${tc.name}(${brief}) => ${clipOutput(resText, 1200)}]`);
					stats.externalNotes++;
				}
			}

			if (assistantTextParts.length === 0 && toolCalls.length === 0) continue;

			const assistantContent: AssistantMessage["content"] = [];
			if (assistantTextParts.length > 0) {
				assistantContent.push({ type: "text", text: assistantTextParts.join("\n\n") });
			}
			assistantContent.push(...toolCalls);

			const assistantMsg: AssistantMessage = {
				role: "assistant",
				content: assistantContent,
				api: "google-generative-ai",
				provider: "antigravity",
				model: fallbackModel || "gemini",
				usage: ZERO_USAGE,
				stopReason: toolCalls.length > 0 ? "toolUse" : "stop",
				timestamp: ts,
			};
			messages.push(assistantMsg, ...toolResults);
		}
	}

	if (artifactDirectoryPath && fs.existsSync(artifactDirectoryPath)) {
		const artifactUpdates: string[] = [];
		for (const file of fs.readdirSync(artifactDirectoryPath)) {
			if (!file.endsWith(".md")) continue;
			const full = path.join(artifactDirectoryPath, file);
			const stat = fs.statSync(full);
			if (!stat.isFile()) continue;
			const sig = `${stat.size}:${Math.trunc(stat.mtimeMs)}`;
			if (artifactHashes[file] === sig) continue;
			artifactHashes[file] = sig;
			artifactUpdates.push(`### ${file}\n${clipOutput(fs.readFileSync(full, "utf8"), 6000)}`);
			stats.syncedArtifacts++;
		}
		if (artifactUpdates.length > 0) {
			messages.push({
				role: "user",
				content: `[Synced Antigravity plan/artifacts]\n\n${artifactUpdates.join("\n\n")}`,
				timestamp: Date.now(),
			});
		}
	}

	return { messages, lastStepIndex, artifactHashes, stats };
}
