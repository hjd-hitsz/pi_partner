import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { DiffSummary, FileDiffItem } from "../types.js";

export interface UntrackedFileStat {
	size: number;
	mtimeMs: number;
}

export interface GitBaseline {
	isGitRepo: boolean;
	repoRoot?: string;
	relSubdir?: string;
	baselineSha?: string;
	unborn?: boolean;
	preExistingUntracked: Record<string, UntrackedFileStat>;
}

export interface NetDeltaArtifacts {
	repoRoot: string;
	trackedPatch: string;
	addedFiles: Array<{ relPath: string; content: Buffer }>;
	deletedFiles: string[];
}

const DEFAULT_MAX_TOTAL_PATCH_CHARS = 24_000;
const DEFAULT_MAX_FILE_PATCH_CHARS = 6_000;
const ON_DEMAND_MAX_FILE_PATCH_CHARS = 64_000;
const MAX_UNTRACKED_DIFF_BYTES = 256 * 1024;

function toPosix(p: string): string {
	return p.split(path.sep).join("/");
}

function gitText(args: string[], cwd: string, input?: string): string {
	return execFileSync("git", args, {
		cwd,
		encoding: "utf8",
		input,
		stdio: [input !== undefined ? "pipe" : "ignore", "pipe", "pipe"],
		maxBuffer: 20 * 1024 * 1024,
	});
}

function isIgnoredRelPath(relPath: string, ignoredDirs?: ReadonlySet<string>): boolean {
	if (!ignoredDirs || ignoredDirs.size === 0) return false;
	const norm = toPosix(relPath).replace(/^\.\//, "");
	for (const dir of ignoredDirs) {
		const clean = toPosix(dir).replace(/^\/+|\/+$/g, "");
		if (!clean) continue;
		if (norm === clean || norm.startsWith(`${clean}/`)) return true;
	}
	return false;
}

function buildExcludePathspecs(ignoredDirs?: ReadonlySet<string>): string[] {
	if (!ignoredDirs || ignoredDirs.size === 0) return [];
	const specs: string[] = [];
	for (const dir of ignoredDirs) {
		const clean = toPosix(dir).replace(/^\/+|\/+$/g, "");
		if (clean) specs.push(`:(exclude)${clean}`, `:(exclude)${clean}/**`);
	}
	return specs;
}

function scanUntrackedFiles(repoRoot: string, ignoredDirs?: ReadonlySet<string>): Record<string, UntrackedFileStat> {
	const result: Record<string, UntrackedFileStat> = {};
	let raw = "";
	try {
		raw = gitText(["ls-files", "--others", "--exclude-standard", "-z"], repoRoot);
	} catch {
		return result;
	}
	for (const entry of raw.split("\0")) {
		if (!entry) continue;
		const rel = toPosix(entry);
		if (isIgnoredRelPath(rel, ignoredDirs)) continue;
		const full = path.join(repoRoot, rel);
		try {
			const st = fs.lstatSync(full);
			if (st.isSymbolicLink() || !st.isFile()) continue;
			result[rel] = { size: st.size, mtimeMs: Math.trunc(st.mtimeMs) };
		} catch {
			// Ignore vanished transient file.
		}
	}
	return result;
}

export function captureGitBaseline(cwd: string, ignoredDirs?: ReadonlySet<string>): GitBaseline {
	let repoRoot: string;
	try {
		repoRoot = gitText(["rev-parse", "--show-toplevel"], cwd).trim();
	} catch {
		return { isGitRepo: false, preExistingUntracked: {} };
	}

	const relSubdir = toPosix(path.relative(repoRoot, path.resolve(cwd))).replace(/^\.$/, "");
	const preExistingUntracked = scanUntrackedFiles(repoRoot, ignoredDirs);

	let headSha: string;
	try {
		headSha = gitText(["rev-parse", "--verify", "HEAD"], repoRoot).trim();
	} catch {
		return {
			isGitRepo: true,
			repoRoot,
			relSubdir,
			unborn: true,
			preExistingUntracked,
		};
	}

	let baselineSha = headSha;
	try {
		const stashSha = gitText(
			["-c", "user.name=pi-partner", "-c", "user.email=pi-partner@local", "stash", "create"],
			repoRoot,
		).trim();
		if (stashSha) {
			baselineSha = stashSha;
		}
	} catch {
		// Fall back to HEAD if stash create cannot run.
	}

	return {
		isGitRepo: true,
		repoRoot,
		relSubdir,
		baselineSha,
		unborn: false,
		preExistingUntracked,
	};
}

function unquoteGitPath(rawPath: string): string {
	if (rawPath.startsWith('"') && rawPath.endsWith('"')) {
		return rawPath.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\");
	}
	return rawPath;
}

function parseUnifiedDiff(rawDiff: string, maxFilePatchChars: number): FileDiffItem[] {
	if (!rawDiff.trim()) return [];
	const chunks = rawDiff.split(/^diff --git /m).filter((c) => c.trim().length > 0);
	const items: FileDiffItem[] = [];

	for (const chunk of chunks) {
		const fullSection = `diff --git ${chunk}`;
		const lines = fullSection.split("\n");
		const headerLine = lines[0] ?? "";

		let filePath = "";
		let status: FileDiffItem["status"] = "M";
		let binary = false;
		let additions = 0;
		let deletions = 0;

		const headerMatch = headerLine.match(/^diff --git\s+(?:"([^"]+)"|(\S+))\s+(?:"([^"]+)"|(\S+))$/);
		if (headerMatch) {
			const aPath = unquoteGitPath(headerMatch[1] ?? headerMatch[2] ?? "").replace(/^a\//, "");
			const bPath = unquoteGitPath(headerMatch[3] ?? headerMatch[4] ?? "").replace(/^b\//, "");
			filePath = bPath !== "/dev/null" ? bPath : aPath;
		}

		for (let i = 1; i < lines.length; i++) {
			const line = lines[i];
			if (line.startsWith("new file mode ")) status = "A";
			else if (line.startsWith("deleted file mode ")) status = "D";
			else if (line.startsWith("rename from ")) status = "R";
			else if (line.startsWith("rename to ")) {
				status = "R";
				filePath = unquoteGitPath(line.slice("rename to ".length).trim());
			} else if (line.startsWith("+++ ")) {
				const target = line.slice(4).trim();
				if (target !== "/dev/null") {
					filePath = unquoteGitPath(target).replace(/^b\//, "");
				}
			} else if (line.startsWith("GIT binary patch") || /^Binary files .+ differ$/.test(line)) {
				binary = true;
			} else if (line.startsWith("+") && !line.startsWith("+++ ")) {
				additions++;
			} else if (line.startsWith("-") && !line.startsWith("--- ")) {
				deletions++;
			}
		}

		if (!filePath) continue;
		const cleanSection = fullSection.trimEnd();
		const truncated = cleanSection.length > maxFilePatchChars;
		const patch = truncated ? `${cleanSection.slice(0, maxFilePatchChars)}\n... [patch truncated]` : cleanSection;

		items.push({
			path: filePath,
			status,
			additions,
			deletions,
			binary,
			truncated,
			patch,
		});
	}

	return items;
}

function buildUntrackedFileDiff(repoRoot: string, relPath: string, maxFilePatchChars: number): FileDiffItem {
	const full = path.join(repoRoot, relPath);
	let buf: Buffer;
	try {
		const st = fs.statSync(full);
		if (st.size > MAX_UNTRACKED_DIFF_BYTES) {
			return {
				path: relPath,
				status: "A",
				additions: 0,
				deletions: 0,
				binary: false,
				truncated: true,
				patch: `diff --git a/${relPath} b/${relPath}\nnew file mode 100644\n--- /dev/null\n+++ b/${relPath}\n... [new file ${st.size} bytes omitted]`,
			};
		}
		buf = fs.readFileSync(full);
	} catch {
		return {
			path: relPath,
			status: "A",
			additions: 0,
			deletions: 0,
			binary: false,
			truncated: false,
			patch: "",
		};
	}

	const sample = buf.subarray(0, Math.min(buf.length, 8192));
	if (sample.includes(0)) {
		return {
			path: relPath,
			status: "A",
			additions: 0,
			deletions: 0,
			binary: true,
			truncated: false,
			patch: `diff --git a/${relPath} b/${relPath}\nnew file mode 100644\nBinary files /dev/null and b/${relPath} differ`,
		};
	}

	const text = buf.toString("utf8");
	const rawLines = text.length === 0 ? [] : text.split(/\r?\n/);
	if (rawLines.length > 0 && rawLines[rawLines.length - 1] === "") {
		rawLines.pop();
	}
	const additions = rawLines.length;
	const header = [
		`diff --git a/${relPath} b/${relPath}`,
		"new file mode 100644",
		"--- /dev/null",
		`+++ b/${relPath}`,
		`@@ -0,0 +1,${Math.max(0, additions)} @@`,
	];
	const body = rawLines.map((l) => `+${l}`);
	const fullPatch = [...header, ...body].join("\n");
	const truncated = fullPatch.length > maxFilePatchChars;
	const patch = truncated ? `${fullPatch.slice(0, maxFilePatchChars)}\n... [patch truncated]` : fullPatch;

	return {
		path: relPath,
		status: "A",
		additions,
		deletions: 0,
		binary: false,
		truncated,
		patch,
	};
}

function toShortModifiedLabel(item: FileDiffItem): string {
	return `${item.status} ${item.path}`;
}

export function computeNetDeltaDiff(
	cwd: string,
	baseline: GitBaseline | undefined,
	touchedByPi: ReadonlySet<string>,
	opts?: {
		ignoredDirs?: ReadonlySet<string>;
		targetFile?: string;
		maxTotalPatchChars?: number;
		maxFilePatchChars?: number;
	},
): { modifiedFiles: string[]; diffSummary: DiffSummary } {
	if (!baseline || !baseline.isGitRepo || !baseline.repoRoot) {
		const fallbackFiles = [...touchedByPi];
		return {
			modifiedFiles: fallbackFiles,
			diffSummary: {
				isGitRepo: false,
				filesCount: fallbackFiles.length,
				totalAdditions: 0,
				totalDeletions: 0,
				truncated: false,
				files: [],
			},
		};
	}

	const repoRoot = baseline.repoRoot;
	const isSingleFile = Boolean(opts?.targetFile);
	const maxFilePatchChars =
		opts?.maxFilePatchChars ?? (isSingleFile ? ON_DEMAND_MAX_FILE_PATCH_CHARS : DEFAULT_MAX_FILE_PATCH_CHARS);
	const maxTotalPatchChars = opts?.maxTotalPatchChars ?? (isSingleFile ? ON_DEMAND_MAX_FILE_PATCH_CHARS : DEFAULT_MAX_TOTAL_PATCH_CHARS);

	let trackedItems: FileDiffItem[] = [];
	if (baseline.baselineSha) {
		const diffArgs = ["diff", "--no-color", "-U3", baseline.baselineSha, "--"];
		if (opts?.targetFile) {
			diffArgs.push(opts.targetFile);
		} else {
			diffArgs.push(".", ...buildExcludePathspecs(opts?.ignoredDirs));
		}
		try {
			const rawDiff = gitText(diffArgs, repoRoot);
			trackedItems = parseUnifiedDiff(rawDiff, maxFilePatchChars);
		} catch {
			trackedItems = [];
		}
	}

	const trackedPaths = new Set(trackedItems.map((i) => i.path));
	const currentUntracked = scanUntrackedFiles(repoRoot, opts?.ignoredDirs);
	const untrackedItems: FileDiffItem[] = [];

	for (const [relPath, stat] of Object.entries(currentUntracked)) {
		if (opts?.targetFile && relPath !== opts.targetFile) continue;
		if (trackedPaths.has(relPath)) continue;
		const prev = baseline.preExistingUntracked[relPath];
		if (prev && prev.size === stat.size && prev.mtimeMs === stat.mtimeMs) {
			continue;
		}
		untrackedItems.push(buildUntrackedFileDiff(repoRoot, relPath, maxFilePatchChars));
	}

	const allItems = [...trackedItems, ...untrackedItems];

	// Apply total patch budget across files while preserving per-file metadata.
	let budgetLeft = maxTotalPatchChars;
	let summaryTruncated = false;
	const boundedFiles = allItems.map((item) => {
		if (item.truncated) summaryTruncated = true;
		if (budgetLeft <= 0) {
			if (item.patch.length > 0) summaryTruncated = true;
			return { ...item, truncated: true, patch: "" };
		}
		if (item.patch.length > budgetLeft) {
			summaryTruncated = true;
			const clipped = `${item.patch.slice(0, budgetLeft)}\n... [summary budget reached]`;
			budgetLeft = 0;
			return { ...item, truncated: true, patch: clipped };
		}
		budgetLeft -= item.patch.length;
		return item;
	});

	let totalAdditions = 0;
	let totalDeletions = 0;
	for (const f of boundedFiles) {
		totalAdditions += f.additions;
		totalDeletions += f.deletions;
	}

	const modifiedSet = new Set<string>(boundedFiles.map(toShortModifiedLabel));
	if (baseline.unborn) {
		for (const f of touchedByPi) {
			const rel = path.isAbsolute(f) ? toPosix(path.relative(repoRoot, f)) : toPosix(f);
			if (!boundedFiles.some((b) => b.path === rel)) {
				modifiedSet.add(rel);
			}
		}
	}

	return {
		modifiedFiles: [...modifiedSet],
		diffSummary: {
			isGitRepo: true,
			filesCount: boundedFiles.length,
			totalAdditions,
			totalDeletions,
			truncated: summaryTruncated,
			files: boundedFiles,
		},
	};
}

export function extractNetDeltaArtifacts(
	cwd: string,
	baseline: GitBaseline,
	ignoredDirs?: ReadonlySet<string>,
): NetDeltaArtifacts {
	if (!baseline.isGitRepo || !baseline.repoRoot || !baseline.baselineSha) {
		throw new Error("Cannot extract net delta artifacts: workspace is not a committed Git repository.");
	}
	const repoRoot = baseline.repoRoot;
	const excludes = buildExcludePathspecs(ignoredDirs);
	const trackedPatch = gitText(["diff", "--binary", "--no-color", baseline.baselineSha, "--", ".", ...excludes], repoRoot);

	const currentUntracked = scanUntrackedFiles(repoRoot, ignoredDirs);
	const addedFiles: Array<{ relPath: string; content: Buffer }> = [];

	for (const [relPath, stat] of Object.entries(currentUntracked)) {
		const prev = baseline.preExistingUntracked[relPath];
		if (prev && prev.size === stat.size && prev.mtimeMs === stat.mtimeMs) continue;
		const full = path.join(repoRoot, relPath);
		addedFiles.push({
			relPath,
			content: fs.readFileSync(full),
		});
	}

	const deletedFiles: string[] = [];
	for (const prevPath of Object.keys(baseline.preExistingUntracked)) {
		if (!(prevPath in currentUntracked) && !fs.existsSync(path.join(repoRoot, prevPath))) {
			deletedFiles.push(prevPath);
		}
	}

	return {
		repoRoot,
		trackedPatch,
		addedFiles,
		deletedFiles,
	};
}
