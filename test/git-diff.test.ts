import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { captureGitBaseline, computeNetDeltaDiff } from "../src/hub/git-diff.js";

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

describe("git-diff net-delta engine", () => {
	it("captures baseline non-destructively and isolates net-delta changes from pre-existing dirty files", () => {
		const repo = fs.mkdtempSync(path.join(os.tmpdir(), "pi-partner-diff-"));
		git(["init"], repo);
		fs.writeFileSync(path.join(repo, "base.txt"), "line 1\nline 2\n");
		fs.writeFileSync(path.join(repo, "clean.txt"), "alpha\nbeta\n");
		git(["add", "."], repo);
		git(["commit", "-m", "init"], repo);

		// Pre-existing dirty tracked change + pre-existing untracked file before Pi runs.
		fs.writeFileSync(path.join(repo, "base.txt"), "line 1\nline 2\npre-existing dirty line\n");
		fs.writeFileSync(path.join(repo, "pre-untracked.txt"), "user scratch\n");

		const headBefore = git(["rev-parse", "HEAD"], repo).trim();
		const baseline = captureGitBaseline(repo);
		expect(baseline.isGitRepo).toBe(true);
		expect(baseline.baselineSha).toBeTruthy();

		// Non-mutating guarantee: no stash entries created, HEAD untouched, index untouched.
		expect(git(["stash", "list"], repo).trim()).toBe("");
		expect(git(["rev-parse", "HEAD"], repo).trim()).toBe(headBefore);
		expect(git(["diff", "--cached"], repo).trim()).toBe("");

		// Simulate Pi editing tracked files and creating a new file.
		fs.writeFileSync(path.join(repo, "base.txt"), "line 1\nline 2\npre-existing dirty line\npi added line\n");
		fs.writeFileSync(path.join(repo, "clean.txt"), "alpha\ngamma\n");
		fs.writeFileSync(path.join(repo, "pi-new.txt"), "hello\nworld\n");

		const res = computeNetDeltaDiff(repo, baseline, new Set());
		expect(res.diffSummary.isGitRepo).toBe(true);

		const paths = res.diffSummary.files.map((f) => f.path).sort();
		expect(paths).toEqual(["base.txt", "clean.txt", "pi-new.txt"]);
		expect(paths).not.toContain("pre-untracked.txt");

		const baseFile = res.diffSummary.files.find((f) => f.path === "base.txt")!;
		expect(baseFile.additions).toBe(1);
		expect(baseFile.deletions).toBe(0);
		expect(baseFile.patch).toContain("+pi added line");
		expect(baseFile.patch).not.toContain("+pre-existing dirty line");

		const single = computeNetDeltaDiff(repo, baseline, new Set(), { targetFile: "pi-new.txt" });
		expect(single.diffSummary.files).toHaveLength(1);
		expect(single.diffSummary.files[0].status).toBe("A");
		expect(single.diffSummary.files[0].patch).toContain("+hello");
	});

	it("falls back to Pi touched files list in non-Git directories", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-partner-nongit-"));
		fs.writeFileSync(path.join(dir, "exists.txt"), "ok\n");
		const baseline = captureGitBaseline(dir);
		expect(baseline.isGitRepo).toBe(false);

		const res = computeNetDeltaDiff(dir, baseline, new Set(["exists.txt", "deleted.txt"]));
		expect(res.diffSummary.isGitRepo).toBe(false);
		expect(res.modifiedFiles).toContain("exists.txt");
		expect(res.modifiedFiles).toContain("deleted.txt");
	});
});
