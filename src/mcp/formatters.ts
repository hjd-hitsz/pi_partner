import { z } from "zod";
import type { ModelsSnapshot, RunState, UpdateCheckResult } from "../types.js";

export const THINKING_LEVEL_ENUM = z.enum(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);

export function formatRunText(run: RunState): string {
	const lines = [
		`Run ${run.runId} [${run.status}] (${run.model ?? "unknown"}, thinking=${run.thinkingLevel ?? "off"})`,
		`Synced steps: ${run.syncedSteps} (${run.translatedMessages} messages), tools run: ${run.toolTrace.length}`,
	];
	if (run.modifiedFiles.length > 0) lines.push(`Modified files: ${run.modifiedFiles.join(", ")}`);
	if (run.usage) lines.push(`Tokens: in=${run.usage.input} out=${run.usage.output} total=${run.usage.totalTokens}`);
	if (run.error) lines.push(`Error: ${run.error}`);
	lines.push(`Log: ${run.logPath}`);
	if (run.outputText) lines.push("", run.outputText);
	return lines.join("\n");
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
