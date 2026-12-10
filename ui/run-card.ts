import { App } from "@modelcontextprotocol/ext-apps";
import type { RunState } from "../src/types.js";
import { applyDocumentLang, formatDuration, formatThinkingLevel, getInitialLang, saveLang, t, type Lang } from "./i18n.js";
import { icons } from "./icons.js";
import {
	renderErrorPanel,
	renderLangSwitch,
	renderOutputPanel,
	renderStatusPill,
	renderStepCard,
	renderTaskPanel,
	renderTelemetryBlock,
} from "./shared/components.js";
import { applyHostTheme, captureFocusSnapshot, copyToClipboard, esc, extractToolError, restoreFocusSnapshot } from "./shared/dom.js";
import { splitModelLabel } from "./shared/format.js";

declare const __PI_PARTNER_VERSION__: string;

const root = document.getElementById("app")!;
const app = new App({ name: "pi-partner-card", version: __PI_PARTNER_VERSION__ });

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
let busyAction: "steer" | "abort" | null = null;
let cardError: string | null = null;
let copiedKey: "task" | "output" | null = null;
let copiedTimer: number | undefined;

async function handleCopy(text: string, key: "task" | "output") {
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
	if (lang === next) return;
	lang = next;
	saveLang(lang);
	render();
}

function bindEvents(r: RunState) {
	const enBtn = document.getElementById("card-lang-en");
	const zhBtn = document.getElementById("card-lang-zh");
	if (enBtn) enBtn.onclick = () => setLanguage("en");
	if (zhBtn) zhBtn.onclick = () => setLanguage("zh");

	const filesDisclosure = document.getElementById("card-files-disclosure") as HTMLDetailsElement | null;
	if (filesDisclosure) {
		filesDisclosure.ontoggle = () => {
			filesListOpen = filesDisclosure.open;
		};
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

	const copyTaskBtn = document.getElementById("card-copy-task-btn");
	if (copyTaskBtn && r.task) {
		copyTaskBtn.onclick = () => void handleCopy(r.task, "task");
	}

	const copyBtn = document.getElementById("card-copy-btn");
	if (copyBtn && r.outputText) {
		copyBtn.onclick = () => void handleCopy(r.outputText, "output");
	}

	const steerInput = document.getElementById("steer-input") as HTMLInputElement | null;
	if (steerInput) {
		steerInput.oninput = () => {
			steerDraft = steerInput.value;
		};
	}

	const form = document.getElementById("steer-form") as HTMLFormElement | null;
	if (form) {
		form.onsubmit = async (e) => {
			e.preventDefault();
			const msg = steerDraft.trim();
			if (!msg || !currentRun) return;
			cardError = null;
			busyAction = "steer";
			render();
			try {
				const res = await app.callServerTool({
					name: "steer",
					arguments: { conversationId: currentRun.conversationId, message: msg, delivery: "steer" },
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
		};

		const abortBtn = document.getElementById("abort-btn");
		if (abortBtn) {
			abortBtn.onclick = async () => {
				if (!currentRun) return;
				cardError = null;
				busyAction = "abort";
				render();
				try {
					const res = await app.callServerTool({
						name: "abort",
						arguments: { conversationId: currentRun.conversationId },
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
			};
		}
	}
}

function render() {
	applyDocumentLang(lang, "page.cardTitle");

	const focusSnap = captureFocusSnapshot(root, (el) =>
		el.tagName === "SUMMARY" && el.parentElement?.id === "card-trace-details"
			? "#card-trace-details > summary"
			: undefined,
	);
	const prevOutputScroll = document.getElementById("card-output-pre")?.scrollTop ?? null;

	if (!currentRun) {
		root.innerHTML = `
			<div class="card-shell">
				<div class="card-topbar">
					<span class="meta-chip">${icons.refresh(true)}<span>${esc(t(lang, "empty.loadingTitle"))}</span></span>
					${renderLangSwitch(lang, { enId: "card-lang-en", zhId: "card-lang-zh" })}
				</div>
			</div>
		`;
		const enBtn = document.getElementById("card-lang-en");
		const zhBtn = document.getElementById("card-lang-zh");
		if (enBtn) enBtn.onclick = () => setLanguage("en");
		if (zhBtn) zhBtn.onclick = () => setLanguage("zh");
		return;
	}

	const r = currentRun;
	const thinkingText = formatThinkingLevel(r.thinkingLevel ?? "off", lang);
	const isTraceOpen = traceListOpen ?? r.status === "running";

	root.innerHTML = `
		<div class="card-shell">
			<div class="card-topbar">
				<div class="card-meta-row">
					${renderStatusPill(r.status, lang)}
					<span class="meta-chip mono">#${esc(r.runId)}</span>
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
			})}

			${renderTaskPanel({
				task: r.task,
				copied: copiedKey === "task",
				copyBtnId: "card-copy-task-btn",
				mdId: "card-task-md",
				lang,
			})}

			${
				r.toolTrace.length
					? `<details id="card-trace-details" class="trace-disclosure" ${isTraceOpen ? "open" : ""}>
						<summary>
							<span class="card-meta-row">
								<span class="disclosure-chevron">${icons.chevronRight()}</span>
								${icons.terminal()}
								<span>${esc(t(lang, "run.steps"))}</span>
							</span>
							<span class="tab-count num">${esc(t(lang, "run.stepCount", { count: r.toolTrace.length }))}</span>
						</summary>
						<div class="step-timeline">
							${r.toolTrace.map((item) => renderStepCard(item, openToolIds, lang)).join("")}
						</div>
					</details>`
					: ""
			}

			${r.error ? renderErrorPanel(r.error, lang) : ""}

			${renderOutputPanel({
				outputText: r.outputText,
				status: r.status,
				copied: copiedKey === "output",
				copyBtnId: "card-copy-btn",
				preId: "card-output-pre",
				mdId: "card-output-md",
				lang,
			})}

			${
				cardError
					? `<div class="inline-drawer is-error" role="alert"><div class="inline-drawer-title">${icons.alertCircle()}<span>${esc(cardError)}</span></div></div>`
					: ""
			}

			${
				r.status === "running"
					? `<form id="steer-form" class="composer-form-row">
						<input id="steer-input" class="composer-input" type="text" value="${esc(steerDraft)}" aria-label="${esc(t(lang, "steer.inputAriaLabel"))}" placeholder="${esc(t(lang, "steer.cardPlaceholder"))}" ${busyAction === "steer" ? "disabled" : ""} />
						<button type="submit" class="btn btn-primary btn-sm" ${busyAction === "steer" ? "disabled" : ""}>
							${icons.send()}
							<span>${esc(t(lang, busyAction === "steer" ? "steer.sending" : "steer.steer"))}</span>
						</button>
						<button type="button" id="abort-btn" class="btn btn-danger btn-sm" ${busyAction === "abort" ? "disabled" : ""}>
							${icons.stop()}
							<span>${esc(t(lang, busyAction === "abort" ? "steer.aborting" : "steer.abort"))}</span>
						</button>
					</form>`
					: ""
			}
		</div>
	`;

	bindEvents(r);
	restoreFocusSnapshot(root, focusSnap);
	if (prevOutputScroll !== null) {
		const nextPre = document.getElementById("card-output-pre");
		if (nextPre) nextPre.scrollTop = prevOutputScroll;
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
		timer = window.setInterval(pollOnce, 2000);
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
			if (timer === undefined) timer = window.setInterval(pollOnce, 2000);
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
	render();
	await app.connect();
	applyHostTheme(app.getHostContext());
	window.setInterval(() => {
		if (currentRun?.status === "running") {
			const nextDuration = formatDuration(currentRun.startedAt, currentRun.endedAt, lang);
			document.querySelectorAll(".live-duration").forEach((el) => {
				el.textContent = nextDuration;
			});
		}
	}, 1000);
})();
