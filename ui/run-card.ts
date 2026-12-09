import { App, applyDocumentTheme, applyHostStyleVariables } from "@modelcontextprotocol/ext-apps";
import type { RunState, ToolTraceItem } from "../src/types.js";
import {
	applyDocumentLang,
	formatCompactNumber,
	formatDuration,
	formatSpanMs,
	formatStatus,
	formatThinkingLevel,
	getInitialLang,
	saveLang,
	t,
	type Lang,
} from "./i18n.js";
import { icons, toolIcon } from "./icons.js";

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
const openToolIds = new Set<string>();
let busyAction: "steer" | "abort" | null = null;
let cardError: string | null = null;
let copiedOutput = false;
let copiedTimer: number | undefined;

const esc = (s: unknown) =>
	String(s ?? "")
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;");

function applyHostTheme(ctx?: ReturnType<App["getHostContext"]>) {
	if (!ctx) return;
	if (ctx.theme) applyDocumentTheme(ctx.theme);
	if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
}

function extractToolError(res: { isError?: boolean; content?: Array<{ type: string; text?: string }> }): string | null {
	if (!res.isError) return null;
	const text = res.content?.find((c) => c.type === "text" && c.text)?.text;
	return text || "Tool error";
}

function parseModifiedFile(raw: string): { badge?: string; badgeClass?: string; file: string } {
	const m = /^(M|A|D|R|C|U|\?\?|[MADRCU]{2})\s+(.+)$/.exec(raw.trim());
	if (!m) return { file: raw };
	const code = m[1];
	const badgeClass = code.includes("A") || code === "??" ? "add" : code.includes("D") ? "del" : "";
	return { badge: code, badgeClass, file: m[2] };
}

async function copyOutput(text: string) {
	try {
		if (navigator.clipboard?.writeText) {
			await navigator.clipboard.writeText(text);
		} else {
			const ta = document.createElement("textarea");
			ta.value = text;
			ta.style.position = "fixed";
			ta.style.opacity = "0";
			document.body.appendChild(ta);
			ta.select();
			document.execCommand("copy");
			document.body.removeChild(ta);
		}
		copiedOutput = true;
		if (copiedTimer !== undefined) window.clearTimeout(copiedTimer);
		copiedTimer = window.setTimeout(() => {
			copiedOutput = false;
			render();
		}, 1600);
		render();
	} catch {
		// Clipboard blocked; ignore silently.
	}
}

function renderLangSwitch(): string {
	return `
		<div class="lang-switch compact" role="group" aria-label="${esc(t(lang, "lang.ariaLabel"))}">
			<button type="button" id="card-lang-en" class="lang-btn ${lang === "en" ? "active" : ""}">${esc(t(lang, "lang.en"))}</button>
			<button type="button" id="card-lang-zh" class="lang-btn ${lang === "zh" ? "active" : ""}">${esc(t(lang, "lang.zh"))}</button>
		</div>
	`;
}

function renderToolItem(item: ToolTraceItem): string {
	const badgeStatus = item.status === "error" ? "failed" : item.status === "done" ? "completed" : "running";
	const duration = item.endedAt
		? formatSpanMs(Math.max(0, Date.parse(item.endedAt) - Date.parse(item.startedAt)))
		: "…";
	const isOpen = openToolIds.has(item.id);

	return `
		<details class="trace-item" data-tool-id="${esc(item.id)}" ${isOpen ? "open" : ""}>
			<summary class="trace-summary">
				<span class="trace-summary-left">
					<span class="trace-tool-icon">${toolIcon(item.name)}</span>
					<span class="trace-tool-name">${esc(item.name)}</span>
					<span class="trace-args-preview">${esc(item.argsPreview)}</span>
				</span>
				<span class="trace-summary-right">
					<span class="muted num" style="font-size:11px">${esc(duration)}</span>
					<span class="status-pill ${badgeStatus}"><span class="status-dot"></span><span>${esc(formatStatus(item.status, lang))}</span></span>
				</span>
			</summary>
			<div class="trace-body">
				<div>
					<div class="trace-detail-label">${esc(t(lang, "run.args"))}</div>
					<pre class="trace-pre">${esc(item.argsPreview || "{}")}</pre>
				</div>
				${
					item.resultPreview
						? `<div>
							<div class="trace-detail-label">${esc(t(lang, "run.result"))}</div>
							<pre class="trace-pre">${esc(item.resultPreview)}</pre>
						</div>`
						: ""
				}
			</div>
		</details>
	`;
}

function render() {
	applyDocumentLang(lang, "page.runCardTitle");

	const prevActiveId = document.activeElement?.id ?? "";
	const prevInput = document.getElementById("steer-input") as HTMLInputElement | null;
	const selStart = prevActiveId === "steer-input" ? prevInput?.selectionStart ?? null : null;
	const selEnd = prevActiveId === "steer-input" ? prevInput?.selectionEnd ?? null : null;
	const prevOutputScroll = document.getElementById("card-output-pre")?.scrollTop ?? null;

	if (!currentRun) {
		root.innerHTML = `
			<div class="surface run-card">
				<div class="run-header">
					<div class="run-header-left">
						${icons.brandMark(20)}
						<strong>${esc(t(lang, "brand.name"))}</strong>
						<span class="muted">${esc(t(lang, "run.waitingCard"))}</span>
					</div>
					<div class="run-header-right">
						${renderLangSwitch()}
					</div>
				</div>
			</div>
		`;
		bindLangButtons();
		return;
	}

	const r = currentRun;
	const isTraceOpen = traceListOpen ?? r.status === "running";
	const thinkingText = formatThinkingLevel(r.thinkingLevel ?? "off", lang);

	root.innerHTML = `
		<div class="surface run-card">
			<div class="run-header">
				<div class="run-header-left">
					${icons.brandMark(20)}
					<span class="status-pill ${esc(r.status)}"><span class="status-dot"></span><span>${esc(formatStatus(r.status, lang))}</span></span>
					<strong>${esc(t(lang, "brand.name"))}</strong>
					<span class="meta-chip mono">${esc(r.model ?? "default")}</span>
					<span class="meta-chip">${icons.sparkles()}<span>${esc(thinkingText)}</span></span>
				</div>
				<div class="run-header-right">
					<span class="meta-chip num">${icons.clock()}<span class="live-duration">${esc(formatDuration(r.startedAt, r.endedAt, lang))}</span></span>
					<span class="muted num" style="font-size:11.5px">${esc(t(lang, "run.syncedSteps", { count: r.syncedSteps }))}</span>
					${renderLangSwitch()}
				</div>
			</div>

			${
				r.task
					? `<div class="task-callout">
						<div class="task-label">${esc(t(lang, "run.task"))}</div>
						<div class="task-text">${esc(r.task)}</div>
					</div>`
					: ""
			}

			${
				r.usage
					? `<div class="usage-strip" aria-label="${esc(t(lang, "run.tokenUsage"))}">
						<div class="usage-cell">
							<span class="usage-label">${esc(t(lang, "run.tokensIn"))}</span>
							<span class="usage-val num">${esc(formatCompactNumber(r.usage.input))}</span>
						</div>
						<div class="usage-cell">
							<span class="usage-label">${esc(t(lang, "run.tokensOut"))}</span>
							<span class="usage-val num">${esc(formatCompactNumber(r.usage.output))}</span>
						</div>
						<div class="usage-cell">
							<span class="usage-label">${esc(t(lang, "run.tokensCache"))}</span>
							<span class="usage-val num">${esc(formatCompactNumber(r.usage.cacheRead))}</span>
						</div>
						<div class="usage-cell">
							<span class="usage-label">${esc(t(lang, "run.tokensTotal"))}</span>
							<span class="usage-val num">${esc(formatCompactNumber(r.usage.totalTokens))}</span>
						</div>
					</div>`
					: ""
			}

			${
				r.modifiedFiles.length
					? `<div class="files-block">
						<div class="block-heading">
							<span class="block-heading-left">${icons.fileDiff()}<span>${esc(t(lang, "run.modifiedFiles"))}</span></span>
							<span class="num">${esc(t(lang, "run.modifiedCount", { count: r.modifiedFiles.length }))}</span>
						</div>
						<div class="file-chips">
							${r.modifiedFiles
								.map((raw) => {
									const parsed = parseModifiedFile(raw);
									return `<span class="file-chip">${parsed.badge ? `<span class="git-badge ${parsed.badgeClass}">${esc(parsed.badge)}</span>` : ""}<span>${esc(parsed.file)}</span></span>`;
								})
								.join("")}
						</div>
					</div>`
					: ""
			}

			${
				r.toolTrace.length
					? `<details id="card-trace-details" class="card-trace-details" ${isTraceOpen ? "open" : ""}>
						<summary class="card-trace-summary">
							<span class="block-heading-left">${icons.terminal()}<span>${esc(t(lang, "run.toolTrace"))}</span></span>
							<span class="meta-chip num">${esc(t(lang, "run.toolCalls", { count: r.toolTrace.length }))}</span>
						</summary>
						<div class="trace-list">
							${r.toolTrace.map(renderToolItem).join("")}
						</div>
					</details>`
					: ""
			}

			${
				r.error
					? `<div class="code-panel is-error">
						<div class="code-panel-head">
							<span class="block-heading-left">${icons.alertCircle()}<span>${esc(t(lang, "run.error"))}</span></span>
						</div>
						<pre class="code-pre">${esc(r.error)}</pre>
					</div>`
					: ""
			}

			${
				r.outputText
					? `<div class="code-panel">
						<div class="code-panel-head">
							<span class="block-heading-left">${icons.terminal()}<span>${esc(t(lang, "run.output"))}</span></span>
							<button type="button" id="card-copy-btn" class="btn btn-xs">${copiedOutput ? icons.check() : icons.copy()}<span>${esc(t(lang, copiedOutput ? "run.copied" : "run.copy"))}</span></button>
						</div>
						<pre id="card-output-pre" class="code-pre">${esc(r.outputText)}</pre>
					</div>`
					: ""
			}

			${
				cardError
					? `<div class="inline-alert" role="alert">${icons.alertCircle()}<span>${esc(cardError)}</span></div>`
					: ""
			}

			${
				r.status === "running"
					? `<form id="steer-form" class="steer-form">
						<input id="steer-input" class="steer-input" type="text" value="${esc(steerDraft)}" placeholder="${esc(t(lang, "steer.cardPlaceholder"))}" ${busyAction === "steer" ? "disabled" : ""} />
						<button type="submit" class="btn btn-primary" ${busyAction === "steer" ? "disabled" : ""}>
							${icons.send()}
							<span>${esc(t(lang, busyAction === "steer" ? "steer.sending" : "steer.steer"))}</span>
						</button>
						<button type="button" id="abort-btn" class="btn btn-danger" ${busyAction === "abort" ? "disabled" : ""}>
							${icons.stop()}
							<span>${esc(t(lang, busyAction === "abort" ? "steer.aborting" : "steer.abort"))}</span>
						</button>
					</form>`
					: ""
			}
		</div>
	`;

	bindLangButtons();

	const traceDetails = document.getElementById("card-trace-details") as HTMLDetailsElement | null;
	if (traceDetails) {
		traceDetails.ontoggle = () => {
			traceListOpen = traceDetails.open;
		};
	}

	document.querySelectorAll<HTMLDetailsElement>(".trace-item[data-tool-id]").forEach((el) => {
		el.ontoggle = () => {
			const id = el.dataset.toolId;
			if (!id) return;
			if (el.open) openToolIds.add(id);
			else openToolIds.delete(id);
		};
	});

	const copyBtn = document.getElementById("card-copy-btn");
	if (copyBtn && r.outputText) {
		copyBtn.onclick = () => void copyOutput(r.outputText);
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

	if (prevActiveId === "steer-input") {
		const nextInput = document.getElementById("steer-input") as HTMLInputElement | null;
		if (nextInput) {
			nextInput.focus();
			if (selStart !== null && selEnd !== null) {
				try {
					nextInput.setSelectionRange(selStart, selEnd);
				} catch {
					// Ignore if browser rejects selection range.
				}
			}
		}
	}
	if (prevOutputScroll !== null) {
		const nextPre = document.getElementById("card-output-pre");
		if (nextPre) nextPre.scrollTop = prevOutputScroll;
	}
}

function setLanguage(next: Lang) {
	if (lang === next) return;
	lang = next;
	saveLang(lang);
	render();
}

function bindLangButtons() {
	const enBtn = document.getElementById("card-lang-en");
	const zhBtn = document.getElementById("card-lang-zh");
	if (enBtn) enBtn.onclick = () => setLanguage("en");
	if (zhBtn) zhBtn.onclick = () => setLanguage("zh");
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
			if (timer === undefined) {
				timer = window.setInterval(pollOnce, 2000);
			}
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
