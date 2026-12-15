import type { ThinkingLevelValue, WorktreeMode } from "../../../src/types.js";
import { formatCompactNumber, formatThinkingLevel, t, type Lang } from "../../i18n.js";
import { icons } from "../../icons.js";
import { esc } from "../../shared/dom.js";
import { splitModelLabel, workspaceName } from "../../shared/format.js";
import {
	clampThinkingToSupported,
	FALLBACK_THINKING_LEVELS,
	resolveThinkingCapabilities,
} from "../../shared/thinking.js";
import {
	type DashboardState,
	FOLLOW_DEFAULT_VALUE,
	getEffectiveModelAndThinking,
	getEnabledModels,
} from "../state.js";

export function renderThinkingControls(params: {
	s: DashboardState;
	modelKey: string;
	selectedThinking: ThinkingLevelValue;
	segId: string;
	dataAttr: string;
	disabled?: boolean;
}): string {
	const { s, modelKey, selectedThinking, segId, dataAttr, disabled } = params;
	const lang: Lang = s.lang;
	const caps = resolveThinkingCapabilities(s.allModels, modelKey);
	if (!caps.reasoning || (caps.levels.length === 1 && caps.levels[0] === "off")) {
		return `
			<div class="thinking-row">
				<span class="field-label">${esc(t(lang, "models.thinkingLevel"))}</span>
				<span class="tag-badge">${esc(t(lang, "models.noThinking"))}</span>
			</div>
		`;
	}
	const activeLevel = clampThinkingToSupported(selectedThinking, caps.levels);
	return `
		<div class="field-stack">
			<div class="thinking-row">
				<span class="field-label">${esc(t(lang, "models.thinkingLevel"))}</span>
			</div>
			<div id="${esc(segId)}" class="segmented" role="group" aria-label="${esc(t(lang, "models.thinkingLevel"))}">
				${caps.levels
					.map((lvl) => {
						const active = lvl === activeLevel;
						return `<button type="button" class="seg-btn ${active ? "active" : ""}" ${dataAttr}="${esc(lvl)}" aria-pressed="${active}" ${disabled ? "disabled" : ""}>${esc(formatThinkingLevel(lvl, lang))}</button>`;
					})
					.join("")}
			</div>
		</div>
	`;
}

function renderContextWatermark(s: DashboardState): string {
	const { lang, busyAction } = s;
	const ctx = s.contextUsage ?? s.activeRun?.contextUsage;
	if (!ctx || !ctx.contextWindow || ctx.tokens === null) return "";
	const rawPct = ctx.percent ?? Math.round((ctx.tokens / ctx.contextWindow) * 1000) / 10;
	const barPct = Math.min(100, Math.max(0, rawPct));
	const level =
		ctx.level === "unknown"
			? rawPct >= 85
				? "critical"
				: rawPct >= 70
					? "warn"
					: "ok"
			: ctx.level;
	const tip = `${t(lang, "ctx.usageLabel")}: ${t(lang, "ctx.tokensPct", {
		tokens: formatCompactNumber(ctx.tokens),
		window: formatCompactNumber(ctx.contextWindow),
		pct: rawPct.toFixed(1),
	})}`;
	const activeBranch = s.activeBranchId ?? "main";
	const branchRunning =
		s.runs.some((r) => r.status === "running" && (r.branchId ?? "main") === activeBranch) ||
		(s.activeRun?.status === "running" && (s.activeRun.branchId ?? "main") === activeBranch);

	let compactBtnHtml = "";
	if (ctx.pendingCompact) {
		compactBtnHtml = `<button type="button" id="cancel-compact-btn" class="btn btn-xs is-warn-btn" ${busyAction === "cancelCompact" ? "disabled" : ""}><span>${esc(t(lang, "ctx.compactQueued"))} ×</span></button>`;
	} else if (level === "warn" || level === "critical" || rawPct >= 70) {
		const isBusy = busyAction === "compact";
		compactBtnHtml = `<button type="button" id="quick-compact-btn" class="btn btn-xs ${level === "critical" ? "btn-danger" : "is-warn-btn"}" ${isBusy ? "disabled" : ""}>
			${icons.compact()}
			<span>${esc(t(lang, isBusy ? "controls.compacting" : branchRunning ? "ctx.compactAfterRun" : "ctx.compactNow"))}</span>
		</button>`;
	}

	return `
		<div class="ctx-meter-wrap">
			<div class="ctx-meter is-${esc(level)}" title="${esc(tip)}" role="meter" aria-label="${esc(t(lang, "ctx.usageAria"))}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(barPct)}">
				${icons.gauge()}
				<span class="ctx-meter-bar" aria-hidden="true"><span class="ctx-meter-fill is-${esc(level)}" style="width:${barPct.toFixed(1)}%"></span></span>
				<span class="ctx-meter-pct num">${Math.round(rawPct)}%</span>
			</div>
			${compactBtnHtml}
		</div>
	`;
}

export function renderContextControlStrip(s: DashboardState): string {
	const { lang, inspectData, policyDrawerOpen, activeBranchId } = s;
	const { currentSession, isOverride, effectiveModel, effectiveThinking } = getEffectiveModelAndThinking(s);
	const modelShort = splitModelLabel(effectiveModel).name;
	const caps = resolveThinkingCapabilities(s.allModels, effectiveModel);
	const thinkingChip =
		!caps.reasoning || (caps.levels.length === 1 && caps.levels[0] === "off")
			? t(lang, "models.noThinking")
			: formatThinkingLevel(effectiveThinking, lang);
	const cwd = currentSession?.cwd || inspectData?.bridge?.cwd;
	const syncedStep = inspectData?.cursor.lastSyncedStepIndex ?? currentSession?.lastSyncedStepIndex ?? -1;
	const stepLabel = syncedStep >= 0 ? t(lang, "run.jumpMemory", { n: syncedStep }) : t(lang, "memory.uninitialized");

	return `
		<div class="ctx-strip">
			<div class="ctx-strip-left">
				<button type="button" id="policy-drawer-btn" class="model-capsule" aria-expanded="${policyDrawerOpen}">
					${icons.cpu()}
					<span class="mono truncate" title="${esc(effectiveModel)}">${esc(modelShort)}</span>
					<span class="tag-badge">${esc(thinkingChip)}</span>
					${isOverride ? `<span class="tag-badge is-override">${esc(t(lang, "models.customTag"))}</span>` : ""}
					${icons.chevronDown()}
				</button>
				${cwd ? `<span class="meta-chip ctx-ws-chip" title="${esc(cwd)}">${icons.folder()}<span class="truncate">${esc(workspaceName(cwd))}</span></span>` : ""}
				${
					activeBranchId && activeBranchId !== "main"
						? `<span class="meta-chip mono" title="${esc(t(lang, "ctx.branchTag", { branch: activeBranchId }))}">${icons.gitBranch()}<span>${esc(activeBranchId)}</span></span>`
						: ""
				}
			</div>
			<div class="ctx-strip-right">
				${renderContextWatermark(s)}
				<button type="button" id="jump-memory-btn" class="step-jump-btn">
					${icons.layers()}
					<span class="num">${esc(stepLabel)}</span>
				</button>
			</div>
		</div>
	`;
}

export function renderPolicyDrawer(s: DashboardState): string {
	if (!s.policyDrawerOpen) return "";
	const {
		lang,
		selectedCid,
		sessions,
		defaultModel,
		defaultThinkingLevel,
		draftSessionModel,
		draftSessionThinking,
		worktreeMode,
		busyAction,
	} = s;
	const enabledModels = getEnabledModels(s);
	const { committedSessionModel, committedSessionThinking } = getEffectiveModelAndThinking(s);
	const isCustomMode = draftSessionModel !== FOLLOW_DEFAULT_VALUE;
	const sessionModelOptions = [...enabledModels];
	if (isCustomMode && draftSessionModel && !sessionModelOptions.some((m) => m.key === draftSessionModel)) {
		const parts = splitModelLabel(draftSessionModel);
		sessionModelOptions.unshift({
			provider: parts.provider ?? "custom",
			id: parts.name,
			key: draftSessionModel,
			name: parts.name,
			reasoning: true,
			supportedThinkingLevels: [...FALLBACK_THINKING_LEVELS],
			thinkingLevelsExact: false,
			enabled: true,
			isDefault: false,
		});
	}
	const isSessionDirty =
		Boolean(selectedCid && sessions.length) &&
		(draftSessionModel !== committedSessionModel || (isCustomMode && draftSessionThinking !== committedSessionThinking));
	const busy = busyAction === "applyModel" || busyAction === "useDefault";
	const wtBusy = busyAction === "setWorktreeMode";
	const canApply = Boolean(selectedCid && sessions.length) && !busy && (!isCustomMode || sessionModelOptions.length > 0);
	const defaultCaps = defaultModel ? resolveThinkingCapabilities(s.allModels, defaultModel) : null;
	const defaultThinkingText =
		defaultCaps && (!defaultCaps.reasoning || (defaultCaps.levels.length === 1 && defaultCaps.levels[0] === "off"))
			? t(lang, "models.noThinking")
			: formatThinkingLevel(defaultThinkingLevel, lang);

	const wtModes: Array<{ mode: WorktreeMode; label: string }> = [
		{ mode: "in_place", label: t(lang, "policy.worktreeInPlace") },
		{ mode: "smart", label: t(lang, "policy.worktreeSmart") },
		{ mode: "always", label: t(lang, "policy.worktreeAlways") },
	];

	return `
		<section class="policy-drawer" aria-label="${esc(t(lang, "models.sessionPolicy"))}">
			<div class="policy-drawer-head">
				<span class="policy-drawer-title">${icons.sliders()}<span>${esc(t(lang, "models.sessionPolicy"))}</span></span>
				<div class="btn-group">
					<div class="segmented" role="group" aria-label="${esc(t(lang, "models.sessionPolicy"))}">
						<button type="button" id="policy-mode-default" class="seg-btn ${!isCustomMode ? "active" : ""}" aria-pressed="${!isCustomMode}" ${!selectedCid || busy ? "disabled" : ""}>${esc(t(lang, "models.followDefault"))}</button>
						<button type="button" id="policy-mode-custom" class="seg-btn ${isCustomMode ? "active" : ""}" aria-pressed="${isCustomMode}" ${!selectedCid || !sessionModelOptions.length || busy ? "disabled" : ""}>${esc(t(lang, "models.customOverride"))}</button>
					</div>
					<button type="button" id="close-policy-btn" class="btn btn-xs btn-icon" aria-label="${esc(t(lang, "update.dismiss"))}">${icons.x()}</button>
				</div>
			</div>
			${
				!isCustomMode
					? `<div class="inline-drawer-desc policy-default-summary">
						<span class="mono">${esc(defaultModel ?? t(lang, "controls.noModels"))}</span>
						${defaultModel ? `<span class="tag-badge">${esc(defaultThinkingText)}</span>` : ""}
					</div>`
					: `<div class="field-stack">
						<label class="field-label" for="model-select">${esc(t(lang, "controls.model"))}</label>
						<div class="select-wrap">
							<select id="model-select" ${busy ? "disabled" : ""}>
								${sessionModelOptions
									.map((m) => {
										const ctxLabel = m.contextWindow ? ` (${formatCompactNumber(m.contextWindow)})` : "";
										return `<option value="${esc(m.key)}" ${m.key === draftSessionModel ? "selected" : ""}>${esc(m.key)}${esc(ctxLabel)}</option>`;
									})
									.join("")}
							</select>
							${icons.chevronDown()}
						</div>
					</div>
					${renderThinkingControls({
						s,
						modelKey: draftSessionModel,
						selectedThinking: draftSessionThinking,
						segId: "session-thinking-seg",
						dataAttr: "data-session-thinking",
						disabled: busy,
					})}`
			}
			<div class="field-stack policy-section-divider">
				<span class="field-label">${esc(t(lang, "policy.worktreePolicy"))}</span>
				<div id="worktree-mode-seg" class="segmented" role="group" aria-label="${esc(t(lang, "policy.worktreePolicy"))}">
					${wtModes
						.map((item) => {
							const active = item.mode === worktreeMode;
							return `<button type="button" class="seg-btn ${active ? "active" : ""}" data-worktree-mode="${esc(item.mode)}" aria-pressed="${active}" ${wtBusy ? "disabled" : ""}>${esc(item.label)}</button>`;
						})
						.join("")}
				</div>
				<div class="inline-drawer-desc">${esc(t(lang, "policy.worktreeHint"))}</div>
			</div>
			<div class="policy-footer">
				<button type="button" id="policy-edit-global-btn" class="btn btn-xs btn-ghost">${esc(t(lang, "models.editGlobal"))}</button>
				<button type="button" id="apply-model-btn" class="btn btn-sm ${isSessionDirty ? "btn-primary" : ""}" ${!canApply ? "disabled" : ""}>
					${icons.check()}
					<span>${esc(t(lang, busy ? "controls.applying" : isSessionDirty ? "controls.applyDirty" : "controls.apply"))}</span>
				</button>
			</div>
		</section>
	`;
}
