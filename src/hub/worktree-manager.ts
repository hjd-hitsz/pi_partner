import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { IsolatedPaths } from "../runtime.js";
import type { WorktreeRecord, WorktreeStatus } from "../types.js";
import { captureGitBaseline, extractNetDeltaArtifacts, type GitBaseline } from "./git-diff.js";

const MAX_UNTRACKED_CARRYOVER_BYTES = 10 * 1024 * 1024;

interface StoredWorktreeEntry {
	record: WorktreeRecord;
	baseline: GitBaseline;
}

interface WorktreeRegistryFile {
	version: 1;
	entries: Record<string, StoredWorktreeEntry>;
}

function writeJsonAtomic(filePath: string, data: unknown): void {
	fs.mkdirSync(path.dirname(filePath), { recursive: true });
	const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
	try {
		fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf8");
		fs.renameSync(tmp, filePath);
	} catch (err) {
		try {
			if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
		} catch {
			// Best-effort cleanup.
		}
		throw err;
	}
}

function gitText(args: string[], cwd: string, input?: string | Buffer): string {
	return execFileSync("git", args, {
		cwd,
		encoding: "utf8",
		input,
		stdio: [input !== undefined ? "pipe" : "ignore", "pipe", "pipe"],
		maxBuffer: 20 * 1024 * 1024,
	});
}

function gitBuffer(args: string[], cwd: string): Buffer {
	return execFileSync("git", args, {
		cwd,
		stdio: ["ignore", "pipe", "pipe"],
		maxBuffer: 20 * 1024 * 1024,
	});
}

function parseConflictFilesFromStderr(stderrText: string): string[] {
	const files = new Set<string>();
	for (const line of stderrText.split(/\r?\n/)) {
		const m1 = line.match(/error:\s+patch failed:\s+(.+?):\d+/);
		if (m1?.[1]) files.add(m1[1].trim());
		const m2 = line.match(/error:\s+(.+?):\s+(?:already exists in working directory|does not match index|patch does not apply)/);
		if (m2?.[1]) files.add(m2[1].trim());
	}
	return [...files];
}

export class WorktreeManager {
	private readonly worktreesDir: string;
	private readonly registryPath: string;

	constructor(paths: IsolatedPaths) {
		this.worktreesDir = path.join(paths.dataDir, "worktrees");
		this.registryPath = path.join(this.worktreesDir, "registry.json");
	}

	private readRegistry(): WorktreeRegistryFile {
		if (!fs.existsSync(this.registryPath)) {
			return { version: 1, entries: {} };
		}
		try {
			const parsed = JSON.parse(fs.readFileSync(this.registryPath, "utf8")) as Partial<WorktreeRegistryFile>;
			if (parsed && parsed.entries && typeof parsed.entries === "object") {
				return { version: 1, entries: parsed.entries };
			}
		} catch {
			// Ignore corrupted registry and start empty.
		}
		return { version: 1, entries: {} };
	}

	private writeRegistry(registry: WorktreeRegistryFile): void {
		writeJsonAtomic(this.registryPath, registry);
	}

	createWorktree(opts: {
		primaryCwd: string;
		runId: string;
		conversationId: string;
		branchId: string;
		copyDirty: boolean;
	}): { record: WorktreeRecord; baseline: GitBaseline } {
		let repoRoot: string;
		try {
			repoRoot = gitText(["rev-parse", "--show-toplevel"], opts.primaryCwd).trim();
		} catch {
			throw new Error("Git worktree isolation requires a Git repository.");
		}

		let headSha: string;
		try {
			headSha = gitText(["rev-parse", "--verify", "HEAD"], repoRoot).trim();
		} catch {
			throw new Error("Git worktree isolation requires at least one commit (HEAD) in the repository.");
		}

		const relSubdir = path.relative(repoRoot, path.resolve(opts.primaryCwd));
		const repoHash = crypto.createHash("sha256").update(repoRoot).digest("hex").slice(0, 12);
		const worktreeRoot = path.join(this.worktreesDir, repoHash, opts.runId);
		fs.mkdirSync(path.dirname(worktreeRoot), { recursive: true });
		if (fs.existsSync(worktreeRoot)) {
			fs.rmSync(worktreeRoot, { recursive: true, force: true });
		}

		gitText(["worktree", "add", "--detach", worktreeRoot, headSha], repoRoot);

		if (opts.copyDirty) {
			try {
				const dirtyPatch = gitBuffer(["diff", "--binary", "--no-color", "HEAD"], repoRoot);
				if (dirtyPatch.length > 0) {
					gitText(["apply", "--whitespace=nowarn"], worktreeRoot, dirtyPatch);
				}
			} catch {
				// Proceed with clean HEAD if dirty patch cannot apply cleanly.
			}

			try {
				const rawUntracked = gitText(["ls-files", "--others", "--exclude-standard", "-z"], repoRoot);
				for (const rel of rawUntracked.split("\0")) {
					if (!rel || rel === "node_modules" || rel.startsWith("node_modules/")) continue;
					const src = path.join(repoRoot, rel);
					const dst = path.join(worktreeRoot, rel);
					try {
						const st = fs.lstatSync(src);
						if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_UNTRACKED_CARRYOVER_BYTES) continue;
						fs.mkdirSync(path.dirname(dst), { recursive: true });
						fs.copyFileSync(src, dst);
					} catch {
						// Ignore unreadable transient files.
					}
				}
			} catch {
				// Ignore untracked scan errors.
			}
		}

		const symlinkedDirs: string[] = [];
		const rootNm = path.join(repoRoot, "node_modules");
		const wtNm = path.join(worktreeRoot, "node_modules");
		if (fs.existsSync(rootNm) && !fs.existsSync(wtNm)) {
			try {
				execFileSync("git", ["check-ignore", "-q", "node_modules"], {
					cwd: repoRoot,
					stdio: ["ignore", "ignore", "ignore"],
				});
				fs.symlinkSync(rootNm, wtNm, process.platform === "win32" ? "junction" : "dir");
				symlinkedDirs.push("node_modules");
			} catch {
				// Only symlink node_modules when gitignored.
			}
		}

		const worktreeCwd = relSubdir && relSubdir !== "." ? path.join(worktreeRoot, relSubdir) : worktreeRoot;
		const baseline = captureGitBaseline(worktreeCwd, new Set(symlinkedDirs));
		const now = new Date().toISOString();
		const record: WorktreeRecord = {
			runId: opts.runId,
			conversationId: opts.conversationId,
			branchId: opts.branchId,
			repoRoot,
			primaryCwd: opts.primaryCwd,
			worktreeRoot,
			worktreeCwd,
			baselineSha: baseline.baselineSha ?? headSha,
			symlinkedDirs,
			status: "active",
			createdAt: now,
			updatedAt: now,
		};

		const registry = this.readRegistry();
		registry.entries[opts.runId] = { record, baseline };
		this.writeRegistry(registry);

		return { record, baseline };
	}

	markStatus(runId: string, status: WorktreeStatus): WorktreeRecord | undefined {
		const registry = this.readRegistry();
		const entry = registry.entries[runId];
		if (!entry) return undefined;
		entry.record.status = status;
		entry.record.updatedAt = new Date().toISOString();
		this.writeRegistry(registry);
		return structuredClone(entry.record);
	}

	getRecord(runId: string): WorktreeRecord | undefined {
		const entry = this.readRegistry().entries[runId];
		return entry ? structuredClone(entry.record) : undefined;
	}

	listWorktrees(conversationId?: string): WorktreeRecord[] {
		const entries = Object.values(this.readRegistry().entries);
		return entries
			.map((e) => e.record)
			.filter((r) => !conversationId || r.conversationId === conversationId)
			.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
			.map((r) => structuredClone(r));
	}

	applyWorktreeToPrimary(
		runId: string,
		opts?: { cleanupAfter?: boolean },
	): {
		applied: boolean;
		status: WorktreeStatus;
		filesApplied: string[];
		conflictFiles?: string[];
		cleaned: boolean;
		record: WorktreeRecord;
		message: string;
	} {
		const registry = this.readRegistry();
		const entry = registry.entries[runId];
		if (!entry) {
			throw new Error(`Worktree record not found for run ${runId}.`);
		}
		const { record, baseline } = entry;
		if (record.status === "cleaned") {
			throw new Error(`Worktree for run ${runId} has already been cleaned up.`);
		}
		if (record.status === "applied") {
			throw new Error(`Worktree for run ${runId} has already been applied.`);
		}
		if (!fs.existsSync(record.worktreeRoot)) {
			throw new Error(`Worktree directory missing on disk: ${record.worktreeRoot}`);
		}

		const artifacts = extractNetDeltaArtifacts(record.worktreeCwd, baseline, new Set(record.symlinkedDirs));
		const conflictFiles = new Set<string>();

		if (artifacts.trackedPatch.trim().length > 0) {
			try {
				gitText(["apply", "--check", "--whitespace=nowarn"], record.repoRoot, artifacts.trackedPatch);
			} catch (err) {
				const stderr =
					err && typeof err === "object" && "stderr" in err ? String((err as { stderr?: unknown }).stderr ?? "") : String(err);
				const parsed = parseConflictFilesFromStderr(stderr);
				if (parsed.length > 0) {
					for (const f of parsed) conflictFiles.add(f);
				} else {
					conflictFiles.add("(tracked patch conflict)");
				}
			}
		}

		for (const added of artifacts.addedFiles) {
			const dst = path.join(record.repoRoot, added.relPath);
			if (fs.existsSync(dst)) {
				try {
					const existingBuf = fs.readFileSync(dst);
					if (!existingBuf.equals(added.content)) {
						conflictFiles.add(added.relPath);
					}
				} catch {
					conflictFiles.add(added.relPath);
				}
			}
		}

		if (conflictFiles.size > 0) {
			const list = [...conflictFiles];
			record.status = "conflict";
			record.conflictFiles = list;
			record.updatedAt = new Date().toISOString();
			this.writeRegistry(registry);
			return {
				applied: false,
				status: "conflict",
				filesApplied: [],
				conflictFiles: list,
				cleaned: false,
				record: structuredClone(record),
				message: `Conflicts detected in primary workspace for: ${list.join(", ")}. Primary workspace was NOT modified.`,
			};
		}

		const filesApplied = new Set<string>();
		if (artifacts.trackedPatch.trim().length > 0) {
			gitText(["apply", "--whitespace=nowarn"], record.repoRoot, artifacts.trackedPatch);
			for (const line of artifacts.trackedPatch.split("\n")) {
				const m = line.match(/^\+\+\+\s+(?:b\/)?(.+)$/);
				if (m?.[1] && m[1] !== "/dev/null") filesApplied.add(m[1].trim());
				const d = line.match(/^---\s+(?:a\/)?(.+)$/);
				if (d?.[1] && d[1] !== "/dev/null") filesApplied.add(d[1].trim());
			}
		}

		for (const added of artifacts.addedFiles) {
			const dst = path.join(record.repoRoot, added.relPath);
			fs.mkdirSync(path.dirname(dst), { recursive: true });
			fs.writeFileSync(dst, added.content);
			filesApplied.add(added.relPath);
		}

		for (const delRel of artifacts.deletedFiles) {
			const dst = path.join(record.repoRoot, delRel);
			if (fs.existsSync(dst)) {
				fs.unlinkSync(dst);
				filesApplied.add(delRel);
			}
		}

		const now = new Date().toISOString();
		record.status = "applied";
		record.appliedAt = now;
		record.updatedAt = now;
		record.conflictFiles = undefined;
		this.writeRegistry(registry);

		let finalRecord = structuredClone(record);
		let cleaned = false;
		if (opts?.cleanupAfter) {
			const cleanRes = this.cleanupWorktree(runId, { force: true });
			finalRecord = cleanRes.record;
			cleaned = true;
		}

		return {
			applied: true,
			status: finalRecord.status,
			filesApplied: [...filesApplied],
			cleaned,
			record: finalRecord,
			message: `Applied ${filesApplied.size} file(s) from worktree ${runId} to primary workspace${cleaned ? " and cleaned worktree" : ""}.`,
		};
	}

	cleanupWorktree(runId: string, opts?: { force?: boolean }): {
		cleaned: boolean;
		record: WorktreeRecord;
	} {
		const registry = this.readRegistry();
		const entry = registry.entries[runId];
		if (!entry) {
			throw new Error(`Worktree record not found for run ${runId}.`);
		}
		const { record } = entry;
		if (record.status === "active" && !opts?.force) {
			throw new Error(`Cannot clean up active worktree for running job ${runId}. Abort first or pass force=true.`);
		}

		for (const dir of record.symlinkedDirs) {
			const linkPath = path.join(record.worktreeRoot, dir);
			try {
				if (fs.lstatSync(linkPath).isSymbolicLink()) {
					fs.unlinkSync(linkPath);
				}
			} catch {
				// Ignore if already absent.
			}
		}

		if (fs.existsSync(record.worktreeRoot)) {
			try {
				gitText(["worktree", "remove", "--force", record.worktreeRoot], record.repoRoot);
			} catch {
				fs.rmSync(record.worktreeRoot, { recursive: true, force: true });
			}
		}

		try {
			gitText(["worktree", "prune"], record.repoRoot);
		} catch {
			// Ignore prune failure if repoRoot vanished.
		}

		const now = new Date().toISOString();
		record.status = "cleaned";
		record.cleanedAt = now;
		record.updatedAt = now;
		this.writeRegistry(registry);

		return {
			cleaned: true,
			record: structuredClone(record),
		};
	}

	pruneOrphans(): void {
		const registry = this.readRegistry();
		let dirty = false;
		for (const entry of Object.values(registry.entries)) {
			if (entry.record.status !== "cleaned" && !fs.existsSync(entry.record.worktreeRoot)) {
				entry.record.status = "cleaned";
				entry.record.cleanedAt = entry.record.cleanedAt ?? new Date().toISOString();
				entry.record.updatedAt = entry.record.cleanedAt;
				dirty = true;
			}
		}
		if (dirty) {
			this.writeRegistry(registry);
		}
	}
}
