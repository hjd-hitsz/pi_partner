import { type App, applyDocumentTheme, applyHostStyleVariables } from "@modelcontextprotocol/ext-apps";

export const esc = (s: unknown): string =>
	String(s ?? "")
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;");

export const attrEsc = (s: string): string => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');

export function applyHostTheme(ctx?: ReturnType<App["getHostContext"]>): void {
	if (!ctx) return;
	if (!ctx.theme && !ctx.styles?.variables) return;
	const docEl = document.documentElement;
	docEl.classList.add("theme-switching");
	if (ctx.theme) applyDocumentTheme(ctx.theme);
	if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
	void docEl.offsetHeight;
	window.requestAnimationFrame(() => {
		docEl.classList.remove("theme-switching");
	});
}

export function extractToolError(res: { isError?: boolean; content?: Array<{ type: string; text?: string }> }): string | null {
	if (!res.isError) return null;
	const text = res.content?.find((c) => c.type === "text" && c.text)?.text;
	return text || "Tool error";
}

export async function copyToClipboard(value: string): Promise<boolean> {
	try {
		if (navigator.clipboard?.writeText) {
			await navigator.clipboard.writeText(value);
		} else {
			const ta = document.createElement("textarea");
			ta.value = value;
			ta.style.position = "fixed";
			ta.style.opacity = "0";
			document.body.appendChild(ta);
			ta.select();
			document.execCommand("copy");
			document.body.removeChild(ta);
		}
		return true;
	} catch {
		return false;
	}
}

export interface FocusSnapshot {
	id?: string;
	selector?: string;
	selStart: number | null;
	selEnd: number | null;
}

export function captureFocusSnapshot(
	root: HTMLElement,
	extraSelector?: (el: HTMLElement) => string | undefined,
): FocusSnapshot {
	const activeEl = document.activeElement;
	if (!(activeEl instanceof HTMLElement) || !root.contains(activeEl)) {
		return { selStart: null, selEnd: null };
	}
	const selStart = activeEl instanceof HTMLInputElement ? activeEl.selectionStart : null;
	const selEnd = activeEl instanceof HTMLInputElement ? activeEl.selectionEnd : null;

	if (activeEl.id) return { id: activeEl.id, selStart, selEnd };
	if (activeEl.classList.contains("step-summary")) {
		const toolId = activeEl.closest<HTMLElement>("[data-tool-id]")?.dataset.toolId;
		if (toolId) {
			return { selector: `.step-card[data-tool-id="${attrEsc(toolId)}"] > .step-summary`, selStart, selEnd };
		}
		const thinkingId = activeEl.closest<HTMLElement>("[data-thinking-id]")?.dataset.thinkingId;
		if (thinkingId) {
			return { selector: `.step-card[data-thinking-id="${attrEsc(thinkingId)}"] > .step-summary`, selStart, selEnd };
		}
	}
	if (activeEl.dataset.copyThinkingId) {
		return { selector: `[data-copy-thinking-id="${attrEsc(activeEl.dataset.copyThinkingId)}"]`, selStart, selEnd };
	}
	if (extraSelector) {
		const matched = extraSelector(activeEl);
		if (matched) return { selector: matched, selStart, selEnd };
	}
	return { selStart, selEnd };
}

export function restoreFocusSnapshot(root: HTMLElement, snap: FocusSnapshot, pendingSelector?: string | null): void {
	const usedPending = Boolean(pendingSelector);
	const focusTarget = pendingSelector
		? root.querySelector<HTMLElement>(pendingSelector)
		: snap.id
			? document.getElementById(snap.id)
			: snap.selector
				? root.querySelector<HTMLElement>(snap.selector)
				: null;

	if (focusTarget && !(focusTarget as HTMLButtonElement | HTMLInputElement | HTMLSelectElement).disabled) {
		if (document.activeElement === focusTarget) {
			return;
		}
		focusTarget.focus({ preventScroll: true });
		if (!usedPending && focusTarget instanceof HTMLInputElement && snap.selStart !== null && snap.selEnd !== null) {
			try {
				focusTarget.setSelectionRange(snap.selStart, snap.selEnd);
			} catch {
				// Ignore if browser rejects selection range.
			}
		}
	}
}

export interface StreamScrollEntry {
	scrollTop: number;
	atBottom: boolean;
}

export interface StreamScrollSnapshot {
	output: StreamScrollEntry | null;
	thinking: Map<string, StreamScrollEntry>;
}

const STICKY_BOTTOM_THRESHOLD_PX = 24;

export function isNearBottom(el: HTMLElement): boolean {
	return el.scrollHeight - el.scrollTop - el.clientHeight <= STICKY_BOTTOM_THRESHOLD_PX;
}

export function captureStreamScrolls(root: ParentNode, outputPreId: string): StreamScrollSnapshot {
	const outEl = document.getElementById(outputPreId);
	const output: StreamScrollEntry | null = outEl
		? { scrollTop: outEl.scrollTop, atBottom: isNearBottom(outEl) }
		: null;
	const thinking = new Map<string, StreamScrollEntry>();
	root.querySelectorAll<HTMLElement>(".thinking-stream[data-thinking-stream-id]").forEach((el) => {
		const id = el.dataset.thinkingStreamId;
		if (!id) return;
		thinking.set(id, { scrollTop: el.scrollTop, atBottom: isNearBottom(el) });
	});
	return { output, thinking };
}

export function restoreStreamScrolls(
	root: ParentNode,
	outputPreId: string,
	snap: StreamScrollSnapshot,
	isRunning: boolean,
): void {
	const nextOut = document.getElementById(outputPreId);
	if (nextOut && snap.output) {
		nextOut.scrollTop = isRunning && snap.output.atBottom ? nextOut.scrollHeight : snap.output.scrollTop;
	}
	root.querySelectorAll<HTMLElement>(".thinking-stream[data-thinking-stream-id]").forEach((el) => {
		const id = el.dataset.thinkingStreamId;
		if (!id) return;
		const isStreaming = el.dataset.streaming === "true";
		const prev = snap.thinking.get(id);
		if (isStreaming) {
			if (!prev || prev.atBottom) {
				el.scrollTop = el.scrollHeight;
			} else {
				el.scrollTop = prev.scrollTop;
			}
		} else if (prev) {
			el.scrollTop = prev.scrollTop;
		}
	});
}
