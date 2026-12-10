import fs from "node:fs";
import path from "node:path";
import type { IsolatedPaths } from "./runtime.js";
import type { ThinkingLevelValue } from "./types.js";

export const VALID_THINKING_LEVELS: readonly ThinkingLevelValue[] = [
	"off",
	"minimal",
	"low",
	"medium",
	"high",
	"xhigh",
	"max",
];

const THINKING_SET = new Set<string>(VALID_THINKING_LEVELS);

export function isThinkingLevel(v: unknown): v is ThinkingLevelValue {
	return typeof v === "string" && THINKING_SET.has(v);
}

export function modelKey(provider: string, id: string): string {
	return `${provider}/${id}`;
}

export function parseModelKey(key: string): { provider: string; model: string } | undefined {
	const trimmed = key.trim();
	const idx = trimmed.indexOf("/");
	if (idx <= 0 || idx >= trimmed.length - 1) return undefined;
	return {
		provider: trimmed.slice(0, idx),
		model: trimmed.slice(idx + 1),
	};
}

export interface ModelRef {
	provider: string;
	model: string;
}

export interface SessionModelOverride {
	provider: string;
	model: string;
	thinkingLevel?: ThinkingLevelValue;
	updatedAt: string;
}

export interface ModelConfig {
	version: 1;
	defaultModel?: ModelRef;
	defaultThinkingLevel?: ThinkingLevelValue;
	disabledModels: string[];
	sessionOverrides: Record<string, SessionModelOverride>;
}

function readJsonObject(filePath: string): Record<string, unknown> | undefined {
	if (!fs.existsSync(filePath)) return undefined;
	try {
		const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
			return parsed as Record<string, unknown>;
		}
	} catch {
		// Ignore malformed JSON and treat as absent.
	}
	return undefined;
}

function writeJsonAtomic(filePath: string, data: unknown): void {
	fs.mkdirSync(path.dirname(filePath), { recursive: true });
	const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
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

function normalizeModelRef(raw: unknown): ModelRef | undefined {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	const obj = raw as Record<string, unknown>;
	if (typeof obj.provider !== "string" || typeof obj.model !== "string") return undefined;
	const provider = obj.provider.trim();
	const model = obj.model.trim();
	if (!provider || !model) return undefined;
	return { provider, model };
}

function dedupeStrings(values: unknown): string[] {
	if (!Array.isArray(values)) return [];
	const seen = new Set<string>();
	const out: string[] = [];
	for (const item of values) {
		if (typeof item !== "string") continue;
		const trimmed = item.trim();
		if (!trimmed || seen.has(trimmed)) continue;
		seen.add(trimmed);
		out.push(trimmed);
	}
	return out;
}

function normalizeConfig(raw: Record<string, unknown>): ModelConfig {
	const defaultModel = normalizeModelRef(raw.defaultModel);
	const defaultThinkingLevel = isThinkingLevel(raw.defaultThinkingLevel) ? raw.defaultThinkingLevel : undefined;
	const disabledModels = dedupeStrings(raw.disabledModels);

	const sessionOverrides: Record<string, SessionModelOverride> = {};
	if (raw.sessionOverrides && typeof raw.sessionOverrides === "object" && !Array.isArray(raw.sessionOverrides)) {
		for (const [cid, entry] of Object.entries(raw.sessionOverrides as Record<string, unknown>)) {
			if (!cid || !entry || typeof entry !== "object" || Array.isArray(entry)) continue;
			const obj = entry as Record<string, unknown>;
			const ref = normalizeModelRef(obj);
			if (!ref) continue;
			const thinkingLevel = isThinkingLevel(obj.thinkingLevel) ? obj.thinkingLevel : undefined;
			const updatedAt = typeof obj.updatedAt === "string" && obj.updatedAt ? obj.updatedAt : new Date().toISOString();
			sessionOverrides[cid] = {
				provider: ref.provider,
				model: ref.model,
				...(thinkingLevel ? { thinkingLevel } : {}),
				updatedAt,
			};
		}
	}

	return {
		version: 1,
		...(defaultModel ? { defaultModel } : {}),
		...(defaultThinkingLevel ? { defaultThinkingLevel } : {}),
		disabledModels,
		sessionOverrides,
	};
}

export class ModelConfigStore {
	private readonly configPath: string;
	private readonly localSettingsPath: string;
	private readonly hostSettingsPath: string;

	constructor(private readonly paths: IsolatedPaths) {
		this.configPath = path.join(paths.dataDir, "model-config.json");
		this.localSettingsPath = path.join(paths.agentDir, "settings.json");
		this.hostSettingsPath = path.join(paths.hostDir, "settings.json");
	}

	read(): ModelConfig {
		const existing = readJsonObject(this.configPath);
		if (existing) {
			return normalizeConfig(existing);
		}

		// Seed read-only from isolated settings.json if present, else host ~/.pi/agent/settings.json.
		const seedSource = readJsonObject(this.localSettingsPath) ?? readJsonObject(this.hostSettingsPath);
		let defaultModel: ModelRef | undefined;
		let defaultThinkingLevel: ThinkingLevelValue | undefined;

		if (seedSource) {
			const provider = typeof seedSource.defaultProvider === "string" ? seedSource.defaultProvider.trim() : "";
			const model = typeof seedSource.defaultModel === "string" ? seedSource.defaultModel.trim() : "";
			if (provider && model) {
				defaultModel = { provider, model };
			}
			if (isThinkingLevel(seedSource.defaultThinkingLevel)) {
				defaultThinkingLevel = seedSource.defaultThinkingLevel;
			}
		}

		return {
			version: 1,
			...(defaultModel ? { defaultModel } : {}),
			...(defaultThinkingLevel ? { defaultThinkingLevel } : {}),
			disabledModels: [],
			sessionOverrides: {},
		};
	}

	write(config: ModelConfig): void {
		const normalized = normalizeConfig(config as unknown as Record<string, unknown>);
		writeJsonAtomic(this.configPath, normalized);

		// Sync defaultProvider, defaultModel, defaultThinkingLevel to isolated agent/settings.json
		// while preserving any unrelated keys and never touching host ~/.pi/agent/settings.json.
		const currentSettings = readJsonObject(this.localSettingsPath) ?? {};
		const nextSettings: Record<string, unknown> = { ...currentSettings };
		if (normalized.defaultModel) {
			nextSettings.defaultProvider = normalized.defaultModel.provider;
			nextSettings.defaultModel = normalized.defaultModel.model;
		} else {
			delete nextSettings.defaultProvider;
			delete nextSettings.defaultModel;
		}
		if (normalized.defaultThinkingLevel) {
			nextSettings.defaultThinkingLevel = normalized.defaultThinkingLevel;
		} else {
			delete nextSettings.defaultThinkingLevel;
		}
		writeJsonAtomic(this.localSettingsPath, nextSettings);
	}

	setDefault(opts: {
		provider?: string;
		model?: string;
		thinkingLevel?: ThinkingLevelValue;
	}): { config: ModelConfig; autoEnabled: boolean } {
		const config = this.read();
		let autoEnabled = false;

		if (opts.provider && opts.model) {
			config.defaultModel = { provider: opts.provider, model: opts.model };
			const key = modelKey(opts.provider, opts.model);
			const nextDisabled = config.disabledModels.filter((k) => k !== key);
			if (nextDisabled.length !== config.disabledModels.length) {
				config.disabledModels = nextDisabled;
				autoEnabled = true;
			}
		}

		if (opts.thinkingLevel !== undefined) {
			config.defaultThinkingLevel = opts.thinkingLevel;
		}

		this.write(config);
		return { config: this.read(), autoEnabled };
	}

	setSessionOverride(
		cid: string,
		override: { provider: string; model: string; thinkingLevel?: ThinkingLevelValue },
	): ModelConfig {
		const config = this.read();
		config.sessionOverrides[cid] = {
			provider: override.provider,
			model: override.model,
			...(override.thinkingLevel !== undefined ? { thinkingLevel: override.thinkingLevel } : {}),
			updatedAt: new Date().toISOString(),
		};
		this.write(config);
		return this.read();
	}

	clearSessionOverride(cid: string): { config: ModelConfig; existed: boolean } {
		const config = this.read();
		const existed = Object.prototype.hasOwnProperty.call(config.sessionOverrides, cid);
		if (!existed) {
			return { config, existed: false };
		}
		delete config.sessionOverrides[cid];
		this.write(config);
		return { config: this.read(), existed: true };
	}

	updateDisabledModels(
		disabledModels: string[],
		enabledFallback?: ModelRef,
	): { config: ModelConfig; defaultChangedTo?: string | null; clearedOverrides: string[] } {
		const config = this.read();
		const deduped = dedupeStrings(disabledModels);
		const disabledSet = new Set(deduped);

		let defaultChangedTo: string | null | undefined;
		if (config.defaultModel) {
			const currentDefaultKey = modelKey(config.defaultModel.provider, config.defaultModel.model);
			if (disabledSet.has(currentDefaultKey)) {
				if (enabledFallback && !disabledSet.has(modelKey(enabledFallback.provider, enabledFallback.model))) {
					config.defaultModel = { provider: enabledFallback.provider, model: enabledFallback.model };
					defaultChangedTo = modelKey(enabledFallback.provider, enabledFallback.model);
				} else {
					delete config.defaultModel;
					defaultChangedTo = null;
				}
			}
		}

		const clearedOverrides: string[] = [];
		for (const [cid, ov] of Object.entries(config.sessionOverrides)) {
			if (disabledSet.has(modelKey(ov.provider, ov.model))) {
				delete config.sessionOverrides[cid];
				clearedOverrides.push(cid);
			}
		}

		config.disabledModels = deduped;
		this.write(config);
		return { config: this.read(), defaultChangedTo, clearedOverrides };
	}
}
