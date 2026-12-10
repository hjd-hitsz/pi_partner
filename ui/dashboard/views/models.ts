import type { ModelInfo } from "../../../src/types.js";
import { formatCompactNumber, formatThinkingLevel, t } from "../../i18n.js";
import { icons } from "../../icons.js";
import { esc } from "../../shared/dom.js";
import { splitModelLabel } from "../../shared/format.js";
import { FALLBACK_THINKING_LEVELS, resolveThinkingCapabilities } from "../../shared/thinking.js";
import { type DashboardState, getEnabledModels, getFilteredModels } from "../state.js";
import { renderThinkingControls } from "./policy.js";

function renderModelRow(m: ModelInfo, s: DashboardState, busy: boolean): string {
	const { lang } = s;
	const caps = resolveThinkingCapabilities(s.allModels, m.key);
	const thinkingText =
		!caps.reasoning || (caps.levels.length === 1 && caps.levels[0] === "off")
			? t(lang, "models.noThinking")
			: caps.levels.map((l) => formatThinkingLevel(l, lang)).join(" · ");

	return `
		<div class="model-row ${m.enabled ? "" : "is-disabled"}">
			<div class="model-row-left">
				<label class="toggle-switch" title="${esc(t(lang, "models.toggleAria", { model: m.key }))}">
					<input type="checkbox" class="model-toggle-input" data-model-key="${esc(m.key)}" data-provider="${esc(m.provider)}" data-model-id="${esc(m.id)}" ${m.enabled ? "checked" : ""} ${busy ? "disabled" : ""} aria-label="${esc(t(lang, "models.toggleAria", { model: m.key }))}" />
					<span class="toggle-track"><span class="toggle-thumb"></span></span>
				</label>
				<div class="model-info">
					<div class="model-title-line">
						<span class="model-id mono truncate" title="${esc(m.id)}">${esc(m.id)}</span>
						${m.name && m.name !== m.id ? `<span class="model-name truncate" title="${esc(m.name)}">${esc(m.name)}</span>` : ""}
					</div>
					<div class="model-meta-line">
						${m.contextWindow ? `<span class="meta-chip num">${esc(formatCompactNumber(m.contextWindow))}</span>` : ""}
						${m.reasoning ? `<span class="meta-chip">${icons.sparkles()}<span>${esc(t(lang, "models.reasoningChip"))}</span></span>` : ""}
						<span class="meta-chip">${esc(thinkingText)}</span>
					</div>
				</div>
			</div>
			<div>
				${
					m.isDefault
						? `<span class="default-badge">${icons.star(true)}<span>${esc(t(lang, "models.defaultBadge"))}</span></span>`
						: `<button type="button" class="btn btn-xs set-default-row-btn" data-set-default-provider="${esc(m.provider)}" data-set-default-model="${esc(m.id)}" ${busy ? "disabled" : ""}>${icons.star(false)}<span>${esc(t(lang, "models.setDefaultBtn"))}</span></button>`
				}
			</div>
		</div>
	`;
}

export function renderModelsTab(s: DashboardState): string {
	const { lang, initialLoaded, allModels, enabledCount, totalCount, defaultModel, defaultSource, defaultThinkingLevel, draftDefaultModel, draftDefaultThinking, modelSearch, modelFilter, busyAction } = s;

	if (!initialLoaded && allModels.length === 0) {
		return `
			<section class="empty-state">
				<div class="empty-emblem">${icons.refresh(true)}</div>
				<h2 class="empty-title">${esc(t(lang, "empty.loadingTitle"))}</h2>
				<p class="empty-desc">${esc(t(lang, "empty.loadingDesc"))}</p>
			</section>
		`;
	}

	if (allModels.length === 0) {
		return `
			<section class="empty-state">
				<div class="empty-emblem">${icons.sliders()}</div>
				<h2 class="empty-title">${esc(t(lang, "models.emptyConfiguredTitle"))}</h2>
				<p class="empty-desc">${esc(t(lang, "models.emptyConfiguredDesc"))}</p>
			</section>
		`;
	}

	const enabledModels = getEnabledModels(s);
	const defaultOptions = [...enabledModels];
	if (enabledModels.length > 0 && draftDefaultModel && !defaultOptions.some((m) => m.key === draftDefaultModel)) {
		const parts = splitModelLabel(draftDefaultModel);
		defaultOptions.unshift({
			provider: parts.provider ?? "custom",
			id: parts.name,
			key: draftDefaultModel,
			name: parts.name,
			reasoning: true,
			supportedThinkingLevels: [...FALLBACK_THINKING_LEVELS],
			thinkingLevelsExact: false,
			enabled: true,
			isDefault: false,
		});
	}

	const isDefaultDirty =
		Boolean(enabledModels.length) &&
		(draftDefaultModel !== (defaultModel ?? "") || draftDefaultThinking !== defaultThinkingLevel);
	const busy = busyAction === "toggleModels" || busyAction === "saveDefault";

	const filtered = getFilteredModels(s);
	const disabledCount = Math.max(0, allModels.length - enabledCount);
	const canEnableAny = filtered.some((m) => !m.enabled);
	const canDisableAny = filtered.some((m) => m.enabled);

	const byProvider = new Map<string, ModelInfo[]>();
	for (const m of filtered) {
		const list = byProvider.get(m.provider);
		if (list) list.push(m);
		else byProvider.set(m.provider, [m]);
	}
	const providers = [...byProvider.keys()].sort();

	return `
		${
			enabledCount === 0
				? `<div class="warning-banner" role="alert">
					<div class="warning-banner-copy">
						${icons.alertCircle()}
						<span>${esc(t(lang, "controls.allDisabledWarning"))}</span>
					</div>
				</div>`
				: ""
		}

		<section class="surface-card">
			<div class="section-head">
				<h2 class="section-title">
					${icons.star(true)}
					<span>${esc(t(lang, "models.globalDefault"))}</span>
					${defaultSource === "fallback" ? `<span class="tag-badge">${esc(t(lang, "models.defaultFallbackBadge"))}</span>` : ""}
				</h2>
				<button type="button" id="save-default-btn" class="btn btn-sm ${isDefaultDirty ? "btn-primary" : ""}" ${!defaultOptions.length || busy ? "disabled" : ""}>
					${icons.star(isDefaultDirty)}
					<span>${esc(t(lang, busyAction === "saveDefault" ? "models.savingDefault" : isDefaultDirty ? "models.saveDefaultDirty" : "models.saveDefault"))}</span>
				</button>
			</div>
			<div class="default-grid">
				<div class="field-stack">
					<label class="field-label" for="default-model-select">${esc(t(lang, "controls.model"))}</label>
					<div class="select-wrap">
						<select id="default-model-select" ${!defaultOptions.length || busy ? "disabled" : ""}>
							${
								defaultOptions.length
									? defaultOptions
											.map((m) => {
												const ctxLabel = m.contextWindow ? ` · ${formatCompactNumber(m.contextWindow)}` : "";
												return `<option value="${esc(m.key)}" ${m.key === draftDefaultModel ? "selected" : ""}>${esc(m.key)}${esc(ctxLabel)}</option>`;
											})
											.join("")
									: `<option value="">${esc(t(lang, "controls.noEnabledModels"))}</option>`
							}
						</select>
						${icons.chevronDown()}
					</div>
				</div>
				${
					defaultOptions.length
						? renderThinkingControls({
								s,
								modelKey: draftDefaultModel,
								selectedThinking: draftDefaultThinking,
								segId: "default-thinking-seg",
								dataAttr: "data-default-thinking",
								disabled: busy,
							})
						: ""
				}
			</div>
		</section>

		<section class="surface-card">
			<div class="section-head">
				<h2 class="section-title">${icons.sliders()}<span>${esc(t(lang, "models.summaryTitle"))}</span></h2>
				<span class="meta-chip num">${esc(t(lang, "models.enabledCount", { enabled: enabledCount, total: totalCount }))}</span>
			</div>
			<div class="model-toolbar">
				<div class="model-search-wrap">
					${icons.search()}
					<input id="model-search-input" class="model-search-input" type="search" value="${esc(modelSearch)}" aria-label="${esc(t(lang, "models.searchAriaLabel"))}" placeholder="${esc(t(lang, "models.searchPlaceholder"))}" />
				</div>
				<div class="model-toolbar-row">
					<div class="segmented" role="group" aria-label="${esc(t(lang, "models.filterGroupAriaLabel"))}">
						<button type="button" id="filter-all-btn" class="seg-btn ${modelFilter === "all" ? "active" : ""}" aria-pressed="${modelFilter === "all"}">${esc(t(lang, "models.filterAll", { count: allModels.length }))}</button>
						<button type="button" id="filter-enabled-btn" class="seg-btn ${modelFilter === "enabled" ? "active" : ""}" aria-pressed="${modelFilter === "enabled"}">${esc(t(lang, "models.filterEnabled", { count: enabledCount }))}</button>
						<button type="button" id="filter-disabled-btn" class="seg-btn ${modelFilter === "disabled" ? "active" : ""}" aria-pressed="${modelFilter === "disabled"}">${esc(t(lang, "models.filterDisabled", { count: disabledCount }))}</button>
					</div>
					<div class="btn-group">
						<button type="button" id="bulk-enable-btn" class="btn btn-xs" ${!canEnableAny || busy ? "disabled" : ""}>${esc(t(lang, "models.enableAll"))}</button>
						<button type="button" id="bulk-disable-btn" class="btn btn-xs" ${!canDisableAny || busy ? "disabled" : ""}>${esc(t(lang, "models.disableAll"))}</button>
					</div>
				</div>
			</div>
		</section>

		${
			filtered.length === 0
				? `<section class="empty-state">
					<p class="empty-desc">${esc(t(lang, "models.noMatches"))}</p>
					<button type="button" id="clear-model-filter-btn" class="btn btn-sm">${esc(t(lang, "models.clearFilter"))}</button>
				</section>`
				: providers
						.map((provider) => {
							const list = byProvider.get(provider)!;
							const provEnabled = list.filter((m) => m.enabled).length;
							const provCanEnable = list.some((m) => !m.enabled);
							const provCanDisable = list.some((m) => m.enabled);
							return `
								<section class="surface-card">
									<div class="section-head">
										<div class="btn-group">
											<span class="mono" style="font-weight:600">${esc(provider)}</span>
											<span class="tab-count num">${esc(t(lang, "models.providerCount", { enabled: provEnabled, total: list.length }))}</span>
										</div>
										<div class="btn-group">
											<button type="button" class="btn btn-xs provider-enable-btn" data-provider="${esc(provider)}" ${!provCanEnable || busy ? "disabled" : ""}>${esc(t(lang, "models.enableAll"))}</button>
											<button type="button" class="btn btn-xs provider-disable-btn" data-provider="${esc(provider)}" ${!provCanDisable || busy ? "disabled" : ""}>${esc(t(lang, "models.disableAll"))}</button>
										</div>
									</div>
									<div class="model-list">
										${list.map((m) => renderModelRow(m, s, busy)).join("")}
									</div>
								</section>
							`;
						})
						.join("")
		}
	`;
}
