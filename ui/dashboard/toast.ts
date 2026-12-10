import { t, type Lang } from "../i18n.js";
import { icons } from "../icons.js";
import { esc } from "../shared/dom.js";

export interface ToastController {
	ensureHost: () => void;
	render: () => void;
	show: (kind: "ok" | "err", text: string) => void;
	dismiss: () => void;
	hasError: () => boolean;
}

export function createToastController(getLang: () => Lang): ToastController {
	let currentToast: { kind: "ok" | "err"; text: string } | null = null;
	let toastTimer: number | undefined;

	function ensureHost(): { statusEl: HTMLElement; alertEl: HTMLElement } {
		let host = document.getElementById("toast-host");
		if (!host) {
			host = document.createElement("div");
			host.id = "toast-host";
			host.className = "toast-host";
			host.innerHTML = `<div id="toast-status" role="status" aria-live="polite" aria-atomic="true"></div><div id="toast-alert" role="alert" aria-atomic="true"></div>`;
			document.body.appendChild(host);
		}
		return {
			statusEl: document.getElementById("toast-status")!,
			alertEl: document.getElementById("toast-alert")!,
		};
	}

	function dismiss(): void {
		if (toastTimer !== undefined) {
			window.clearTimeout(toastTimer);
			toastTimer = undefined;
		}
		currentToast = null;
		render();
	}

	function render(): void {
		const { statusEl, alertEl } = ensureHost();
		const lang = getLang();
		if (!currentToast) {
			statusEl.innerHTML = "";
			alertEl.innerHTML = "";
			return;
		}
		if (currentToast.kind === "err") {
			statusEl.innerHTML = "";
			alertEl.innerHTML = `<div class="toast err">${icons.alertCircle()}<span>${esc(currentToast.text)}</span><button type="button" id="toast-dismiss-btn" class="toast-dismiss" aria-label="${esc(t(lang, "toast.dismiss"))}" title="${esc(t(lang, "toast.dismiss"))}">${icons.x()}</button></div>`;
			const dismissBtn = document.getElementById("toast-dismiss-btn");
			if (dismissBtn) dismissBtn.onclick = dismiss;
		} else {
			alertEl.innerHTML = "";
			statusEl.innerHTML = `<div class="toast ok">${icons.check()}<span>${esc(currentToast.text)}</span></div>`;
		}
	}

	function show(kind: "ok" | "err", text: string): void {
		if (toastTimer !== undefined) {
			window.clearTimeout(toastTimer);
			toastTimer = undefined;
		}
		currentToast = { kind, text };
		render();
		if (kind === "ok") {
			toastTimer = window.setTimeout(() => {
				currentToast = null;
				toastTimer = undefined;
				render();
			}, 3400);
		}
	}

	return {
		ensureHost: () => {
			ensureHost();
		},
		render,
		show,
		dismiss,
		hasError: () => currentToast?.kind === "err",
	};
}
