import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AssistantMessage, ToolCall, ToolResultMessage, UserMessage } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import { translateTranscriptDelta } from "../src/translator.js";

function tmpDir() {
	return fs.mkdtempSync(path.join(os.tmpdir(), "pi-partner-tr-"));
}

describe("translateTranscriptDelta", () => {
	it("maps equivalent Antigravity tools to Pi tools, hydrates truncated_fields, skips echoes, and notes external tools", () => {
		const dir = tmpDir();
		const logsDir = path.join(dir, "logs");
		const artDir = path.join(dir, "artifacts");
		fs.mkdirSync(logsDir, { recursive: true });
		fs.mkdirSync(artDir, { recursive: true });

		const transcriptPath = path.join(logsDir, "transcript.jsonl");
		const fullPath = path.join(logsDir, "transcript_full.jsonl");

		const steps = [
			{
				step_index: 0,
				type: "USER_INPUT",
				created_at: "2026-12-09T00:00:00Z",
				content: "<USER_REQUEST>\nFix bug in src/a.ts\n</USER_REQUEST>\n<ADDITIONAL_METADATA>ignored</ADDITIONAL_METADATA>",
			},
			{
				step_index: 1,
				type: "PLANNER_RESPONSE",
				created_at: "2026-12-09T00:00:01Z",
				content: "Inspecting code first.",
				tool_calls: [
					{ name: "read_file", args: { Path: "src/a.ts", StartLine: 10, EndLine: 20 } },
					{ name: "write_file", args: { Path: "src/b.ts", Content: "export const b = 1;" } },
					{ name: "edit_file", args: { Path: "src/a.ts", Target: "old()", Replacement: "new()" } },
					{
						name: "multi_replace_file_content",
						args: { TargetFile: "src/c.ts", ReplacementChunks: [{ TargetContent: "x", ReplacementContent: "y" }] },
					},
					{ name: "run_command", args: { CommandLine: "npm test" } },
					{ name: "grep_search", args: { Query: "TODO", SearchPath: "src", CaseInsensitive: true } },
					{ name: "find_by_name", args: { Pattern: "*.ts", SearchDirectory: "src" } },
					{ name: "list_dir", args: { DirectoryPath: "src" } },
					{ name: "search_web", args: { query: "pi coding agent" } },
					{ name: "mcp_pi-partner_pi_execute", args: { task: "skip me" } },
					{ name: "call_mcp_tool", args: { ServerName: "pi-partner_pi", ToolName: "status" } },
				],
			},
			{ step_index: 2, type: "VIEW_FILE", content: "clipped...", truncated_fields: ["content"] },
			{ step_index: 3, type: "WRITE_TO_FILE", content: "wrote b.ts" },
			{ step_index: 4, type: "CODE_ACTION", content: "edited a.ts" },
			{ step_index: 5, type: "CODE_ACTION", content: "edited c.ts" },
			{ step_index: 6, type: "RUN_COMMAND", content: "all tests passed" },
			{ step_index: 7, type: "GREP_SEARCH", content: "src/a.ts:1" },
			{ step_index: 8, type: "FIND_BY_NAME", content: "src/a.ts" },
			{ step_index: 9, type: "LIST_DIRECTORY", content: "a.ts\nb.ts" },
			{ step_index: 10, type: "SEARCH_WEB", content: "search summary" },
			{ step_index: 11, type: "MCP_TOOL", content: "echo result 1" },
			{ step_index: 12, type: "MCP_TOOL", content: "echo result 2" },
		];

		fs.writeFileSync(
			transcriptPath,
			`${steps.map((s) => JSON.stringify(s)).join("\n")}\n{"step_index":999,"broken":`,
		);
		fs.writeFileSync(fullPath, `${JSON.stringify({ step_index: 2, content: "FULL FILE CONTENT FROM TRANSCRIPT_FULL" })}\n`);
		fs.writeFileSync(path.join(artDir, "implementation_plan.md"), "# Plan\nDo step 1");

		const res = translateTranscriptDelta({
			transcriptPath,
			artifactDirectoryPath: artDir,
			afterStepIndex: -1,
			fallbackModel: "gemini-4-neon",
		});

		expect(res.lastStepIndex).toBe(12);
		expect(res.stats).toEqual({
			syncedSteps: 13,
			mappedToolCalls: 8,
			skippedEchoCalls: 2,
			externalNotes: 1,
			syncedArtifacts: 1,
		});

		const userMsg = res.messages[0] as UserMessage;
		expect(userMsg.role).toBe("user");
		expect(userMsg.content).toBe("Fix bug in src/a.ts");

		const assistantMsg = res.messages[1] as AssistantMessage;
		expect(assistantMsg.role).toBe("assistant");
		expect(assistantMsg.provider).toBe("antigravity");
		expect(assistantMsg.model).toBe("gemini-4-neon");

		const textBlock = assistantMsg.content.find((b) => b.type === "text");
		expect(textBlock && "text" in textBlock ? textBlock.text : "").toContain("Inspecting code first.");
		expect(textBlock && "text" in textBlock ? textBlock.text : "").toContain("[External tool search_web");

		const calls = assistantMsg.content.filter((b): b is ToolCall => b.type === "toolCall");
		expect(calls.map((c) => c.name)).toEqual(["read", "write", "edit", "edit", "bash", "grep", "find", "ls"]);
		expect(calls[0].arguments).toEqual({ path: "src/a.ts", offset: 10, limit: 11 });
		expect(calls[4].arguments).toEqual({ command: "npm test" });

		const firstResult = res.messages[2] as ToolResultMessage;
		expect(firstResult.role).toBe("toolResult");
		expect(firstResult.toolCallId).toBe(calls[0].id);
		expect(firstResult.content[0]).toEqual({ type: "text", text: "FULL FILE CONTENT FROM TRANSCRIPT_FULL" });

		const artifactMsg = res.messages.at(-1) as UserMessage;
		expect(artifactMsg.role).toBe("user");
		expect(artifactMsg.content).toContain("implementation_plan.md");

		const second = translateTranscriptDelta({
			transcriptPath,
			artifactDirectoryPath: artDir,
			afterStepIndex: res.lastStepIndex,
			prevArtifactHashes: res.artifactHashes,
		});
		expect(second.messages).toHaveLength(0);
		expect(second.stats.syncedSteps).toBe(0);
	});

	it("translates lookup_skill/lookup_skills/get_skill_resources into path pointers for eligible skills and skips excluded/list_skills", () => {
		const dir = tmpDir();
		const transcriptPath = path.join(dir, "transcript.jsonl");
		const longSkillText = "x".repeat(3000);

		const steps = [
			{ step_index: 0, type: "USER_INPUT", content: "<USER_REQUEST>Use team-tdd</USER_REQUEST>" },
			{
				step_index: 1,
				type: "PLANNER_RESPONSE",
				content: "Checking skills.",
				tool_calls: [
					{ name: "list_skills", args: {} },
					{ name: "lookup_skill", args: { skill_name: "team-tdd" } },
					{ name: "lookup_skill", args: { skill_name: "pi-delegate" } },
					{ name: "lookup_skills", args: { skill_names: ["team-tdd", "generative_ui"] } },
					{ name: "get_skill_resources", args: { name: "team-tdd", filenames: ["scripts/verify.sh"] } },
					{ name: "get_skill_resources", args: { name: "generative_ui", filenames: ["docs/ui.md"] } },
				],
			},
			{ step_index: 2, type: "GENERIC", content: "list output" },
			{ step_index: 3, type: "GENERIC", content: longSkillText },
			{ step_index: 4, type: "GENERIC", content: "delegate instructions" },
			{ step_index: 5, type: "GENERIC", content: "multi lookup" },
			{ step_index: 6, type: "GENERIC", content: "resource content" },
			{ step_index: 7, type: "GENERIC", content: "ignored resource" },
		];
		fs.writeFileSync(transcriptPath, `${steps.map((s) => JSON.stringify(s)).join("\n")}\n`);

		const res = translateTranscriptDelta({
			transcriptPath,
			afterStepIndex: -1,
			skillSyncContext: {
				eligibleByName: new Map([
					["team-tdd", { name: "team-tdd", filePath: "/repo/.agents/skills/team-tdd/SKILL.md", dirPath: "/repo/.agents/skills/team-tdd" }],
				]),
				excludedNames: new Set(["pi-delegate", "generative_ui"]),
			},
		});

		expect(res.stats.skippedEchoCalls).toBe(3);
		expect(res.stats.externalNotes).toBe(3);
		const assistant = res.messages[1] as AssistantMessage;
		const textBlock = assistant.content.find((c) => c.type === "text");
		const text = textBlock && "text" in textBlock ? textBlock.text : "";
		expect(text).toContain('Antigravity consulted skill "team-tdd" -> read /repo/.agents/skills/team-tdd/SKILL.md');
		expect(text).toContain('Antigravity consulted skill resources for "team-tdd" in /repo/.agents/skills/team-tdd: scripts/verify.sh');
		expect(text).not.toContain("pi-delegate");
		expect(text).not.toContain("generative_ui");
		expect(text).not.toContain(longSkillText.slice(0, 100));
	});
});

