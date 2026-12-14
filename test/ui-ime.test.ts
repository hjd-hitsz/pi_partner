import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { restoreFocusSnapshot } from "../ui/shared/dom.js";
import { bindImeInput, createImeGuard, type ImeInputTarget } from "../ui/shared/ime.js";

function createMockInput(initialValue = ""): ImeInputTarget & {
	dispatch: (type: string, event?: Record<string, unknown>) => void;
} {
	const listeners = new Map<string, Array<(event: any) => void>>();
	return {
		value: initialValue,
		addEventListener(type: string, listener: (event: any) => void) {
			const list = listeners.get(type) ?? [];
			list.push(listener);
			listeners.set(type, list);
		},
		dispatch(type: string, event: Record<string, unknown> = {}) {
			for (const fn of listeners.get(type) ?? []) {
				fn(event);
			}
		},
	};
}

describe("IME guard (createImeGuard)", () => {
	it("blocks Enter/submit during Chromium/Firefox IME composition and allows later normal Enter", () => {
		let now = 1000;
		const guard = createImeGuard({ now: () => now });

		guard.onCompositionStart();
		expect(guard.isComposing).toBe(true);
		expect(guard.shouldBlockEnterKey({ key: "Enter", isComposing: true })).toBe(true);
		expect(guard.shouldBlockFormSubmit()).toBe(true);

		expect(guard.shouldBlockEnterKey({ key: "Process", code: "Enter", keyCode: 229 })).toBe(true);
		expect(guard.shouldBlockFormSubmit()).toBe(true);

		guard.onCompositionEnd();
		expect(guard.isComposing).toBe(false);

		now += 120;
		expect(guard.shouldBlockEnterKey({ key: "Enter", isComposing: false })).toBe(false);
		expect(guard.shouldBlockFormSubmit()).toBe(false);
	});

	it("blocks Safari/WebKit Enter fired immediately after compositionend within postEndWindowMs", () => {
		let now = 2000;
		const guard = createImeGuard({ now: () => now, postEndWindowMs: 50 });

		guard.onCompositionStart();
		guard.onCompositionEnd();

		now += 12;
		expect(guard.shouldBlockEnterKey({ key: "Enter", isComposing: false })).toBe(true);
		expect(guard.shouldBlockFormSubmit()).toBe(true);

		// Once consumed, and past postEndWindowMs, normal Enter submits cleanly.
		now += 80;
		expect(guard.shouldBlockEnterKey({ key: "Enter", isComposing: false })).toBe(false);
		expect(guard.shouldBlockFormSubmit()).toBe(false);
	});

	it("clears submit suppression on pointer click intent", () => {
		let now = 3000;
		const guard = createImeGuard({ now: () => now, postEndWindowMs: 50 });

		guard.onCompositionStart();
		guard.onCompositionEnd();
		now += 10;
		expect(guard.shouldBlockEnterKey({ key: "Enter", isComposing: false })).toBe(true);

		guard.onPointerSubmitIntent();
		expect(guard.shouldBlockFormSubmit()).toBe(false);
	});

	it("blocks Escape while composing or within postEndWindowMs and resets composing on blur", () => {
		let now = 4000;
		const guard = createImeGuard({ now: () => now, postEndWindowMs: 50 });

		guard.onCompositionStart();
		expect(guard.shouldBlockEscape({ key: "Escape" })).toBe(true);

		guard.onCompositionEnd();
		now += 20;
		expect(guard.shouldBlockEscape({ key: "Escape", isComposing: false })).toBe(true);

		now += 80;
		expect(guard.shouldBlockEscape({ key: "Escape", isComposing: false })).toBe(false);

		guard.onCompositionStart();
		expect(guard.isComposing).toBe(true);
		guard.onBlur();
		expect(guard.isComposing).toBe(false);
	});
});

describe("IME input binding (bindImeInput)", () => {
	it("suppresses draft updates during composition, flushes on compositionend, and prevents post-end Enter submit without blocking active IME", () => {
		let now = 5000;
		const guard = createImeGuard({ now: () => now, postEndWindowMs: 50 });
		const input = createMockInput("");
		const seen: string[] = [];

		bindImeInput({
			input,
			guard,
			onValueChange: (v) => seen.push(v),
		});

		input.dispatch("compositionstart");
		input.value = "zhong'wen";
		input.dispatch("input", { isComposing: true });
		expect(seen).toEqual([]);

		// Active composition Enter: blocked at guard, but preventDefault is NOT called while OS IME is active.
		const activePreventDefault = vi.fn();
		input.dispatch("keydown", { key: "Enter", isComposing: true, preventDefault: activePreventDefault });
		expect(activePreventDefault).not.toHaveBeenCalled();
		expect(guard.shouldBlockFormSubmit()).toBe(true);

		input.value = "中文";
		input.dispatch("compositionend");
		expect(seen).toEqual(["中文"]);

		// Safari post-compositionend Enter within window: preventDefault IS called and submit is blocked.
		now += 15;
		const safariPreventDefault = vi.fn();
		input.dispatch("keydown", { key: "Enter", isComposing: false, preventDefault: safariPreventDefault });
		expect(safariPreventDefault).toHaveBeenCalledTimes(1);
		expect(guard.shouldBlockFormSubmit()).toBe(true);

		// Normal non-composing input updates immediately.
		now += 100;
		input.value = "中文测试";
		input.dispatch("input", { isComposing: false });
		expect(seen).toEqual(["中文", "中文测试"]);
	});
});

describe("restoreFocusSnapshot", () => {
	it("skips focus() and setSelectionRange() when target already holds document.activeElement, and restores when detached", () => {
		class MockInputElement {
			id = "dash-steer-input";
			disabled = false;
			focus = vi.fn();
			setSelectionRange = vi.fn();
		}

		const prevDocument = globalThis.document;
		const prevHtmlInput = globalThis.HTMLInputElement;

		try {
			const preservedInput = new MockInputElement();
			const replacedInput = new MockInputElement();
			const fakeDoc = {
				activeElement: preservedInput as unknown as Element,
				getElementById: (id: string) => (id === "dash-steer-input" ? fakeDoc._target : null),
				_target: preservedInput as unknown as HTMLElement,
			};
			globalThis.document = fakeDoc as unknown as Document;
			globalThis.HTMLInputElement = MockInputElement as unknown as typeof HTMLInputElement;

			const fakeRoot = { querySelector: () => null } as unknown as HTMLElement;

			// Case 1: preserved node already focused -> skip focus() & setSelectionRange().
			restoreFocusSnapshot(fakeRoot, { id: "dash-steer-input", selStart: 2, selEnd: 2 });
			expect(preservedInput.focus).not.toHaveBeenCalled();
			expect(preservedInput.setSelectionRange).not.toHaveBeenCalled();

			// Case 2: element was replaced -> restore focus & selection range.
			fakeDoc._target = replacedInput as unknown as HTMLElement;
			restoreFocusSnapshot(fakeRoot, { id: "dash-steer-input", selStart: 1, selEnd: 3 });
			expect(replacedInput.focus).toHaveBeenCalledWith({ preventScroll: true });
			expect(replacedInput.setSelectionRange).toHaveBeenCalledWith(1, 3);
		} finally {
			globalThis.document = prevDocument;
			globalThis.HTMLInputElement = prevHtmlInput;
		}
	});
});

describe("Built UI bundles IME and persistent shell guards", () => {
	const distUi = path.resolve(import.meta.dirname, "..", "dist", "ui");

	it("includes IME listeners, persistent shell slots, and [hidden] CSS override in built bundles", () => {
		const dashboardHtml = fs.readFileSync(path.join(distUi, "dashboard.html"), "utf8");
		const cardHtml = fs.readFileSync(path.join(distUi, "run-card.html"), "utf8");

		expect(dashboardHtml).toContain("compositionstart");
		expect(dashboardHtml).toContain("compositionend");
		expect(dashboardHtml).toContain("slot-live-composer");
		expect(dashboardHtml).toContain("slot-models-search-card");
		expect(dashboardHtml).toMatch(/\[hidden\]\s*\{\s*display:\s*none\s*!important\s*;?\s*\}/);

		expect(cardHtml).toContain("compositionstart");
		expect(cardHtml).toContain("compositionend");
		expect(cardHtml).toContain("card-body");
		expect(cardHtml).toMatch(/\[hidden\]\s*\{\s*display:\s*none\s*!important\s*;?\s*\}/);
	});
});
