import { z } from "zod";
import { DEFAULT_MAX_OUTPUT_CHARS, truncateMarkdownBlockSafe } from "../hub/output-paging.js";
import type {
	ModelsSnapshot,
	OutputPage,
	RunState,
	SessionBranchMeta,
	UpdateCheckResult,
	WorktreeRecord,
} from "../types.js";

export const THINKING_LEVEL_ENUM = z.enum(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
export const WORKTREE_MODE_ENUM = z.enum(["smart", "in_place", "always"]);
export const UI_LANGUAGE_ENUM = z.enum(["en", "zh"]);

export function formatRunText(run: RunState, opts?: { maxOutputChars?: number; wakeAfterSeconds?: number }): string {
	const labelPart = run.label ? ` "${run.label}"` : "";
	const isTimerWakeup = run.status === "running" && opts?.wakeAfterSeconds !== undefined;
	const lines: string[] = [];
	if (isTimerWakeup) {
		lines.push(
			`Wake-up timer reached (${opts.wakeAfterSeconds}s) — Run ${run.runId}${labelPart} is still running in the background.`,
		);
	}
	lines.push(
		`Run ${run.runId}${labelPart} [${run.status}] (${run.model ?? "unknown"}, thinking=${run.thinkingLevel ?? "off"})`,
		`Branch: ${run.branchId ?? "main"} | Mode: ${run.executionMode ?? "in_place"} | Synced steps: ${run.syncedSteps} (${run.translatedMessages} messages), tools run: ${run.toolTrace.length}`,
	);
	if (run.status === "running" && run.liveActivity) {
		const detailPart = run.liveActivity.detail ? ` (${run.liveActivity.detail})` : "";
		const turnPart = run.liveActivity.turn > 0 ? ` [turn ${run.liveActivity.turn}]` : "";
		lines.push(`Activity: ${run.liveActivity.phase}${detailPart}${turnPart}`);
	}
	if (run.worktree) {
		lines.push(`Worktree: ${run.worktree.worktreeCwd} (status=${run.worktree.status})`);
		if (run.worktree.status === "ready") {
			lines.push(
				`Next: Review changes and call sessions(action="apply_worktree", runId="${run.runId}") or sessions(action="cleanup_worktree", runId="${run.runId}").`,
			);
		}
	}
	if (run.diffSummary?.isGitRepo && run.diffSummary.filesCount > 0) {
		lines.push(
			`Net diff: ${run.diffSummary.filesCount} file(s), +${run.diffSummary.totalAdditions} / -${run.diffSummary.totalDeletions}`,
		);
	}
	if (run.modifiedFiles.length > 0) lines.push(`Modified files: ${run.modifiedFiles.join(", ")}`);
	if (run.usage) lines.push(`Tokens: in=${run.usage.input} out=${run.usage.output} total=${run.usage.totalTokens}`);
	if (run.contextUsage && run.contextUsage.percent !== null) {
		const queuedTag = run.contextUsage.pendingCompact ? " [compact queued]" : "";
		lines.push(
			`Context: ${run.contextUsage.percent}% (${run.contextUsage.tokens ?? "?"}/${run.contextUsage.contextWindow ?? "?"})${queuedTag}`,
		);
	}
	if (run.compactedAfterRun) lines.push("Post-run compaction: completed");
	if (run.error) lines.push(`Error: ${run.error}`);
	lines.push(`Log: ${run.logPath}`);

	if (run.status === "running" && run.toolTrace.length > 0) {
		const recent = run.toolTrace.slice(-5);
		lines.push(`Recent tools (last ${recent.length} of ${run.toolTrace.length}):`);
		for (const item of recent) {
			const turnTag = item.turn ? `[turn ${item.turn}] ` : "";
			const argsPart = item.argsPreview ? ` ${item.argsPreview.slice(0, 120)}` : "";
			const resPart =
				item.status === "error" && item.resultPreview
					? ` — ${item.resultPreview.slice(0, 160)}`
					: "";
			lines.push(`- ${turnTag}${item.name}${argsPart} -> ${item.status}${resPart}`);
		}
	}

	if (isTimerWakeup) {
		lines.push(
			`Next: Inspect progress if needed, call steer(runId="${run.runId}", message="...") to guide or abort(runId="${run.runId}") to stop, and call wait(runId="${run.runId}", waitSeconds=...) before ending your turn to keep watching in the background.`,
		);
	}

	if (run.outputText) {
		if (run.outputTruncated && run.outputTotalChars !== undefined) {
			const nextOff = run.outputNextOffset ?? run.outputText.length;
			lines.push("", run.outputText);
			lines.push(
				"",
				`[Output truncated: showing ${run.outputText.length} of ${run.outputTotalChars} chars. Call status(runId="${run.runId}", offset=${nextOff}, limit=${DEFAULT_MAX_OUTPUT_CHARS}) to read more.]`,
			);
		} else {
			const maxChars = opts?.maxOutputChars ?? DEFAULT_MAX_OUTPUT_CHARS;
			const safe = truncateMarkdownBlockSafe(run.outputText, maxChars);
			lines.push("", safe.preview);
			if (safe.truncated) {
				lines.push(
					"",
					`[Output truncated: showing ${safe.preview.length} of ${safe.totalChars} chars. Call status(runId="${run.runId}", offset=${safe.nextOffset}, limit=${maxChars}) to read more.]`,
				);
			}
		}
	}

	return lines.join("\n");
}

export function formatOutputPageText(run: RunState, page: OutputPage): string {
	const header = `Run ${run.runId} output [${page.offset}..${page.offset + page.chunk.length} of ${page.totalChars} chars]`;
	const lines = [header, "", page.chunk];
	if (page.hasMore) {
		lines.push(
			"",
			`[More output available. Call status(runId="${run.runId}", offset=${page.nextOffset}, limit=${page.limit}) to continue.]`,
		);
	}
	return lines.join("\n");
}

export function formatBranchesText(cid: string, activeBranchId: string, branches: SessionBranchMeta[]): string {
	const lines = [`Branches for ${cid} (active=${activeBranchId}):`];
	for (const b of branches) {
		const flags: string[] = [];
		if (b.isActive) flags.push("active");
		if (b.isRunning) flags.push("running");
		if (b.parentBranchId) flags.push(`from:${b.parentBranchId}`);
		if (b.lastRunStatus) flags.push(`last:${b.lastRunStatus}`);
		const suffix = flags.length ? ` [${flags.join(", ")}]` : "";
		lines.push(`- ${b.branchId} ("${b.label}", msgs=${b.messageCount ?? 0})${suffix}`);
	}
	return lines.join("\n");
}

export function formatWorktreesText(worktrees: WorktreeRecord[]): string {
	if (worktrees.length === 0) return "No worktrees recorded.";
	return worktrees
		.map(
			(w) =>
				`- ${w.runId} [${w.status}] branch=${w.branchId} path=${w.worktreeCwd}${w.conflictFiles?.length ? ` conflicts=[${w.conflictFiles.join(", ")}]` : ""}`,
		)
		.join("\n");
}

export function formatModelsListText(snapshot: ModelsSnapshot, includeDisabled?: boolean): string {
	const lines: string[] = [];
	const defLabel = snapshot.defaultModel
		? `${snapshot.defaultModel} (${snapshot.defaultSource}, thinking=${snapshot.defaultThinkingLevel})`
		: "none";
	lines.push(`Default: ${defLabel}`);
	lines.push(`Enabled: ${snapshot.enabledCount}/${snapshot.totalCount}`);
	if (snapshot.models.length === 0) {
		lines.push(
			snapshot.totalCount > 0
				? "No enabled models. Pass includeDisabled=true or enable models with action='set_enabled'."
				: "No configured models found.",
		);
		return lines.join("\n");
	}
	for (const m of snapshot.models) {
		const tags: string[] = [];
		if (m.isDefault) tags.push("default");
		if (includeDisabled) tags.push(m.enabled ? "enabled" : "disabled");
		const suffix = tags.length > 0 ? ` [${tags.join(", ")}]` : "";
		lines.push(`${m.key}${suffix}`);
	}
	const hiddenDisabled = snapshot.totalCount - snapshot.enabledCount;
	if (!includeDisabled && hiddenDisabled > 0) {
		lines.push(`(${hiddenDisabled} disabled model(s) hidden; pass includeDisabled=true to show all)`);
	}
	return lines.join("\n");
}

export function formatUpdateCheckText(res: UpdateCheckResult): string {
	if (res.error) return `Update check error: ${res.error}`;
	if (res.pendingRestartVersion && !res.hasUpdate) {
		return `Pi Partner v${res.pendingRestartVersion} is already installed on disk (running v${res.currentVersion}). Restart the MCP server to activate.`;
	}
	if (res.hasUpdate) {
		const lines = [`Update available: v${res.currentVersion} -> v${res.latestVersion} (${res.releaseTag ?? ""}).`];
		if (!res.canAutoInstall && res.cannotInstallReason) lines.push(res.cannotInstallReason);
		if (res.releaseUrl) lines.push(`Release: ${res.releaseUrl}`);
		return lines.join("\n");
	}
	if (res.latestVersion) {
		return `Pi Partner v${res.currentVersion} is up to date (latest: v${res.latestVersion}).`;
	}
	return `Pi Partner v${res.currentVersion} — no GitHub releases published yet for ${res.repo}.`;
}
