import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { type AgentSession, SessionManager } from "@earendil-works/pi-coding-agent";
import { translateTranscriptDelta } from "../translator.js";
import type { BridgeContext, InspectInfo } from "../types.js";

export const DEFAULT_TOOLS = ["read", "bash", "edit", "write", "grep", "find", "ls"];

export interface SyncCursor {
	lastSyncedStepIndex: number;
	artifactHashes: Record<string, string>;
}

export interface ManagedSession {
	session: AgentSession;
	cwd: string;
	toolsKey: string;
}

export function safeId(id: string): string {
	return id.replace(/[^a-zA-Z0-9._-]/g, "_");
}

export function summarize(value: unknown, max = 240): string {
	const str = typeof value === "string" ? value : JSON.stringify(value ?? "");
	return str.length <= max ? str : `${str.slice(0, max)}...`;
}

export function summarizeMessage(m: AgentMessage): string {
	if ("content" in m) return summarize(m.content, 300);
	if ("summary" in m) return summarize(m.summary, 300);
	return summarize(m, 300);
}

export function readSyncCursor(sm: SessionManager): SyncCursor {
	let cursor: SyncCursor = { lastSyncedStepIndex: -1, artifactHashes: {} };
	for (const entry of sm.getBranch()) {
		if (entry.type === "custom" && entry.customType === "pi-partner-sync" && entry.data) {
			cursor = entry.data as SyncCursor;
		}
	}
	return cursor;
}

export function collectModifiedFiles(cwd: string, touchedByPi: Set<string>): string[] {
	const files = new Set<string>(touchedByPi);
	if (fs.existsSync(path.join(cwd, ".git"))) {
		const out = execFileSync("git", ["status", "--short"], { cwd, encoding: "utf8" });
		for (const line of out.split("\n")) {
			const trimmed = line.trim();
			if (trimmed) files.add(trimmed);
		}
	}
	return [...files];
}

export function buildInspectSnapshot(params: {
	cid: string;
	bridge?: BridgeContext;
	sessionFile: string;
	sessionsDir: string;
	active?: ManagedSession;
}): InspectInfo {
	const sm = params.active
		? params.active.session.sessionManager
		: fs.existsSync(params.sessionFile)
			? SessionManager.open(params.sessionFile, params.sessionsDir, params.bridge?.cwd || process.cwd())
			: undefined;
	const cursor = sm ? readSyncCursor(sm) : { lastSyncedStepIndex: -1, artifactHashes: {} };
	const pendingDelta = translateTranscriptDelta({
		transcriptPath: params.bridge?.transcriptPath,
		artifactDirectoryPath: params.bridge?.artifactDirectoryPath,
		afterStepIndex: cursor.lastSyncedStepIndex,
		prevArtifactHashes: cursor.artifactHashes,
		fallbackModel: params.bridge?.modelName,
	});
	const persistedMessages: AgentMessage[] = sm ? sm.buildSessionContext().messages : [];
	return {
		conversationId: params.cid,
		bridge: params.bridge,
		cursor,
		persistedMessageCount: persistedMessages.length,
		persistedPreview: persistedMessages.slice(-8).map((m) => ({
			role: m.role,
			summary: summarizeMessage(m),
		})),
		pendingDeltaStats: pendingDelta.stats,
		pendingPreview: pendingDelta.messages.map((m) => ({
			role: m.role,
			summary: summarizeMessage(m),
		})),
	};
}
