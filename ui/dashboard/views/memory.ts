import type { SkillAuditItem, SkillDecisionReason, SkillSourceTier, SkillsSnapshot } from "../../../src/types.js";
import { formatRole, type Lang, t } from "../../i18n.js";
import { icons } from "../../icons.js";
import { esc } from "../../shared/dom.js";
import { workspaceName } from "../../shared/format.js";
import type { DashboardState } from "../state.js";

function renderMessageCards(items: Array<{ role: string; summary: string }>, s: DashboardState): string {
	return `
		<div class="msg-stack">
			${items
				.map(
					(m) => `<div class="msg-card">
						<div class="msg-card-head"><span class="msg-role">${esc(formatRole(m.role, s.lang))}</span></div>
						<div class="msg-preview">${esc(m.summary)}</div>
					</div>`,
				)
				.join("")}
		</div>
	`;
}

function formatSkillTier(tier: SkillSourceTier, lang: Lang): string {
	switch (tier) {
		case "workspace-dir":
			return t(lang, "memory.skillsTier.workspace-dir");
		case "workspace-plugin":
			return t(lang, "memory.skillsTier.workspace-plugin");
		case "workspace-config":
			return t(lang, "memory.skillsTier.workspace-config");
		case "global-dir":
			return t(lang, "memory.skillsTier.global-dir");
		case "global-plugin":
			return t(lang, "memory.skillsTier.global-plugin");
		case "global-config":
			return t(lang, "memory.skillsTier.global-config");
	}
}

function formatSkillReason(reason: SkillDecisionReason, lang: Lang): string {
	switch (reason) {
		case "frontmatter-exclude":
			return t(lang, "memory.skillsReason.frontmatter-exclude");
		case "disable-model-invocation":
			return t(lang, "memory.skillsReason.disable-model-invocation");
		case "self-plugin":
			return t(lang, "memory.skillsReason.self-plugin");
		case "builtin-host-skill":
			return t(lang, "memory.skillsReason.builtin-host-skill");
		case "plugin-disabled":
			return t(lang, "memory.skillsReason.plugin-disabled");
		case "plugin-requires-mcp":
			return t(lang, "memory.skillsReason.plugin-requires-mcp");
		case "host-tool-dependency":
			return t(lang, "memory.skillsReason.host-tool-dependency");
		case "duplicate-shadowed":
			return t(lang, "memory.skillsReason.duplicate-shadowed");
		default:
			return reason;
	}
}

function renderExcludedSkillRow(item: SkillAuditItem, lang: Lang): string {
	const signals = item.matchedSignals.length > 0 ? `<span class="skills-excluded-signals mono">${esc(item.matchedSignals.join(", "))}</span>` : "";
	const tip = item.shadowedBy ? `${item.filePath}\n(${item.shadowedBy})` : item.filePath;
	return `
		<div class="skills-excluded-row" title="${esc(tip)}">
			<span class="mono">${esc(item.name)}</span>
			<span class="skills-excluded-meta">
				${signals}
				<span class="tag-badge">${esc(formatSkillReason(item.reason, lang))}</span>
			</span>
		</div>
	`;
}

function renderSyncedSkillsSection(skills: SkillsSnapshot, lang: Lang): string {
	return `
		<section class="surface-card">
			<div class="section-head">
				<h2 class="section-title">${icons.sparkles()}<span>${esc(t(lang, "memory.skillsTitle"))}</span></h2>
				<span class="tab-count num">${skills.loadedCount}/${skills.totalCount}</span>
			</div>
			${
				skills.totalCount === 0
					? `<div class="inline-drawer-desc">${esc(t(lang, "memory.skillsEmpty"))}</div>`
					: `${
							skills.loaded.length > 0
								? `<div class="skills-chip-list">
									${skills.loaded
										.map((item) => {
											const tip = item.description ? `${item.description}\n${item.filePath}` : item.filePath;
											return `<span class="skill-chip" title="${esc(tip)}"><span class="mono">${esc(item.name)}</span><span class="skill-chip-tier">${esc(formatSkillTier(item.tier, lang))}</span></span>`;
										})
										.join("")}
								</div>`
								: `<div class="inline-drawer-desc">${esc(t(lang, "memory.skillsNoneLoaded"))}</div>`
						}
						${
							skills.excluded.length > 0
								? `<details class="memory-details">
									<summary>
										<span class="disclosure-chevron">${icons.chevronRight()}</span>
										<span>${esc(t(lang, "memory.skillsExcludedSummary", { count: skills.excluded.length }))}</span>
									</summary>
									<div class="skills-excluded-list">
										${skills.excluded.map((item) => renderExcludedSkillRow(item, lang)).join("")}
									</div>
								</details>`
								: ""
						}`
			}
		</section>
	`;
}

export function renderBranchesList(s: DashboardState): string {
	const { lang, branches, activeBranchId, busyAction } = s;
	if (!branches.length) return "";
	const busy = busyAction === "switchBranch" || busyAction === "deleteBranch" || busyAction === "fork";

	return branches
		.map((b) => {
			const isActive = Boolean(b.isActive ?? b.branchId === activeBranchId);
			const isMain = b.branchId === "main";
			const displayLabel = isMain ? t(lang, "memory.branchMain") : b.label;
			return `
				<div class="branch-row ${isActive ? "is-active" : ""}">
					<div class="branch-row-main">
						<div class="branch-row-title">
							${icons.gitBranch()}
							<span class="branch-name truncate">${esc(displayLabel)}</span>
							${!isMain ? `<span class="tag-badge mono">${esc(b.branchId)}</span>` : ""}
							${isActive ? `<span class="tag-badge is-ok">${esc(t(lang, "memory.branchActive"))}</span>` : ""}
							${b.isRunning ? `<span class="tab-dot" aria-hidden="true"></span>` : ""}
						</div>
						<div class="branch-row-meta num">
							${b.parentBranchId ? `<span>${esc(t(lang, "memory.branchParent", { parent: b.parentBranchId }))}</span>` : ""}
							${typeof b.messageCount === "number" ? `<span>${b.messageCount} msgs</span>` : ""}
						</div>
					</div>
					<div class="btn-group">
						${
							!isActive
								? `<button type="button" class="btn btn-xs" data-switch-branch-id="${esc(b.branchId)}" ${busy ? "disabled" : ""}>
									<span>${esc(t(lang, "memory.branchSwitch"))}</span>
								</button>`
								: ""
						}
						${
							!isMain
								? `<button type="button" class="btn btn-xs btn-ghost" data-delete-branch-id="${esc(b.branchId)}" ${busy || b.isRunning ? "disabled" : ""} aria-label="${esc(t(lang, "memory.branchDelete"))}">
									${icons.trash()}
								</button>`
								: ""
						}
					</div>
				</div>
			`;
		})
		.join("");
}

export function renderMemoryTab(s: DashboardState): string {
	const { lang, inspectData } = s;

	if (!inspectData) {
		return `
			<section class="empty-state">
				<div class="empty-emblem">${icons.refresh(true)}</div>
				<p class="empty-desc">${esc(t(lang, "memory.loading"))}</p>
			</section>
		`;
	}

	const d = inspectData;
	const stats = d.pendingDeltaStats;
	const hasPending = d.pendingPreview.length > 0;
	const cursorText =
		d.cursor.lastSyncedStepIndex >= 0
			? t(lang, "memory.stepRange", { n: d.cursor.lastSyncedStepIndex })
			: t(lang, "memory.uninitialized");

	return `
		<section class="memory-bridge">
			<div class="memory-flow">
				<div class="memory-nodes">
					<span class="memory-node">${icons.activity()}<span>${esc(t(lang, "memory.sourceThread"))}</span></span>
					${icons.arrowRight()}
					<span class="memory-node">${icons.layers()}<span>${esc(t(lang, "memory.targetSession"))}</span></span>
				</div>
				<span class="tag-badge ${hasPending ? "is-warn" : "is-ok"}">
					${esc(hasPending ? t(lang, "memory.statusPending", { count: d.pendingPreview.length }) : t(lang, "memory.statusSynced"))}
				</span>
			</div>
			<div class="memory-summary-meta num">
				<span>${esc(cursorText)}</span>
				${d.bridge?.cwd ? `<span class="meta-chip mono">${icons.folder()}<span>${esc(workspaceName(d.bridge.cwd))}</span></span>` : ""}
			</div>
			<details class="memory-details">
				<summary>
					<span class="disclosure-chevron">${icons.chevronRight()}</span>
					<span>${esc(t(lang, "memory.detailsSummary"))}</span>
				</summary>
				<div class="memory-kv-grid">
					${
						d.title
							? `<div class="memory-kv"><div class="memory-kv-label">${esc(t(lang, "memory.sessionTitle"))}</div><div class="memory-kv-val">${esc(d.title)}</div></div>`
							: ""
					}
					${
						d.bridge?.cwd
							? `<div class="memory-kv"><div class="memory-kv-label">${esc(t(lang, "memory.workspace"))}</div><div class="memory-kv-val mono">${esc(d.bridge.cwd)}</div></div>`
							: ""
					}
					${
						d.bridge?.transcriptPath
							? `<div class="memory-kv"><div class="memory-kv-label">${esc(t(lang, "memory.sessionFile"))}</div><div class="memory-kv-val mono">${esc(d.bridge.transcriptPath)}</div></div>`
							: ""
					}
					<div class="memory-kv"><div class="memory-kv-label">${esc(t(lang, "memory.syncCursor"))}</div><div class="memory-kv-val num">#${d.cursor.lastSyncedStepIndex}</div></div>
					<div class="memory-kv"><div class="memory-kv-label">${esc(t(lang, "memory.rawMessages"))}</div><div class="memory-kv-val num">${stats.syncedSteps}</div></div>
					<div class="memory-kv"><div class="memory-kv-label">${esc(t(lang, "memory.mappedTools"))}</div><div class="memory-kv-val num">${stats.mappedToolCalls}</div></div>
					<div class="memory-kv"><div class="memory-kv-label">${esc(t(lang, "memory.artifacts"))}</div><div class="memory-kv-val num">${stats.syncedArtifacts}</div></div>
					<div class="memory-kv"><div class="memory-kv-label">${esc(t(lang, "memory.skippedEcho"))}</div><div class="memory-kv-val num">${stats.skippedEchoCalls}</div></div>
					<div class="memory-kv"><div class="memory-kv-label">${esc(t(lang, "memory.queuedCount"))}</div><div class="memory-kv-val num">${d.pendingPreview.length}</div></div>
					<div class="memory-kv"><div class="memory-kv-label">${esc(t(lang, "memory.savedCount"))}</div><div class="memory-kv-val num">${d.persistedMessageCount}</div></div>
				</div>
			</details>
		</section>

		${d.skills ? renderSyncedSkillsSection(d.skills, lang) : ""}

		<section class="surface-card">
			<div class="section-head">
				<h2 class="section-title">${icons.activity()}<span>${esc(t(lang, "memory.queuedTitle"))}</span></h2>
				<span class="tab-count num">${d.pendingPreview.length}</span>
			</div>
			${hasPending ? renderMessageCards(d.pendingPreview, s) : `<div class="inline-drawer-desc">${esc(t(lang, "memory.queuedEmpty"))}</div>`}
		</section>

		<section class="surface-card">
			<div class="section-head">
				<h2 class="section-title">${icons.fileText()}<span>${esc(t(lang, "memory.persistedTitle"))}</span></h2>
				<span class="tab-count num">${d.persistedPreview.length}/${d.persistedMessageCount}</span>
			</div>
			${d.persistedPreview.length ? renderMessageCards(d.persistedPreview, s) : `<div class="inline-drawer-desc">${esc(t(lang, "memory.persistedEmpty"))}</div>`}
		</section>
	`;
}
