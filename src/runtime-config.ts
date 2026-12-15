import fs from "node:fs";
import path from "node:path";
import type { IsolatedPaths } from "./runtime.js";
import type { UiLanguage, WorktreeMode } from "./types.js";

export interface RuntimeConfig {
	version: 1;
	worktreeMode: WorktreeMode;
	uiLanguage: UiLanguage;
}

export function isWorktreeMode(v: unknown): v is WorktreeMode {
	return v === "smart" || v === "in_place" || v === "always";
}

export function isUiLanguage(v: unknown): v is UiLanguage {
	return v === "en" || v === "zh";
}

export function injectUiLanguageIntoHtml(html: string, lang: UiLanguage): string {
	const htmlLang = lang === "zh" ? "zh-CN" : "en";
	return html.replace(/<html\b[^>]*>/i, `<html lang="${htmlLang}" data-ui-lang="${lang}">`);
}

function readJsonObject(filePath: string): Record<string, unknown> | undefined {
	if (!fs.existsSync(filePath)) return undefined;
	try {
		const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
			return parsed as Record<string, unknown>;
		}
	} catch {
		// Ignore malformed config and fall back to defaults.
	}
	return undefined;
}

function writeJsonAtomic(filePath: string, data: unknown): void {
	fs.mkdirSync(path.dirname(filePath), { recursive: true });
	const tmp = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
	try {
		fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
		fs.renameSync(tmp, filePath);
	} catch (err) {
		try {
			if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
		} catch {
			// Best-effort cleanup.
		}
		throw err;
	}
}

export class RuntimeConfigStore {
	private readonly configPath: string;

	constructor(paths: IsolatedPaths) {
		this.configPath = path.join(paths.dataDir, "runtime-config.json");
	}

	read(): RuntimeConfig {
		const raw = readJsonObject(this.configPath);
		const worktreeMode = raw && isWorktreeMode(raw.worktreeMode) ? raw.worktreeMode : "smart";
		const uiLanguage = raw && isUiLanguage(raw.uiLanguage) ? raw.uiLanguage : "en";
		return {
			version: 1,
			worktreeMode,
			uiLanguage,
		};
	}

	setWorktreeMode(mode: WorktreeMode): RuntimeConfig {
		if (!isWorktreeMode(mode)) {
			throw new Error(`Invalid worktreeMode: ${String(mode)}. Expected smart, in_place, or always.`);
		}
		const current = this.read();
		const next: RuntimeConfig = {
			version: 1,
			worktreeMode: mode,
			uiLanguage: current.uiLanguage,
		};
		writeJsonAtomic(this.configPath, next);
		return this.read();
	}

	setUiLanguage(lang: UiLanguage): RuntimeConfig {
		if (!isUiLanguage(lang)) {
			throw new Error(`Invalid uiLanguage: ${String(lang)}. Expected en or zh.`);
		}
		const current = this.read();
		const next: RuntimeConfig = {
			version: 1,
			worktreeMode: current.worktreeMode,
			uiLanguage: lang,
		};
		writeJsonAtomic(this.configPath, next);
		return this.read();
	}
}
