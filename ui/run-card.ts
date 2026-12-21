import { App } from "@modelcontextprotocol/ext-apps";
import type { FileDiffItem, OutputPage, RunState } from "../src/types.js";
import { applyDocumentLang, formatDuration, formatThinkingLevel, getInitialLang, t, type Lang } from "./i18n.js";
import { icons } from "./icons.js";
import {
	renderErrorPanel,
	renderExecutionTimelineNodes,
	renderLangSwitch,
	renderLivePhaseChip,
	renderOutputPanel,
	renderStatusPill,
	renderTaskPanel,
	renderTelemetryBlock,
	renderTimelineBadges,
	tickLiveIndicators,
} from "./shared/components.js";
import {
	applyHostTheme,
	captureFocusSnapshot,
	captureStreamScrolls,
	copyToClipboard,
	esc,
	extractToolError,
	restoreFocusSnapshot,
	restoreStreamScrolls,
} from "./shared/dom.js";
import { splitModelLabel } from "./shared/format.js";
import { bindImeInput, createImeGuard } from "./shared/ime.js";
import { createLanguageSyncController } from "./shared/lang-sync.js";

declare const __PI_PARTNER_VERSION__: string;

const LIVE_POLL_INTERVAL_MS = 800;

const root = document.getElementById("app")!;
const app = new App({ name: "pi-partner-card", version: __PI_PARTNER_VERSION__ });
const steerIme = createImeGuard();

let lang: Lang = getInitialLang();
let currentRun: RunState | undefined;
let polling = false;
let timer: number | undefined;
let pendingConversationId: string | undefined;
let hasFinalResult = false;

let steerDraft = "";
let traceListOpen: boolean | undefined;
let filesListOpen = false;
const openToolIds = new Set<string>();
const openThinkingIds = new Set<string>();
const closedThinkingIds = new Set<string>();
const openDiffFiles = new Set<string>();
const diffCache: Record<string, Record<string, FileDiffItem>> = {};
const loadingDiffFiles = new Set<string>();
const fullOutputByRun: Record<string, string> = {};
let loadingFullOutputRunId: string | null = null;
let busyAction: "steer" | "abort" | null = null;
let cardError: string | null = null;
let copiedKey: string | null = null;
let copiedTimer: number | undefined;

let shellMounted = false;
let cardBodyEl!: HTMLElement;
let steerFormEl!: HTMLFormElement;
let steerInputEl!: HTMLInputElement;
let steerSubmitBtnEl!: HTMLButtonElement;
let abortBtnEl!: HTMLButtonElement;
let lastSteerSubmitKey = "";
let lastAbortKey = "";
let lastCardBodyHtml = "";

const langSync = createLanguageSyncController({
	client: app,
	getLang: () => lang,
	setLocalLang: (next) => {
		lang = next;
		render();
	},
});

async function handleCopy(text: string, key: string) {
	if (!(await copyToClipboard(text))) return;
	copiedKey = key;
	if (copiedTimer !== undefined) window.clearTimeout(copiedTimer);
	copiedTimer = window.setTimeout(() => {
		copiedKey = null;
		render();
	}, 1600);
	render();
}

function setLanguage(next: Lang) {
	langSync.selectLanguage(next);
}

async function toggleCardFileDiff(runId: string, filePath: string) {
	if (!runId || !filePath) return;
	if (openDiffFiles.has(filePath)) {
		openDiffFiles.delete(filePath);
		render();
		return;
	}
	openDiffFiles.add(filePath);
	const existing = diffCache[runId]?.[filePath] ?? currentRun?.diffSummary?.files.find((f) => f.path === filePath);
	if (existing && (existing.patch || existing.binary || existing.status === "D")) {
		render();
		return;
	}
	const key = `${runId}:${filePath}`;
	loadingDiffFiles.add(key);
	render();
	try {
		const res = await app.callServerTool({
			name: "status",
			arguments: { conversationId: currentRun?.conversationId, runId, diffFile: filePath },
		});
		const sc = res.structuredContent as RunState | undefined;
		const fetched = sc?.diffSummary?.files.find((f) => f.path === filePath);
		if (fetched) {
			diffCache[runId] ??= {};
			diffCache[runId][filePath] = fetched;
		}
	} catch (err) {
		cardError = t(lang, "toast.error", { message: err instanceof Error ? err.message : String(err) });
	} finally {
		loadingDiffFiles.delete(key);
		render();
	}
}

async function loadCardFullOutput(runId: string) {
	if (!runId || loadingFullOutputRunId === runId) return;
	loadingFullOutputRunId = runId;
	render();
	try {
		let offset = 0;
		let assembled = "";
		for (let i = 0; i < 200; i++) {
			const res = await app.callServerTool({
				name: "status",
				arguments: { conversationId: currentRun?.conversationId, runId, offset, limit: 12000 },
			});
			const errMsg = extractToolError(res);
			if (errMsg) throw new Error(errMsg);
			const sc = res.structuredContent as (RunState & { outputPage?: OutputPage }) | undefined;
			const page = sc?.outputPage;
			if (!page) {
				if (sc?.outputText && assembled.length === 0) assembled = sc.outputText;
				break;
			}
			assembled += page.chunk;
			if (!page.hasMore || page.nextOffset <= offset) break;
			offset = page.nextOffset;
		}
		fullOutputByRun[runId] = assembled;
	} catch (err) {
		cardError = t(lang, "toast.error", { message: err instanceof Error ? err.message : String(err) });
	} finally {
		loadingFullOutputRunId = null;
		render();
	}
}

async function submitSteer() {
	const msg = steerDraft.trim();
	if (!msg || !currentRun) return;
	cardError = null;
	busyAction = "steer";
	render();
	try {
		const res = await app.callServerTool({
			name: "steer",
			arguments: {
				conversationId: currentRun.conversationId,
				runId: currentRun.runId,
				message: msg,
				delivery: "steer",
			},
		});
		const errMsg = extractToolError(res);
		if (errMsg) throw new Error(errMsg);
		steerDraft = "";
	} catch (err) {
		cardError = t(lang, "toast.error", { message: err instanceof Error ? err.message : String(err) });
	} finally {
		busyAction = null;
		render();
	}
}

async function triggerAbort() {
	if (!currentRun) return;
	cardError = null;
	busyAction = "abort";
	render();
	try {
		const res = await app.callServerTool({
			name: "abort",
			arguments: { conversationId: currentRun.conversationId, runId: currentRun.runId },
		});
		const errMsg = extractToolError(res);
		if (errMsg) throw new Error(errMsg);
		await pollOnce();
	} catch (err) {
		cardError = t(lang, "toast.error", { message: err instanceof Error ? err.message : String(err) });
	} finally {
		busyAction = null;
		render();
	}
}

function mountShell() {
	if (shellMounted) return;
	shellMounted = true;

	root.innerHTML = `
		<div class="card-shell">
			<div id="card-body" class="card-body-stack"></div>
			<form id="steer-form" class="composer-form-row" hidden>
				<input id="steer-input" class="composer-input" type="text" />
				<button type="submit" id="card-steer-submit" class="btn btn-primary btn-sm"></button>
				<button type="button" id="abort-btn" class="btn btn-danger btn-sm"></button>
			</form>
		</div>
	`;

	cardBodyEl = document.getElementById("card-body")!;
	steerFormEl = document.getElementById("steer-form") as HTMLFormElement;
	steerInputEl = document.getElementById("steer-input") as HTMLInputElement;
	steerSubmitBtnEl = document.getElementById("card-steer-submit") as HTMLButtonElement;
	abortBtnEl = document.getElementById("abort-btn") as HTMLButtonElement;

	steerSubmitBtnEl.addEventListener("pointerdown", () => steerIme.onPointerSubmitIntent());
	steerSubmitBtnEl.addEventListener("mousedown", () => steerIme.onPointerSubmitIntent());

	bindImeInput({
		input: steerInputEl,
		guard: steerIme,
		onValueChange: (val) => {
			steerDraft = val;
		},
	});

	steerFormEl.addEventListener("submit", (e) => {
		e.preventDefault();
		if (steerIme.shouldBlockFormSubmit() || busyAction === "steer") return;
		steerDraft = steerInputEl.value;
		void submitSteer();
	});

	abortBtnEl.addEventListener("click", () => {
		void triggerAbort();
	});
}

function bindCardBodyEvents(r?: RunState) {
	const enBtn = document.getElementById("card-lang-en");
	const zhBtn = document.getElementById("card-lang-zh");
	if (enBtn) enBtn.onclick = () => setLanguage("en");
	if (zhBtn) zhBtn.onclick = () => setLanguage("zh");
	if (!r) return;

	const filesDisclosure = document.getElementById("card-files-disclosure") as HTMLDetailsElement | null;
	if (filesDisclosure) {
		filesDisclosure.ontoggle = () => {
			filesListOpen = filesDisclosure.open;
		};
	}

	document.querySelectorAll<HTMLButtonElement>("[data-diff-run-id][data-diff-path]").forEach((btn) => {
		btn.onclick = () => {
			const rid = btn.dataset.diffRunId;
			const filePath = btn.dataset.diffPath;
			if (rid && filePath) void toggleCardFileDiff(rid, filePath);
		};
	});

	const loadFullBtn = document.getElementById("card-load-full-btn");
	if (loadFullBtn) {
		loadFullBtn.onclick = () => void loadCardFullOutput(r.runId);
	}

	const traceDetails = document.getElementById("card-trace-details") as HTMLDetailsElement | null;
	if (traceDetails) {
		traceDetails.ontoggle = () => {
			traceListOpen = traceDetails.open;
		};
	}

	document.querySelectorAll<HTMLDetailsElement>(".step-card[data-tool-id]").forEach((el) => {
		el.ontoggle = () => {
			const id = el.dataset.toolId;
			if (!id) return;
			if (el.open) openToolIds.add(id);
			else openToolIds.delete(id);
		};
	});

	document.querySelectorAll<HTMLDetailsElement>(".thinking-card[data-thinking-id]").forEach((el) => {
		el.ontoggle = () => {
			const id = el.dataset.thinkingId;
			if (!id) return;
			const isStreaming = el.dataset.thinkingStatus === "streaming";
			if (isStreaming) {
				if (el.open) {
					closedThinkingIds.delete(id);
					openThinkingIds.add(id);
				} else {
					closedThinkingIds.add(id);
					openThinkingIds.delete(id);
				}
			} else if (el.open) {
				openThinkingIds.add(id);
			} else {
				openThinkingIds.delete(id);
			}
		};
	});

	document.querySelectorAll<HTMLButtonElement>("[data-copy-thinking-id]").forEach((btn) => {
		btn.onclick = () => {
			const id = btn.dataset.copyThinkingId;
			if (!id || !currentRun?.thinkingTrace) return;
			const found = currentRun.thinkingTrace.find((item) => item.id === id);
			if (found?.text) void handleCopy(found.text, `thinking:${id}`);
		};
	});

	const copyTaskBtn = document.getElementById("card-copy-task-btn");
	if (copyTaskBtn && r.task) {
		copyTaskBtn.onclick = () => void handleCopy(r.task, "task");
	}

	const copyBtn = document.getElementById("card-copy-btn");
	if (copyBtn) {
		copyBtn.onclick = () => {
			if (!currentRun) return;
			const outText = fullOutputByRun[currentRun.runId] ?? currentRun.outputText;
			if (outText) void handleCopy(outText, "output");
		};
	}
}

function syncSteerForm() {
	const showForm = Boolean(currentRun && currentRun.status === "running");
	steerFormEl.hidden = !showForm;
	if (!showForm) return;

	const inputAria = t(lang, "steer.inputAriaLabel");
	if (steerInputEl.getAttribute("aria-label") !== inputAria) {
		steerInputEl.setAttribute("aria-label", inputAria);
	}
	const placeholder = t(lang, "steer.cardPlaceholder");
	if (steerInputEl.placeholder !== placeholder) {
		steerInputEl.placeholder = placeholder;
	}
	const isSteerBusy = busyAction === "steer";
	if (steerInputEl.disabled !== isSteerBusy) {
		steerInputEl.disabled = isSteerBusy;
	}
	if (!steerIme.isComposing && steerInputEl.value !== steerDraft) {
		steerInputEl.value = steerDraft;
	}

	if (steerSubmitBtnEl.disabled !== isSteerBusy) {
		steerSubmitBtnEl.disabled = isSteerBusy;
	}
	const submitKey = `${lang}:${isSteerBusy}`;
	if (lastSteerSubmitKey !== submitKey) {
		lastSteerSubmitKey = submitKey;
		steerSubmitBtnEl.innerHTML = `${icons.send()}<span>${esc(t(lang, isSteerBusy ? "steer.sending" : "steer.steer"))}</span>`;
	}

	const isAbortBusy = busyAction === "abort";
	if (abortBtnEl.disabled !== isAbortBusy) {
		abortBtnEl.disabled = isAbortBusy;
	}
	const abortKey = `${lang}:${isAbortBusy}`;
	if (lastAbortKey !== abortKey) {
		lastAbortKey = abortKey;
		abortBtnEl.innerHTML = `${icons.stop()}<span>${esc(t(lang, isAbortBusy ? "steer.aborting" : "steer.abort"))}</span>`;
	}
}

function render() {
	mountShell();
	applyDocumentLang(lang, "page.cardTitle");

	const focusSnap = captureFocusSnapshot(root, (el) => {
		if (el.tagName === "SUMMARY" && el.parentElement?.id === "card-trace-details") {
			return "#card-trace-details > summary";
		}
		if (el.dataset.diffPath) return `[data-diff-path="${el.dataset.diffPath}"]`;
		return undefined;
	});
	const streamScrollSnap = captureStreamScrolls(cardBodyEl, "card-output-pre");

	if (!currentRun) {
		const loadingHtml = `
			<div class="card-topbar">
				<span class="meta-chip">${icons.refresh(true)}<span>${esc(t(lang, "empty.loadingTitle"))}</span></span>
				${renderLangSwitch(lang, { enId: "card-lang-en", zhId: "card-lang-zh" })}
			</div>
		`;
		if (loadingHtml !== lastCardBodyHtml) {
			cardBodyEl.innerHTML = loadingHtml;
			lastCardBodyHtml = loadingHtml;
			bindCardBodyEvents();
		}
		syncSteerForm();
		restoreFocusSnapshot(root, focusSnap);
		return;
	}

	const r = currentRun;
	const thinkingText = formatThinkingLevel(r.thinkingLevel ?? "off", lang);
	const isTraceOpen = traceListOpen ?? r.status === "running";
	const fullLoaded = fullOutputByRun[r.runId];
	const displayedOutput = fullLoaded ?? r.outputText;
	const timeline = renderExecutionTimelineNodes({
		run: r,
		openToolIds,
		openThinkingIds,
		closedThinkingIds,
		copiedKey,
		lang,
	});

	const nextCardHtml = `
		<div class="card-topbar">
			<div class="card-meta-row">
				${renderStatusPill(r.status, lang)}
				${renderLivePhaseChip(r.liveActivity, r.status, lang)}
				<span class="meta-chip mono">#${esc(r.runId)}</span>
				${r.executionMode === "worktree" ? `<span class="meta-chip is-wt">${icons.gitBranch()}<span>${esc(t(lang, "run.execWorktree"))}</span></span>` : ""}
				${r.branchId && r.branchId !== "main" ? `<span class="meta-chip mono">${icons.gitBranch()}<span>${esc(r.branchId)}</span></span>` : ""}
				<span class="meta-chip mono">${esc(splitModelLabel(r.model).name)}</span>
				<span class="meta-chip">${esc(thinkingText)}</span>
			</div>
			<div class="card-meta-row">
				<span class="meta-chip num">${icons.clock()}<span class="live-duration">${esc(formatDuration(r.startedAt, r.endedAt, lang))}</span></span>
				${renderLangSwitch(lang, { enId: "card-lang-en", zhId: "card-lang-zh" })}
			</div>
		</div>

		${renderTelemetryBlock({
			usage: r.usage,
			modifiedFiles: r.modifiedFiles,
			filesListOpen,
			disclosureId: "card-files-disclosure",
			lang,
			runId: r.runId,
			diffSummary: r.diffSummary,
			openDiffFiles,
			diffCache: diffCache[r.runId],
			loadingDiffFiles,
			interactiveDiff: true,
		})}

		${renderTaskPanel({
			task: r.task,
			copied: copiedKey === "task",
			copyBtnId: "card-copy-task-btn",
			mdId: "card-task-md",
			lang,
		})}

		${
			timeline.hasContent
				? `<details id="card-trace-details" class="trace-disclosure" ${isTraceOpen ? "open" : ""}>
					<summary>
						<span class="card-meta-row">
							<span class="disclosure-chevron">${icons.chevronRight()}</span>
							${icons.terminal()}
							<span>${esc(t(lang, "run.steps"))}</span>
						</span>
						${renderTimelineBadges(timeline.thinkingCount, timeline.toolCount, lang)}
					</summary>
					<div class="step-timeline">
						${timeline.html}
					</div>
				</details>`
				: ""
		}

		${r.error ? renderErrorPanel(r.error, lang) : ""}

		${renderOutputPanel({
			outputText: displayedOutput,
			status: r.status,
			copied: copiedKey === "output",
			copyBtnId: "card-copy-btn",
			preId: "card-output-pre",
			mdId: "card-output-md",
			lang,
			outputTruncated: r.outputTruncated,
			outputTotalChars: r.outputTotalChars,
			loadedFullOutput: fullLoaded !== undefined,
			loadingFullOutput: loadingFullOutputRunId === r.runId,
			loadFullBtnId: "card-load-full-btn",
		})}

		${
			cardError
				? `<div class="inline-drawer is-error" role="alert"><div class="inline-drawer-title">${icons.alertCircle()}<span>${esc(cardError)}</span></div></div>`
				: ""
		}
	`;

	let cardBodyUpdated = false;
	if (nextCardHtml !== lastCardBodyHtml) {
		cardBodyEl.innerHTML = nextCardHtml;
		lastCardBodyHtml = nextCardHtml;
		cardBodyUpdated = true;
		bindCardBodyEvents(r);
	}
	syncSteerForm();
	restoreFocusSnapshot(root, focusSnap);
	if (cardBodyUpdated) {
		restoreStreamScrolls(cardBodyEl, "card-output-pre", streamScrollSnap, r.status === "running");
	}
}

async function pollOnce() {
	if (polling || (!currentRun && hasFinalResult)) return;
	polling = true;
	try {
		const args = currentRun
			? { runId: currentRun.runId }
			: pendingConversationId
				? { conversationId: pendingConversationId }
				: {};
		const res = await app.callServerTool({ name: "status", arguments: args });
		if (res.structuredContent && "runId" in res.structuredContent && "status" in res.structuredContent) {
			const nextRun = res.structuredContent as unknown as RunState;
			if (!hasFinalResult && currentRun && nextRun.runId === currentRun.runId) {
				currentRun = nextRun;
				render();
			} else if (hasFinalResult || nextRun.status === "running") {
				currentRun = nextRun;
				render();
			}
		}
	} catch {
		// Keep polling resilient across transient errors.
	} finally {
		polling = false;
		if (hasFinalResult && currentRun?.status !== "running" && timer !== undefined) {
			clearInterval(timer);
			timer = undefined;
		}
	}
}

app.onhostcontextchanged = applyHostTheme;
app.ontoolinput = (params) => {
	const args = params?.arguments as Record<string, unknown> | undefined;
	if (args && typeof args.conversationId === "string" && args.conversationId.trim()) {
		pendingConversationId = args.conversationId.trim();
	}
	if (!hasFinalResult && timer === undefined) {
		timer = window.setInterval(pollOnce, LIVE_POLL_INTERVAL_MS);
		void pollOnce();
	}
};
app.ontoolcancelled = () => {
	hasFinalResult = true;
	void pollOnce();
};
app.ontoolresult = (result) => {
	hasFinalResult = true;
	if (result.structuredContent && "runId" in result.structuredContent) {
		currentRun = result.structuredContent as unknown as RunState;
		cardError = null;
		render();
		if (currentRun.status === "running") {
			if (timer === undefined) timer = window.setInterval(pollOnce, LIVE_POLL_INTERVAL_MS);
		} else if (timer !== undefined) {
			clearInterval(timer);
			timer = undefined;
		}
	} else if (timer !== undefined) {
		clearInterval(timer);
		timer = undefined;
	}
};

void (async () => {
	document.addEventListener("visibilitychange", () => {
		if (document.visibilityState === "visible") {
			void langSync.syncFromServer();
		}
	});
	mountShell();
	render();
	await app.connect();
	applyHostTheme(app.getHostContext());
	void langSync.onConnected();
	window.setInterval(() => {
		if (currentRun?.status === "running") {
			tickLiveIndicators(root, currentRun, lang);
		}
	}, 1000);
})();
