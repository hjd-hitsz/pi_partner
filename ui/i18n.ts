import { enMessages, type MessageKey } from "./i18n/en.js";
import { zhMessages } from "./i18n/zh.js";

export type Lang = "en" | "zh";
export type { MessageKey };
export { enMessages, zhMessages };

export const LANG_STORAGE_KEY = "pi-partner:ui-lang";

export const MESSAGES = {
	en: enMessages,
	zh: zhMessages,
} as const satisfies Record<Lang, Record<MessageKey, string>>;

export function parseLang(value: unknown): Lang | undefined {
	return value === "zh" || value === "en" ? value : undefined;
}

export interface InitialLangDocument {
	documentElement?: {
		dataset?: { uiLang?: string };
		getAttribute?: (name: string) => string | null;
	} | null;
}

export function getInitialLang(
	storage?: Pick<Storage, "getItem"> | null,
	doc?: InitialLangDocument | null,
): Lang {
	try {
		const store = storage === undefined ? (typeof window !== "undefined" ? window.localStorage : null) : storage;
		const saved = parseLang(store?.getItem(LANG_STORAGE_KEY));
		if (saved) return saved;
	} catch {
		// Sandboxed iframes may block localStorage access.
	}
	try {
		const d = doc === undefined ? (typeof document !== "undefined" ? document : null) : doc;
		const attr = d?.documentElement?.dataset?.uiLang ?? d?.documentElement?.getAttribute?.("data-ui-lang");
		const fromDoc = parseLang(attr);
		if (fromDoc) return fromDoc;
	} catch {
		// Ignore restricted document access.
	}
	return "en";
}

export function saveLang(lang: Lang, storage?: Pick<Storage, "setItem"> | null): void {
	try {
		const store = storage === undefined ? (typeof window !== "undefined" ? window.localStorage : null) : storage;
		store?.setItem(LANG_STORAGE_KEY, lang);
	} catch {
		// Ignore storage blocks inside restricted sandboxes.
	}
}

export function applyDocumentLang(lang: Lang, titleKey: MessageKey): void {
	if (typeof document === "undefined") return;
	document.documentElement.lang = lang === "zh" ? "zh-CN" : "en";
	document.title = t(lang, titleKey);
}

export function t(lang: Lang, key: MessageKey, params?: Record<string, string | number>): string {
	const raw = MESSAGES[lang]?.[key] ?? enMessages[key] ?? key;
	if (!params) return raw;
	return raw.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name: string) => {
		const value = params[name];
		return value === undefined ? match : String(value);
	});
}

export function formatCompactNumber(n: number | undefined | null): string {
	if (typeof n !== "number" || !Number.isFinite(n)) return "0";
	if (n < 1000) return String(Math.round(n));
	if (n < 100_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k`;
	if (n < 1_000_000) return `${Math.round(n / 1000)}k`;
	return `${(n / 1_000_000).toFixed(2).replace(/\.?0+$/, "")}M`;
}

export function formatSpanMs(ms: number): string {
	const safeMs = Math.max(0, Math.round(ms));
	if (safeMs < 1000) return `${safeMs}ms`;
	const secs = Math.floor(safeMs / 1000);
	if (secs < 60) return `${secs}s`;
	const mins = Math.floor(secs / 60);
	const remSecs = secs % 60;
	if (mins < 60) return `${mins}m ${remSecs}s`;
	const hrs = Math.floor(mins / 60);
	return `${hrs}h ${mins % 60}m`;
}

export function formatDuration(startedAt: string, endedAt?: string, lang: Lang = "en"): string {
	const start = Date.parse(startedAt);
	if (Number.isNaN(start)) return lang === "zh" ? "0秒" : "0s";
	const end = endedAt ? Date.parse(endedAt) : Date.now();
	const secs = Math.max(0, Math.round((end - start) / 1000));
	if (lang === "zh") {
		if (secs < 60) return `${secs}秒`;
		const mins = Math.floor(secs / 60);
		const rem = secs % 60;
		if (mins < 60) return rem ? `${mins}分${rem}秒` : `${mins}分`;
		const hrs = Math.floor(mins / 60);
		return `${hrs}小时${mins % 60}分`;
	}
	if (secs < 60) return `${secs}s`;
	const mins = Math.floor(secs / 60);
	const rem = secs % 60;
	if (mins < 60) return `${mins}m ${rem}s`;
	const hrs = Math.floor(mins / 60);
	return `${hrs}h ${mins % 60}m`;
}

export function formatRelativeTime(iso: string, lang: Lang = "en"): string {
	const ts = Date.parse(iso);
	if (Number.isNaN(ts)) return "";
	const diffSec = Math.max(0, Math.round((Date.now() - ts) / 1000));
	if (diffSec < 10) return t(lang, "time.justNow");
	if (diffSec < 60) return t(lang, "time.secsAgo", { n: diffSec });
	const mins = Math.floor(diffSec / 60);
	if (mins < 60) return t(lang, "time.minsAgo", { n: mins });
	const hours = Math.floor(mins / 60);
	if (hours < 24) return t(lang, "time.hoursAgo", { n: hours });
	return t(lang, "time.daysAgo", { n: Math.floor(hours / 24) });
}

export function formatHeartbeatAge(iso: string, lang: Lang = "en"): string {
	const ts = Date.parse(iso);
	if (Number.isNaN(ts)) return "";
	const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
	if (diffSec < 3) return t(lang, "time.justNow");
	if (diffSec < 60) return t(lang, "time.secsAgo", { n: diffSec });
	return formatRelativeTime(iso, lang);
}

export function formatStatus(status: string | undefined, lang: Lang): string {
	switch (status) {
		case "running":
			return t(lang, "status.running");
		case "completed":
			return t(lang, "status.completed");
		case "failed":
			return t(lang, "status.failed");
		case "aborted":
			return t(lang, "status.aborted");
		case "done":
			return t(lang, "status.done");
		case "error":
			return t(lang, "status.error");
		case "ready":
		default:
			return t(lang, "status.ready");
	}
}

export function formatThinkingLevel(level: string | undefined, lang: Lang): string {
	switch (level) {
		case "off":
			return t(lang, "thinking.off");
		case "minimal":
			return t(lang, "thinking.minimal");
		case "low":
			return t(lang, "thinking.low");
		case "medium":
			return t(lang, "thinking.medium");
		case "high":
			return t(lang, "thinking.high");
		case "xhigh":
			return t(lang, "thinking.xhigh");
		case "max":
			return t(lang, "thinking.max");
		default:
			return level || t(lang, "thinking.off");
	}
}

export function formatRole(role: string | undefined, lang: Lang): string {
	switch (role) {
		case "user":
			return t(lang, "role.user");
		case "assistant":
			return t(lang, "role.assistant");
		case "tool":
			return t(lang, "role.tool");
		case "toolResult":
			return t(lang, "role.toolResult");
		case "system":
			return t(lang, "role.system");
		default:
			return role || t(lang, "role.system");
	}
}
