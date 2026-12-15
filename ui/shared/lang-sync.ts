import { parseLang, saveLang, type Lang } from "../i18n.js";
import { extractToolError } from "./dom.js";

export interface LanguageToolResult {
	isError?: boolean;
	content?: Array<{ type: string; text?: string }>;
	structuredContent?: Record<string, unknown>;
}

export interface LanguageToolClient {
	callServerTool: (params: { name: string; arguments?: Record<string, unknown> }) => Promise<LanguageToolResult>;
}

export interface LanguageSyncController {
	selectLanguage: (next: Lang) => void;
	onConnected: () => Promise<void>;
	syncFromServer: () => Promise<void>;
	applyServerLanguage: (raw: unknown, requestSeq?: number) => boolean;
	captureSeq: () => number;
}

export function createLanguageSyncController(deps: {
	client: LanguageToolClient;
	getLang: () => Lang;
	setLocalLang: (next: Lang) => void;
	persistLocal?: (lang: Lang) => void;
}): LanguageSyncController {
	const { client, getLang, setLocalLang, persistLocal = saveLang } = deps;
	let connected = false;
	let seq = 0;
	let flushing = false;
	let pendingSave: { lang: Lang; seq: number } | null = null;
	let unsavedLocalOverride = false;

	async function flushPendingSave(): Promise<void> {
		if (!connected || flushing) return;
		flushing = true;
		try {
			while (pendingSave) {
				const target = pendingSave;
				pendingSave = null;
				try {
					const res = await client.callServerTool({
						name: "sessions",
						arguments: { action: "set_ui_language", uiLanguage: target.lang },
					});
					const errMsg = extractToolError(res);
					if (errMsg) {
						if (target.seq === seq) unsavedLocalOverride = true;
					} else if (target.seq === seq) {
						unsavedLocalOverride = false;
					}
				} catch {
					if (target.seq === seq) unsavedLocalOverride = true;
				}
			}
		} finally {
			flushing = false;
		}
	}

	function selectLanguage(next: Lang): void {
		if (getLang() === next && !unsavedLocalOverride) return;
		seq += 1;
		persistLocal(next);
		if (getLang() !== next) {
			setLocalLang(next);
		}
		pendingSave = { lang: next, seq };
		if (connected) {
			void flushPendingSave();
		}
	}

	function applyServerLanguage(raw: unknown, requestSeq?: number): boolean {
		const parsed = parseLang(raw);
		if (!parsed) return false;
		if (flushing || pendingSave !== null || unsavedLocalOverride) return false;
		if (requestSeq !== undefined && requestSeq !== seq) return false;
		persistLocal(parsed);
		if (getLang() === parsed) return false;
		setLocalLang(parsed);
		return true;
	}

	async function syncFromServer(): Promise<void> {
		if (!connected || flushing || pendingSave !== null || unsavedLocalOverride) return;
		const reqSeq = seq;
		try {
			const res = await client.callServerTool({
				name: "sessions",
				arguments: { action: "get_ui_language" },
			});
			if (extractToolError(res)) return;
			const sc = res.structuredContent as { uiLanguage?: unknown } | undefined;
			applyServerLanguage(sc?.uiLanguage, reqSeq);
		} catch {
			// Ignore transient host/MCP fetch errors and preserve current UI language.
		}
	}

	async function onConnected(): Promise<void> {
		connected = true;
		if (pendingSave) {
			await flushPendingSave();
			return;
		}
		await syncFromServer();
	}

	function captureSeq(): number {
		return seq;
	}

	return {
		selectLanguage,
		onConnected,
		syncFromServer,
		applyServerLanguage,
		captureSeq,
	};
}
