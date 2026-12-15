import type { AssistantMessage } from "@earendil-works/pi-ai";
import {
	type AgentSession,
	calculateContextTokens,
	getLatestCompactionEntry,
	SessionManager,
} from "@earendil-works/pi-coding-agent";
import type { ContextUsageSnapshot } from "../types.js";

export function classifyContextLevel(percent: number | null): ContextUsageSnapshot["level"] {
	if (percent === null || !Number.isFinite(percent)) return "unknown";
	if (percent >= 85) return "critical";
	if (percent >= 70) return "warn";
	return "ok";
}

function roundPercent(value: number): number {
	return Math.round(value * 10) / 10;
}

export function buildContextUsageSnapshot(opts: {
	session?: AgentSession;
	sm?: SessionManager;
	contextWindow?: number;
	pendingCompact?: boolean;
}): ContextUsageSnapshot {
	const sm = opts.session?.sessionManager ?? opts.sm;
	const branch = sm ? sm.getBranch() : [];
	let compactionCount = 0;
	for (const entry of branch) {
		if (entry.type === "compaction") compactionCount++;
	}

	const pendingCompact = Boolean(opts.pendingCompact);
	const updatedAt = new Date().toISOString();

	if (opts.session) {
		const live = opts.session.getContextUsage();
		if (live) {
			const tokens = typeof live.tokens === "number" ? live.tokens : null;
			const contextWindow = typeof live.contextWindow === "number" && live.contextWindow > 0 ? live.contextWindow : null;
			const percent =
				typeof live.percent === "number"
					? roundPercent(live.percent)
					: tokens !== null && contextWindow
						? roundPercent((tokens / contextWindow) * 100)
						: null;
			return {
				tokens,
				contextWindow,
				percent,
				level: classifyContextLevel(percent),
				pendingCompact,
				compactionCount,
				updatedAt,
			};
		}
	}

	const windowSize = typeof opts.contextWindow === "number" && opts.contextWindow > 0 ? opts.contextWindow : null;
	if (!sm || branch.length === 0) {
		return {
			tokens: null,
			contextWindow: windowSize,
			percent: null,
			level: "unknown",
			pendingCompact,
			compactionCount,
			updatedAt,
		};
	}

	const latestCompaction = getLatestCompactionEntry(branch);
	const startIdx = latestCompaction ? branch.findIndex((e) => e.id === latestCompaction.id) + 1 : 0;

	let lastTokens: number | null = null;
	for (let i = branch.length - 1; i >= startIdx; i--) {
		const entry = branch[i];
		if (entry.type !== "message") continue;
		const msg = entry.message;
		if (msg.role !== "assistant") continue;
		const asst = msg as AssistantMessage;
		if (asst.stopReason === "aborted" || asst.stopReason === "error" || !asst.usage) continue;
		const t = calculateContextTokens(asst.usage);
		if (t > 0) {
			lastTokens = t;
			break;
		}
	}

	const percent = lastTokens !== null && windowSize ? roundPercent((lastTokens / windowSize) * 100) : null;
	return {
		tokens: lastTokens,
		contextWindow: windowSize,
		percent,
		level: classifyContextLevel(percent),
		pendingCompact,
		compactionCount,
		updatedAt,
	};
}
