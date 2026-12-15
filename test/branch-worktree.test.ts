import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import { BranchStore, MAIN_BRANCH_ID } from "../src/hub/branch-store.js";
import { WorktreeManager } from "../src/hub/worktree-manager.js";
import type { IsolatedPaths } from "../src/runtime.js";

function makePaths(root: string): IsolatedPaths {
	const sessionsDir = path.join(root, "sessions");
	const logsDir = path.join(root, "logs");
	fs.mkdirSync(sessionsDir, { recursive: true });
	fs.mkdirSync(logsDir, { recursive: true });
	return {
		hostPiDir: path.join(root, "host-pi"),
		dataDir: root,
		sessionsDir,
		logsDir,
		authOverlayPath: path.join(root, "auth-overlay.json"),
		runtimeConfigPath: path.join(root, "runtime-config.json"),
		modelConfigPath: path.join(root, "model-config.json"),
	} as unknown as IsolatedPaths;
}

function git(args: string[], cwd: string): string {
	return execFileSync("git", args, {
		cwd,
		encoding: "utf8",
		env: {
			...process.env,
			GIT_AUTHOR_NAME: "Test",
			GIT_AUTHOR_EMAIL: "test@local",
			GIT_COMMITTER_NAME: "Test",
			GIT_COMMITTER_EMAIL: "test@local",
		},
	});
}

describe("BranchStore warm session branching", () => {
	it("preserves main JSONL path, forks up to leaf, switches, and protects main/running branches", () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-partner-branch-"));
		const paths = makePaths(root);
		const store = new BranchStore(paths);
		const cid = "conv-branch-1";

		expect(store.getActiveBranchId(cid)).toBe(MAIN_BRANCH_ID);
		const mainMeta = store.getBranch(cid, MAIN_BRANCH_ID);
		expect(path.basename(mainMeta.sessionFile)).toBe("conv-branch-1.jsonl");

		// Seed a real Pi JSONL session on main.
		const sm = SessionManager.open(mainMeta.sessionFile, paths.sessionsDir, root);
		sm.appendMessage({ role: "user", content: [{ type: "text", text: "hello main" }], timestamp: Date.now() });
		sm.appendMessage({
			role: "assistant",
			content: [{ type: "text", text: "hi back" }],
			api: "openai-completions",
			provider: "mock",
			model: "mock",
			usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			stopReason: "stop",
			timestamp: Date.now(),
		});

		const forked = store.forkBranch(cid, { label: "Auth Experiment", cwd: root, setActive: true });
		expect(forked.branchId).toMatch(/^auth-experiment-/);
		expect(path.basename(forked.sessionFile)).toContain("conv-branch-1__fork_");
		expect(fs.existsSync(forked.sessionFile)).toBe(true);
		expect(forked.messageCount).toBe(2);
		expect(store.getActiveBranchId(cid)).toBe(forked.branchId);

		// Switching back to main works; deleting main or active running branch fails.
		store.switchBranch(cid, MAIN_BRANCH_ID);
		expect(store.getActiveBranchId(cid)).toBe(MAIN_BRANCH_ID);
		expect(() => store.deleteBranch(cid, MAIN_BRANCH_ID)).toThrow();
		expect(() => store.deleteBranch(cid, forked.branchId, new Set([forked.branchId]))).toThrow();

		const delRes = store.deleteBranch(cid, forked.branchId);
		expect(delRes.deleted).toBe(true);
		expect(fs.existsSync(forked.sessionFile)).toBe(false);
		expect(fs.existsSync(mainMeta.sessionFile)).toBe(true);
	});
});

describe("WorktreeManager isolation, conflict pre-check, apply & cleanup", () => {
	it("symlinks gitignored node_modules, applies cleanly without auto-commit, and blocks conflicts safely", () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-partner-wt-"));
		const dataRoot = path.join(root, "data");
		const repo = path.join(root, "repo");
		fs.mkdirSync(repo, { recursive: true });
		git(["init"], repo);
		fs.writeFileSync(path.join(repo, ".gitignore"), "node_modules/\n");
		fs.writeFileSync(path.join(repo, "tracked.txt"), "base-line\n");
		git(["add", "."], repo);
		git(["commit", "-m", "initial commit"], repo);

		fs.mkdirSync(path.join(repo, "node_modules", "demo"), { recursive: true });
		fs.writeFileSync(path.join(repo, "node_modules", "demo", "index.js"), "module.exports = 1;\n");

		const paths = makePaths(dataRoot);
		const mgr = new WorktreeManager(paths);

		const wt1 = mgr.createWorktree({
			primaryCwd: repo,
			runId: "wt1",
			conversationId: "conv-wt",
			branchId: "main",
			copyDirty: true,
		});
		expect(wt1.record.symlinkedDirs).toContain("node_modules");
		expect(fs.lstatSync(path.join(wt1.record.worktreeRoot, "node_modules")).isSymbolicLink()).toBe(true);

		fs.writeFileSync(path.join(wt1.record.worktreeCwd, "tracked.txt"), "base-line\nfrom-wt1\n");
		fs.writeFileSync(path.join(wt1.record.worktreeCwd, "added.txt"), "brand new file\n");
		mgr.markStatus("wt1", "ready");

		const commitCountBefore = git(["rev-list", "--count", "HEAD"], repo).trim();
		const applied = mgr.applyWorktreeToPrimary("wt1");
		expect(applied.applied).toBe(true);
		expect(applied.status).toBe("applied");
		expect(fs.readFileSync(path.join(repo, "tracked.txt"), "utf8")).toContain("from-wt1");
		expect(fs.readFileSync(path.join(repo, "added.txt"), "utf8")).toBe("brand new file\n");
		expect(git(["rev-list", "--count", "HEAD"], repo).trim()).toBe(commitCountBefore);

		// Create wt2 from HEAD, then create conflicting change on tracked.txt in both primary and wt2.
		const wt2 = mgr.createWorktree({
			primaryCwd: repo,
			runId: "wt2",
			conversationId: "conv-wt",
			branchId: "fork-1",
			copyDirty: false,
		});
		fs.writeFileSync(path.join(wt2.record.worktreeCwd, "tracked.txt"), "wt2-conflict-line\n");
		mgr.markStatus("wt2", "ready");

		const primaryBeforeConflict = fs.readFileSync(path.join(repo, "tracked.txt"), "utf8");
		const conflictRes = mgr.applyWorktreeToPrimary("wt2");
		expect(conflictRes.applied).toBe(false);
		expect(conflictRes.status).toBe("conflict");
		expect(conflictRes.conflictFiles).toContain("tracked.txt");
		expect(fs.readFileSync(path.join(repo, "tracked.txt"), "utf8")).toBe(primaryBeforeConflict);

		mgr.cleanupWorktree("wt1", { force: true });
		mgr.cleanupWorktree("wt2", { force: true });
		expect(fs.existsSync(wt1.record.worktreeRoot)).toBe(false);
		expect(fs.existsSync(wt2.record.worktreeRoot)).toBe(false);
	});
});
