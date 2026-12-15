import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import type { IsolatedPaths } from "../runtime.js";
import type { RunState, SessionBranchMeta } from "../types.js";
import { safeId } from "./session-helpers.js";

export const MAIN_BRANCH_ID = "main";

interface StoredBranchEntry {
	branchId: string;
	label: string;
	sessionFile: string;
	parentBranchId?: string;
	forkedFromLeafId?: string;
	createdAt: string;
	updatedAt: string;
	lastRunId?: string;
	lastRunStatus?: RunState["status"];
}

interface ConversationBranchesFile {
	version: 1;
	conversationId: string;
	activeBranchId: string;
	branches: StoredBranchEntry[];
}

function writeAtomicJson(filePath: string, data: unknown): void {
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

function writeTextAtomic(filePath: string, content: string): void {
	fs.mkdirSync(path.dirname(filePath), { recursive: true });
	const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
	try {
		fs.writeFileSync(tmp, content, "utf8");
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

function countSessionMessages(sessionFile: string): number {
	if (!fs.existsSync(sessionFile)) return 0;
	try {
		const lines = fs.readFileSync(sessionFile, "utf8").split("\n");
		let count = 0;
		for (const line of lines) {
			const trimmed = line.trim();
			if (!trimmed) continue;
			try {
				const parsed = JSON.parse(trimmed) as { type?: string };
				if (parsed.type === "message") count++;
			} catch {
				// Ignore partial/malformed trailing lines.
			}
		}
		return count;
	} catch {
		return 0;
	}
}

function slugifyBranchLabel(label?: string): string {
	const raw = (label ?? "")
		.toLowerCase()
		.replace(/[^a-z0-9_-]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 20);
	if (!raw || raw === MAIN_BRANCH_ID) return "fork";
	return raw;
}

export class BranchStore {
	private readonly branchesDir: string;

	constructor(private readonly paths: IsolatedPaths) {
		this.branchesDir = path.join(paths.dataDir, "branches");
	}

	private metaFileFor(cid: string): string {
		return path.join(this.branchesDir, `${safeId(cid)}.json`);
	}

	mainSessionFileFor(cid: string): string {
		return path.join(this.paths.sessionsDir, `${safeId(cid)}.jsonl`);
	}

	forkSessionFileFor(cid: string, branchId: string): string {
		return path.join(this.paths.sessionsDir, `${safeId(cid)}__fork_${safeId(branchId)}.jsonl`);
	}

	private loadState(cid: string): ConversationBranchesFile {
		const file = this.metaFileFor(cid);
		const now = new Date().toISOString();
		const mainFile = this.mainSessionFileFor(cid);
		let state: ConversationBranchesFile | undefined;

		if (fs.existsSync(file)) {
			try {
				const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<ConversationBranchesFile>;
				if (parsed && Array.isArray(parsed.branches)) {
					state = {
						version: 1,
						conversationId: cid,
						activeBranchId: typeof parsed.activeBranchId === "string" && parsed.activeBranchId ? parsed.activeBranchId : MAIN_BRANCH_ID,
						branches: parsed.branches.filter(
							(b): b is StoredBranchEntry => Boolean(b && typeof b.branchId === "string" && typeof b.sessionFile === "string"),
						),
					};
				}
			} catch {
				state = undefined;
			}
		}

		if (!state) {
			let mainMtime = now;
			if (fs.existsSync(mainFile)) {
				try {
					mainMtime = fs.statSync(mainFile).mtime.toISOString();
				} catch {
					mainMtime = now;
				}
			}
			state = {
				version: 1,
				conversationId: cid,
				activeBranchId: MAIN_BRANCH_ID,
				branches: [
					{
						branchId: MAIN_BRANCH_ID,
						label: "main",
						sessionFile: mainFile,
						createdAt: mainMtime,
						updatedAt: mainMtime,
					},
				],
			};
		}

		if (!state.branches.some((b) => b.branchId === MAIN_BRANCH_ID)) {
			state.branches.unshift({
				branchId: MAIN_BRANCH_ID,
				label: "main",
				sessionFile: mainFile,
				createdAt: now,
				updatedAt: now,
			});
		}
		if (!state.branches.some((b) => b.branchId === state!.activeBranchId)) {
			state.activeBranchId = MAIN_BRANCH_ID;
		}
		return state;
	}

	private saveState(cid: string, state: ConversationBranchesFile): void {
		writeAtomicJson(this.metaFileFor(cid), state);
	}

	getActiveBranchId(cid: string): string {
		return this.loadState(cid).activeBranchId;
	}

	getBranch(cid: string, branchId?: string): SessionBranchMeta {
		const state = this.loadState(cid);
		const targetId = branchId || state.activeBranchId;
		const found = state.branches.find((b) => b.branchId === targetId);
		if (!found) {
			throw new Error(`Branch "${targetId}" not found for conversation ${cid}.`);
		}
		return {
			...found,
			messageCount: countSessionMessages(found.sessionFile),
			isActive: found.branchId === state.activeBranchId,
		};
	}

	listBranches(cid: string, runningBranchIds?: ReadonlySet<string>): SessionBranchMeta[] {
		const state = this.loadState(cid);
		return state.branches.map((b) => ({
			...b,
			messageCount: countSessionMessages(b.sessionFile),
			isActive: b.branchId === state.activeBranchId,
			isRunning: runningBranchIds?.has(b.branchId) ?? false,
		}));
	}

	forkBranch(
		cid: string,
		opts?: {
			fromBranchId?: string;
			label?: string;
			cwd?: string;
			setActive?: boolean;
		},
	): SessionBranchMeta {
		const state = this.loadState(cid);
		const fromId = opts?.fromBranchId || state.activeBranchId || MAIN_BRANCH_ID;
		const source = state.branches.find((b) => b.branchId === fromId);
		if (!source) {
			throw new Error(`Source branch "${fromId}" not found for conversation ${cid}.`);
		}

		const slug = slugifyBranchLabel(opts?.label);
		let branchId = `${slug}-${randomUUID().slice(0, 6)}`;
		while (state.branches.some((b) => b.branchId === branchId)) {
			branchId = `${slug}-${randomUUID().slice(0, 6)}`;
		}

		const targetFile = this.forkSessionFileFor(cid, branchId);
		const now = new Date().toISOString();
		let forkedFromLeafId: string | undefined;

		if (fs.existsSync(source.sessionFile)) {
			const sm = SessionManager.open(source.sessionFile, this.paths.sessionsDir, opts?.cwd || process.cwd());
			const header = sm.getHeader();
			const entries = sm.getBranch();
			forkedFromLeafId = sm.getLeafId() ?? undefined;

			const clonedHeader = {
				type: "session" as const,
				version: header?.version ?? 3,
				id: randomUUID(),
				timestamp: now,
				cwd: header?.cwd ?? (opts?.cwd || process.cwd()),
				parentSession: source.sessionFile,
			};
			const lines = [JSON.stringify(clonedHeader), ...entries.map((e) => JSON.stringify(e))];
			writeTextAtomic(targetFile, `${lines.join("\n")}\n`);
		}

		const entry: StoredBranchEntry = {
			branchId,
			label: opts?.label?.trim() || branchId,
			sessionFile: targetFile,
			parentBranchId: source.branchId,
			forkedFromLeafId,
			createdAt: now,
			updatedAt: now,
		};

		state.branches.push(entry);
		if (opts?.setActive) {
			state.activeBranchId = branchId;
		}
		this.saveState(cid, state);

		return {
			...entry,
			messageCount: countSessionMessages(targetFile),
			isActive: state.activeBranchId === branchId,
		};
	}

	switchBranch(cid: string, branchId: string): SessionBranchMeta {
		const state = this.loadState(cid);
		const found = state.branches.find((b) => b.branchId === branchId);
		if (!found) {
			throw new Error(`Branch "${branchId}" not found for conversation ${cid}.`);
		}
		state.activeBranchId = branchId;
		this.saveState(cid, state);
		return {
			...found,
			messageCount: countSessionMessages(found.sessionFile),
			isActive: true,
		};
	}

	deleteBranch(cid: string, branchId: string, runningBranchIds?: ReadonlySet<string>): {
		deleted: boolean;
		activeBranchId: string;
	} {
		if (branchId === MAIN_BRANCH_ID) {
			throw new Error("Cannot delete the main branch. Use reset to clear the main conversation.");
		}
		if (runningBranchIds?.has(branchId)) {
			throw new Error(`Cannot delete branch "${branchId}" while it has an active run.`);
		}

		const state = this.loadState(cid);
		const idx = state.branches.findIndex((b) => b.branchId === branchId);
		if (idx === -1) {
			throw new Error(`Branch "${branchId}" not found for conversation ${cid}.`);
		}
		const [removed] = state.branches.splice(idx, 1);
		if (fs.existsSync(removed.sessionFile)) {
			fs.unlinkSync(removed.sessionFile);
		}
		if (state.activeBranchId === branchId) {
			state.activeBranchId = MAIN_BRANCH_ID;
		}
		this.saveState(cid, state);
		return { deleted: true, activeBranchId: state.activeBranchId };
	}

	recordRun(cid: string, branchId: string, runId: string, status: RunState["status"]): void {
		const state = this.loadState(cid);
		const found = state.branches.find((b) => b.branchId === branchId);
		if (!found) return;
		found.lastRunId = runId;
		found.lastRunStatus = status;
		found.updatedAt = new Date().toISOString();
		this.saveState(cid, state);
	}

	resetConversation(cid: string, branchId?: string): string[] {
		const state = this.loadState(cid);
		const removedFiles: string[] = [];

		if (branchId && branchId !== MAIN_BRANCH_ID) {
			const idx = state.branches.findIndex((b) => b.branchId === branchId);
			if (idx !== -1) {
				const [removed] = state.branches.splice(idx, 1);
				if (fs.existsSync(removed.sessionFile)) {
					fs.unlinkSync(removed.sessionFile);
					removedFiles.push(removed.sessionFile);
				}
				if (state.activeBranchId === branchId) state.activeBranchId = MAIN_BRANCH_ID;
				this.saveState(cid, state);
			}
			return removedFiles;
		}

		for (const b of state.branches) {
			if (fs.existsSync(b.sessionFile)) {
				fs.unlinkSync(b.sessionFile);
				removedFiles.push(b.sessionFile);
			}
		}
		const metaFile = this.metaFileFor(cid);
		if (fs.existsSync(metaFile)) {
			fs.unlinkSync(metaFile);
		}
		return removedFiles;
	}
}
