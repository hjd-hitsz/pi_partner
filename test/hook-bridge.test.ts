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

	it("preserves firstUserInput, transcriptPath, and title across hook events while updating lastUserInput", () => {
		const bridgeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-partner-hook-meta-"));
		const cid = "conv-meta";

		runHook(bridgeDir, {
			hookEventName: "SessionStart",
			conversationId: cid,
			transcriptPath: "/tmp/conv-meta/transcript.jsonl",
			artifactDirectoryPath: "/tmp/brain/conv-meta",
			workspacePaths: ["/tmp/repo"],
			cwd: "/tmp/repo",
			modelName: "gemini-4-neon",
			lastUserInput: "Fix sidebar session titles",
			conversationTitle: "Sidebar session titles",
		});

		// Subsequent PreToolUse omits transcriptPath, lastUserInput, and title -> preserved cleanly
		runHook(bridgeDir, {
			hookEventName: "PreToolUse",
			conversationId: cid,
			cwd: "/tmp/repo",
			toolCall: { id: "t1", name: "read_file", args: { Path: "ui/topbar.ts" } },
		});

		const afterPreTool = JSON.parse(fs.readFileSync(path.join(bridgeDir, "conversations", `${cid}.json`), "utf8"));
		expect(afterPreTool.transcriptPath).toBe("/tmp/conv-meta/transcript.jsonl");
		expect(afterPreTool.firstUserInput).toBe("Fix sidebar session titles");
		expect(afterPreTool.lastUserInput).toBe("Fix sidebar session titles");
		expect(afterPreTool.title).toBe("Sidebar session titles");

		// Later turn updates lastUserInput without overwriting firstUserInput
		runHook(bridgeDir, {
			hookEventName: "PreInvocation",
			conversationId: cid,
			invocationNum: 0,
			cwd: "/tmp/repo",
			lastUserInput: "Also update tests",
		});

		const afterSecondTurn = JSON.parse(fs.readFileSync(path.join(bridgeDir, "conversations", `${cid}.json`), "utf8"));
		expect(afterSecondTurn.firstUserInput).toBe("Fix sidebar session titles");
		expect(afterSecondTurn.lastUserInput).toBe("Also update tests");
		expect(afterSecondTurn.transcriptPath).toBe("/tmp/conv-meta/transcript.jsonl");
		expect(afterSecondTurn.title).toBe("Sidebar session titles");

		// Legacy record without firstUserInput migrates existing lastUserInput before overwriting it
		const legacyCid = "conv-legacy";
		fs.writeFileSync(
			path.join(bridgeDir, "conversations", `${legacyCid}.json`),
			JSON.stringify({
				conversationId: legacyCid,
				cwd: "/tmp/repo",
				lastUserInput: "Original legacy prompt",
				updatedAt: "2026-12-01T00:00:00.000Z",
			}),
		);
		runHook(bridgeDir, {
			hookEventName: "PreInvocation",
			conversationId: legacyCid,
			invocationNum: 0,
			cwd: "/tmp/repo",
			lastUserInput: "Later prompt",
		});
		const migrated = JSON.parse(fs.readFileSync(path.join(bridgeDir, "conversations", `${legacyCid}.json`), "utf8"));
		expect(migrated.firstUserInput).toBe("Original legacy prompt");
		expect(migrated.lastUserInput).toBe("Later prompt");
	});

	it("nudges once via PreInvocation after 4+ workspace edits while ignoring artifacts and never altering PostToolUse", () => {
		const bridgeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-partner-nudge-edits-"));
		const artifactDir = "/tmp/brain/conv-edits";
		const cid = "conv-edits";

		expect(
			runHook(bridgeDir, {
				hookEventName: "PreInvocation",
				conversationId: cid,
				invocationNum: 0,
				cwd: "/tmp/repo",
				artifactDirectoryPath: artifactDir,
			}),
		).toEqual({});

		// Artifact writes (4+) should not count toward workspace edit threshold
		for (let i = 1; i <= 4; i++) {
			const postArtifact = runHook(bridgeDir, {
				hookEventName: "PostToolUse",
				conversationId: cid,
				cwd: "/tmp/repo",
				artifactDirectoryPath: artifactDir,
				toolCall: {
					id: `a${i}`,
					name: "write_to_file",
					args: { TargetFile: `${artifactDir}/note-${i}.md` },
				},
			});
			expect(postArtifact).toEqual({});
		}
		expect(
			runHook(bridgeDir, {
				hookEventName: "PreInvocation",
				conversationId: cid,
				invocationNum: 1,
				cwd: "/tmp/repo",
				artifactDirectoryPath: artifactDir,
			}),
		).toEqual({});

		// 1..3 direct workspace edits must not trigger nudge
		for (let i = 1; i <= 3; i++) {
			const postEdit = runHook(bridgeDir, {
				hookEventName: "PostToolUse",
				conversationId: cid,
				cwd: "/tmp/repo",
				artifactDirectoryPath: artifactDir,
				toolCall: {
					id: `e${i}`,
					name: "replace_file_content",
					args: { TargetFile: `/tmp/repo/src/file-${i}.ts` },
				},
			});
			expect(postEdit).toEqual({});
			expect(postEdit).not.toHaveProperty("overwriteResult");

			expect(
				runHook(bridgeDir, {
					hookEventName: "PreInvocation",
					conversationId: cid,
					invocationNum: i + 1,
					cwd: "/tmp/repo",
					artifactDirectoryPath: artifactDir,
				}),
			).toEqual({});
		}

		// 4th direct edit crosses threshold -> triggers one PreInvocation nudge
		expect(
			runHook(bridgeDir, {
				hookEventName: "PostToolUse",
				conversationId: cid,
				cwd: "/tmp/repo",
				artifactDirectoryPath: artifactDir,
				toolCall: {
					id: "e4",
					name: "write_to_file",
					args: { TargetFile: "src/file-4.ts" },
				},
			}),
		).toEqual({});

		const nudgeRes = runHook(bridgeDir, {
			hookEventName: "PreInvocation",
			conversationId: cid,
			invocationNum: 5,
			cwd: "/tmp/repo",
			artifactDirectoryPath: artifactDir,
		}) as { injectSteps?: Array<{ systemMessage?: { systemMessage?: string } }> };
		expect(nudgeRes.injectSteps).toHaveLength(1);
		const msg = nudgeRes.injectSteps?.[0]?.systemMessage?.systemMessage ?? "";
		expect(msg).toContain("4 direct edits across 4 file(s)");
		expect(msg).toContain("mcp_pi-partner_pi_execute");

		// Idempotent within the same turn
		expect(
			runHook(bridgeDir, {
				hookEventName: "PreInvocation",
				conversationId: cid,
				invocationNum: 6,
				cwd: "/tmp/repo",
				artifactDirectoryPath: artifactDir,
			}),
		).toEqual({});

		// New turn (invocationNum: 0) resets state
		expect(
			runHook(bridgeDir, {
				hookEventName: "PreInvocation",
				conversationId: cid,
				invocationNum: 0,
				cwd: "/tmp/repo",
				artifactDirectoryPath: artifactDir,
			}),
		).toEqual({});
		expect(
			runHook(bridgeDir, {
				hookEventName: "PreInvocation",
				conversationId: cid,
				invocationNum: 1,
				cwd: "/tmp/repo",
				artifactDirectoryPath: artifactDir,
			}),
		).toEqual({});
	});

	it("tracks edit-verify-fail loops accurately and suppresses nudges after calling pi_execute", () => {
		const bridgeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-partner-nudge-loops-"));
		const cid = "conv-loops";

		runHook(bridgeDir, { hookEventName: "PreInvocation", conversationId: cid, invocationNum: 0, cwd: "/tmp/repo" });

		// Edit -> failed command (loop 1) -> second consecutive failed command without edit (still loop 1)
		runHook(bridgeDir, {
			hookEventName: "PostToolUse",
			conversationId: cid,
			cwd: "/tmp/repo",
			toolCall: { id: "e1", name: "edit_file", args: { Path: "/tmp/repo/a.ts" } },
		});
		runHook(bridgeDir, {
			hookEventName: "PostToolUse",
			conversationId: cid,
			cwd: "/tmp/repo",
			error: "exit status 1",
			toolCall: { id: "c1", name: "run_command", args: { CommandLine: "npm test" } },
		});
		runHook(bridgeDir, {
			hookEventName: "PostToolUse",
			conversationId: cid,
			cwd: "/tmp/repo",
			error: "exit status 1",
			toolCall: { id: "c2", name: "run_command", args: { CommandLine: "npm test" } },
		});
		expect(
			runHook(bridgeDir, { hookEventName: "PreInvocation", conversationId: cid, invocationNum: 1, cwd: "/tmp/repo" }),
		).toEqual({});

		// Edit -> successful command clears hadEditSinceLastCmd (no new fix loop)
		runHook(bridgeDir, {
			hookEventName: "PostToolUse",
			conversationId: cid,
			cwd: "/tmp/repo",
			toolCall: { id: "e2", name: "edit_file", args: { Path: "/tmp/repo/a.ts" } },
		});
		runHook(bridgeDir, {
			hookEventName: "PostToolUse",
			conversationId: cid,
			cwd: "/tmp/repo",
			toolCall: { id: "c3", name: "run_command", args: { CommandLine: "npm test" } },
		});
		runHook(bridgeDir, {
			hookEventName: "PostToolUse",
			conversationId: cid,
			cwd: "/tmp/repo",
			error: "exit status 1",
			toolCall: { id: "c4", name: "run_command", args: { CommandLine: "npm test" } },
		});
		expect(
			runHook(bridgeDir, { hookEventName: "PreInvocation", conversationId: cid, invocationNum: 2, cwd: "/tmp/repo" }),
		).toEqual({});

		// Edit -> failed command (loop 2) triggers nudge even with only 3 edits
		runHook(bridgeDir, {
			hookEventName: "PostToolUse",
			conversationId: cid,
			cwd: "/tmp/repo",
			toolCall: { id: "e3", name: "edit_file", args: { Path: "/tmp/repo/a.ts" } },
		});
		runHook(bridgeDir, {
			hookEventName: "PostToolUse",
			conversationId: cid,
			cwd: "/tmp/repo",
			error: "exit status 1",
			toolCall: { id: "c5", name: "run_command", args: { CommandLine: "npm test" } },
		});

		const loopNudge = runHook(bridgeDir, {
			hookEventName: "PreInvocation",
			conversationId: cid,
			invocationNum: 3,
			cwd: "/tmp/repo",
		}) as { injectSteps?: Array<{ systemMessage?: { systemMessage?: string } }> };
		expect(loopNudge.injectSteps).toHaveLength(1);
		expect(loopNudge.injectSteps?.[0]?.systemMessage?.systemMessage).toContain("2 edit-verify-fail loop(s)");

		// New turn: calling pi_execute early suppresses nudges even if 4+ direct edits happen afterwards
		runHook(bridgeDir, { hookEventName: "PreInvocation", conversationId: cid, invocationNum: 0, cwd: "/tmp/repo" });
		runHook(bridgeDir, {
			hookEventName: "PreToolUse",
			conversationId: cid,
			cwd: "/tmp/repo",
			toolCall: { id: "x1", name: "mcp_pi-partner_pi_execute", args: { task: "Implement feature" } },
		});
		for (let i = 1; i <= 5; i++) {
			runHook(bridgeDir, {
				hookEventName: "PostToolUse",
				conversationId: cid,
				cwd: "/tmp/repo",
				toolCall: { id: `se${i}`, name: "write_file", args: { Path: `/tmp/repo/f${i}.ts` } },
			});
		}
		expect(
			runHook(bridgeDir, { hookEventName: "PreInvocation", conversationId: cid, invocationNum: 1, cwd: "/tmp/repo" }),
		).toEqual({});
	});
});
