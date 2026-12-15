import { formatRelativeTime, formatStatus, t } from "../../i18n.js";
import { icons } from "../../icons.js";
import { renderLangSwitch } from "../../shared/components.js";
import { esc } from "../../shared/dom.js";
import { sessionDisplayTitle, splitModelLabel, truncateInline, workspaceName } from "../../shared/format.js";
import type { DashboardState } from "../state.js";

function renderUpdateBadge(s: DashboardState): string {
	const { lang, installResult, updateInfo, installingUpdate, installError, updateDrawerOpen } = s;
	if (installResult?.upgraded || updateInfo?.pendingRestartVersion) {
		return `<button type="button" id="update-badge-btn" class="update-pill-btn is-ok" aria-expanded="${updateDrawerOpen}">${icons.check()}<span>${esc(t(lang, "update.restartBadge"))}</span></button>`;
	}
	if (installingUpdate) {
		return `<button type="button" id="update-badge-btn" class="update-pill-btn" aria-expanded="${updateDrawerOpen}">${icons.refresh(true)}<span>${esc(t(lang, "update.upgradingBadge"))}</span></button>`;
	}
	if (installError) {
		return `<button type="button" id="update-badge-btn" class="update-pill-btn is-err" aria-expanded="${updateDrawerOpen}">${icons.alertCircle()}<span>${esc(t(lang, "update.failedTitle"))}</span></button>`;
	}
	if (updateInfo?.hasUpdate && updateInfo.latestVersion) {
		return `<button type="button" id="update-badge-btn" class="update-pill-btn" aria-expanded="${updateDrawerOpen}"><span>${esc(t(lang, "update.badgeAvailable", { version: updateInfo.latestVersion }))}</span></button>`;
	}
	return "";
}

export function renderTopbarInner(s: DashboardState): string {
	const { lang, activeRun, runningVersion, sessionsPopoverOpen, moreMenuOpen, checkingUpdate, installingUpdate, busyAction, selectedCid } = s;
	const currentSession = s.sessions.find((item) => item.conversationId === selectedCid);
	const sessionBtnLabel = currentSession ? sessionDisplayTitle(currentSession) : t(lang, "topbar.sessionsTrigger");

	return `
		${activeRun?.status === "running" ? `<div class="topbar-running-line" aria-hidden="true"></div>` : ""}
		<div class="topbar-inner">
			<div class="topbar-left">
				<div class="brand-inline">
					${icons.brandMark(20)}
					<h1 class="brand-name">${esc(t(lang, "brand.name"))}</h1>
					<span class="version-pill mono">v${esc(runningVersion)}</span>
				</div>
				${renderUpdateBadge(s)}
				<button type="button" id="sessions-trigger-btn" class="sessions-trigger" title="${esc(sessionBtnLabel)}" aria-expanded="${sessionsPopoverOpen}">
					${icons.layers()}
					<span class="truncate">${esc(sessionBtnLabel)}</span>
					${icons.chevronDown()}
				</button>
			</div>
			<div class="topbar-right">
				${renderLangSwitch(lang, { enId: "lang-en-btn", zhId: "lang-zh-btn" })}
				<button type="button" id="refresh-btn" class="btn btn-icon btn-sm" ${busyAction === "refresh" ? "disabled" : ""} title="${esc(t(lang, "controls.refresh"))}" aria-label="${esc(t(lang, busyAction === "refresh" ? "controls.refreshing" : "controls.refresh"))}">
					${icons.refresh(busyAction === "refresh")}
				</button>
				<div class="more-wrap">
					<button type="button" id="more-menu-btn" class="btn btn-icon btn-sm" aria-haspopup="menu" aria-expanded="${moreMenuOpen}" title="${esc(t(lang, "controls.moreActions"))}" aria-label="${esc(t(lang, "controls.moreActions"))}">
						${icons.moreHorizontal()}
					</button>
					${
						moreMenuOpen
							? `<div class="overflow-menu" role="menu">
								<button type="button" id="menu-check-update-btn" class="menu-item" role="menuitem" ${checkingUpdate || installingUpdate ? "disabled" : ""}>
									${checkingUpdate ? icons.refresh(true) : icons.download()}
									<span>${esc(t(lang, checkingUpdate ? "update.checking" : "update.check"))}</span>
								</button>
								<button type="button" id="menu-compact-btn" class="menu-item" role="menuitem" ${!selectedCid || busyAction === "compact" ? "disabled" : ""}>
									${icons.compact()}
									<span>${esc(t(lang, busyAction === "compact" ? "controls.compacting" : "controls.compact"))}</span>
								</button>
								<div class="menu-divider"></div>
								<button type="button" id="menu-reset-btn" class="menu-item is-danger" role="menuitem" ${!selectedCid || busyAction === "reset" ? "disabled" : ""}>
									${icons.reset()}
									<span>${esc(t(lang, busyAction === "reset" ? "controls.resetting" : "controls.reset"))}</span>
								</button>
							</div>`
							: ""
					}
				</div>
			</div>
		</div>
	`;
}

export function renderTopbar(s: DashboardState): string {
	return `<header class="topbar">${renderTopbarInner(s)}</header>`;
}

function renderSessionListItems(s: DashboardState, buttonClassPrefix: string): string {
	if (!s.sessions.length) {
		return `<div class="empty-desc" style="padding:10px 6px">${esc(t(s.lang, "sessions.empty"))}</div>`;
	}
	return s.sessions
		.map((item) => {
			const isCurrent = item.conversationId === s.selectedCid;
			const modelShort = splitModelLabel(item.model ?? "").name;
			const stepLabel = item.lastSyncedStepIndex >= 0 ? `#${item.lastSyncedStepIndex}` : "#0";
			const hasTitle = Boolean(item.title?.trim());
			const displayTitle = sessionDisplayTitle(item);
			const wsLabel = workspaceName(item.cwd);
			const subMetaHtml = hasTitle
				? `<span class="session-nav-ws">${icons.folder()}<span class="truncate">${esc(wsLabel)}</span></span>`
				: `<span class="session-nav-model mono truncate">${esc(modelShort)}</span><span class="session-nav-step mono">${esc(stepLabel)}</span>`;
			const statusBadgeHtml = item.lastRunStatus
				? `<span class="session-nav-status is-${esc(item.lastRunStatus)}"><span class="status-dot" aria-hidden="true"></span><span>${esc(formatStatus(item.lastRunStatus, s.lang))}</span></span>`
				: "";
			const tooltip = [displayTitle, item.cwd || wsLabel, `${modelShort} (${stepLabel})`].filter(Boolean).join("\n");
			return `
				<button type="button" class="session-nav-item ${buttonClassPrefix} ${isCurrent ? "is-active" : ""}" data-session-id="${esc(item.conversationId)}" title="${esc(tooltip)}" ${isCurrent ? 'aria-current="true"' : ""}>
					<div class="session-nav-top">
						<span class="session-nav-title">${esc(displayTitle)}</span>
					</div>
					<div class="session-nav-meta">
						<span class="session-nav-sub">
							${subMetaHtml}
							${statusBadgeHtml}
						</span>
						<span class="session-nav-time num">${esc(formatRelativeTime(item.updatedAt, s.lang))}</span>
					</div>
				</button>
			`;
		})
		.join("");
}

export function renderSidebarInner(s: DashboardState): string {
	return `
		<div class="sidebar-head">
			<span>${esc(t(s.lang, "sessions.title"))}</span>
			<span class="tab-count num">${s.sessions.length}</span>
		</div>
		<div class="session-nav-list">
			${renderSessionListItems(s, "sidebar-session-btn")}
		</div>
	`;
}

export function renderSidebar(s: DashboardState): string {
	return `
		<aside class="sidebar" aria-label="${esc(t(s.lang, "sessions.title"))}">
			${renderSidebarInner(s)}
		</aside>
	`;
}

export function renderSessionsPopover(s: DashboardState): string {
	if (!s.sessionsPopoverOpen) return "";
	return `
		<section class="sessions-popover" aria-label="${esc(t(s.lang, "sessions.title"))}">
			<div class="sessions-popover-head">
				<span>${esc(t(s.lang, "sessions.title"))}</span>
				<button type="button" id="close-sessions-popover-btn" class="btn btn-xs btn-icon" aria-label="${esc(t(s.lang, "update.dismiss"))}">${icons.x()}</button>
			</div>
			<div class="session-nav-list">
				${renderSessionListItems(s, "popover-session-btn")}
			</div>
		</section>
	`;
}

export function renderUpdateDrawer(s: DashboardState): string {
	const {
		lang,
		installResult,
		updateInfo,
		installingUpdate,
		installProgressMessage,
		installError,
		updateDrawerOpen,
		updateNoticeVisible,
		runningVersion,
		activeRun,
	} = s;

	if (installResult?.upgraded || updateInfo?.pendingRestartVersion) {
		const targetVer = installResult?.installedVersion ?? updateInfo?.pendingRestartVersion ?? "";
		return `
			<section class="inline-drawer is-ok" role="status">
				<div class="inline-drawer-head">
					<div class="inline-drawer-title">
						${icons.check()}
						<span>${esc(t(lang, "update.upgradedTitle", { version: targetVer }))}</span>
						${installResult?.method ? `<span class="meta-chip mono">${esc(installResult.method)}</span>` : ""}
					</div>
					<span class="status-pill completed"><span class="status-dot"></span><span>${esc(t(lang, "update.restartBadge"))}</span></span>
				</div>
				<div class="inline-drawer-desc">${esc(t(lang, "update.restartHint"))}</div>
			</section>
		`;
	}

	if (installingUpdate) {
		const targetVer = updateInfo?.latestVersion ?? "";
		return `
			<section class="inline-drawer is-info" role="status">
				<div class="inline-drawer-head">
					<div class="inline-drawer-title">${icons.refresh(true)}<span>${esc(t(lang, "update.upgradingTitle", { version: targetVer }))}</span></div>
					<span class="status-pill running"><span class="status-dot"></span><span>${esc(t(lang, "update.upgradingBadge"))}</span></span>
				</div>
				<div class="inline-drawer-desc">${esc(installProgressMessage || t(lang, "update.upgradingDesc"))}</div>
			</section>
		`;
	}

	if (installError) {
		return `
			<section class="inline-drawer is-error" role="alert">
				<div class="inline-drawer-head">
					<div class="inline-drawer-title">${icons.alertCircle()}<span>${esc(t(lang, "update.failedTitle"))}</span></div>
					<button type="button" id="dismiss-update-btn" class="btn btn-xs btn-icon" aria-label="${esc(t(lang, "update.dismiss"))}">${icons.x()}</button>
				</div>
				<div class="inline-drawer-desc">${esc(installError)}</div>
				<div class="inline-drawer-actions">
					<button type="button" id="retry-upgrade-btn" class="btn btn-sm btn-primary">${icons.download()}<span>${esc(t(lang, "update.retry"))}</span></button>
					<button type="button" id="dismiss-update-btn-2" class="btn btn-sm">${esc(t(lang, "update.dismiss"))}</button>
				</div>
			</section>
		`;
	}

	if (!updateDrawerOpen && !updateNoticeVisible) return "";

	if (updateInfo?.hasUpdate) {
		const busy = activeRun?.status === "running";
		const latest = updateInfo.latestVersion ?? "";
		return `
			<section class="inline-drawer is-info" role="status">
				<div class="inline-drawer-head">
					<div class="inline-drawer-title">
						${icons.sparkles()}
						<span>${esc(t(lang, "update.availableTitle", { current: updateInfo.currentVersion, latest }))}</span>
					</div>
					<div class="btn-group">
						${
							updateInfo.releaseUrl
								? `<button type="button" id="release-link-btn" class="btn btn-xs">${icons.externalLink()}<span>${esc(t(lang, "update.releaseLink"))}</span></button>`
								: ""
						}
						<button type="button" id="dismiss-update-btn" class="btn btn-xs btn-icon" aria-label="${esc(t(lang, "update.dismiss"))}">${icons.x()}</button>
					</div>
				</div>
				${
					updateInfo.releaseNotes
						? `<details class="files-disclosure"><summary><span class="disclosure-chevron">${icons.chevronRight()}</span><span>${esc(t(lang, "update.releaseNotes"))}</span></summary><pre class="step-io-pre" style="margin-top:6px">${esc(updateInfo.releaseNotes)}</pre></details>`
						: ""
				}
				${
					updateInfo.canAutoInstall
						? `<div class="inline-drawer-actions">
							<button type="button" id="upgrade-now-btn" class="btn btn-sm btn-primary" ${busy ? "disabled" : ""}>
								${icons.download()}
								<span>${esc(t(lang, "update.upgradeBtn", { version: latest }))}</span>
							</button>
							${busy ? `<span class="inline-drawer-desc">${esc(t(lang, "update.busyHint"))}</span>` : ""}
						</div>`
						: `<div class="inline-drawer-desc">${esc(updateInfo.cannotInstallReason ?? t(lang, "update.unavailable"))}</div>`
				}
			</section>
		`;
	}

	if (updateNoticeVisible) {
		if (updateInfo?.error) {
			return `
				<section class="inline-drawer is-error" role="alert">
					<div class="inline-drawer-head">
						<div class="inline-drawer-title">${icons.alertCircle()}<span>${esc(updateInfo.error)}</span></div>
						<button type="button" id="dismiss-update-btn" class="btn btn-xs btn-icon" aria-label="${esc(t(lang, "update.dismiss"))}">${icons.x()}</button>
					</div>
				</section>
			`;
		}
		const msg = updateInfo?.latestVersion
			? t(lang, "update.upToDate", { current: runningVersion, latest: updateInfo.latestVersion })
			: t(lang, "update.noReleases", { current: runningVersion });
		return `
			<section class="inline-drawer" role="status">
				<div class="inline-drawer-head">
					<div class="inline-drawer-desc">${esc(msg)}</div>
					<button type="button" id="dismiss-update-btn" class="btn btn-xs btn-icon" aria-label="${esc(t(lang, "update.dismiss"))}">${icons.x()}</button>
				</div>
			</section>
		`;
	}

	return "";
}

export function renderResetConfirmBar(s: DashboardState): string {
	if (!s.confirmReset) return "";
	const currentSession = s.sessions.find((item) => item.conversationId === s.selectedCid);
	const sessionLabel = currentSession
		? truncateInline(sessionDisplayTitle(currentSession), 48)
		: s.selectedCid?.slice(0, 8) || "—";
	return `
		<section id="reset-confirm-bar" class="inline-drawer is-error" role="alert">
			<div class="inline-drawer-head">
				<div class="inline-drawer-title">
					${icons.alertCircle()}
					<span>${esc(t(s.lang, "controls.resetConfirmTitle", { session: sessionLabel }))}</span>
				</div>
			</div>
			<div class="inline-drawer-desc">${esc(t(s.lang, "controls.resetConfirmDesc"))}</div>
			<div class="inline-drawer-actions">
				<button type="button" id="cancel-reset-btn" class="btn btn-sm">${esc(t(s.lang, "controls.cancel"))}</button>
				<button type="button" id="confirm-reset-btn" class="btn btn-sm btn-danger" ${s.busyAction === "reset" ? "disabled" : ""}>${esc(t(s.lang, s.busyAction === "reset" ? "controls.resetting" : "controls.confirmReset"))}</button>
			</div>
		</section>
	`;
}
