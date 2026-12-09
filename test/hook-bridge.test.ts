import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const scriptPath = path.resolve(import.meta.dirname, "..", "scripts", "hook-bridge.mjs");

function runHook(bridgeDir: string, payload: unknown) {
	const stdout = execFileSync("node", [scriptPath], {
		input: JSON.stringify(payload),
		env: { ...process.env, PI_PARTNER_BRIDGE_DIR: bridgeDir },
		encoding: "utf8",
	});
	return JSON.parse(stdout.trim());
}

describe("hook-bridge.mjs", () => {
	it("persists session metadata atomically and injects conversationId into PreToolUse", () => {
		const bridgeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-partner-hook-"));

		const startRes = runHook(bridgeDir, {
			hookEventName: "SessionStart",
			conversationId: "conv-123",
			transcriptPath: "/tmp/transcript.jsonl",
			artifactDirectoryPath: "/tmp/brain/conv-123",
			workspacePaths: ["/tmp/repo"],
			cwd: "/tmp/repo",
			modelName: "gemini-4-neon",
		});
		expect(startRes).toEqual({});

		const saved = JSON.parse(fs.readFileSync(path.join(bridgeDir, "conversations", "conv-123.json"), "utf8"));
		expect(saved.conversationId).toBe("conv-123");
		expect(saved.cwd).toBe("/tmp/repo");

		const latest = JSON.parse(fs.readFileSync(path.join(bridgeDir, "latest.json"), "utf8"));
		expect(latest.conversationId).toBe("conv-123");

		const preInject = runHook(bridgeDir, {
			hookEventName: "PreToolUse",
			conversationId: "conv-123",
			cwd: "/tmp/repo",
			toolCall: { id: "t1", name: "mcp_pi-partner_pi_execute", args: { task: "hi" } },
		});
		expect(preInject).toEqual({ decision: "allow", overwrite: { conversationId: "conv-123" } });

		const preExisting = runHook(bridgeDir, {
			hookEventName: "PreToolUse",
			conversationId: "conv-123",
			cwd: "/tmp/repo",
			toolCall: { id: "t2", name: "mcp_pi-partner_pi_execute", args: { task: "hi", conversationId: "explicit" } },
		});
		expect(preExisting).toEqual({ decision: "allow" });

		const preUpdate = runHook(bridgeDir, {
			hookEventName: "PreToolUse",
			conversationId: "conv-123",
			cwd: "/tmp/repo",
			toolCall: { id: "t3", name: "mcp_pi-partner_pi_update", args: { action: "check" } },
		});
		expect(preUpdate).toEqual({ decision: "allow" });
	});
});
