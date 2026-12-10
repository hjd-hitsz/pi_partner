import { formatRole, t } from "../../i18n.js";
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
			<div class="inline-drawer-desc num">
				<span>${esc(cursorText)}</span>
				${d.bridge?.cwd ? ` · <span class="mono">${esc(workspaceName(d.bridge.cwd))}</span>` : ""}
			</div>
			<details class="memory-details">
				<summary>
					<span class="disclosure-chevron">${icons.chevronRight()}</span>
					<span>${esc(t(lang, "memory.detailsSummary"))}</span>
				</summary>
				<div class="memory-kv-grid">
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
