import type { Api, Model } from "@earendil-works/pi-ai";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { ModelConfigStore, modelKey, type ModelRef } from "../model-config.js";
import type { ModelInfo, ModelsSnapshot, ThinkingLevelValue } from "../types.js";
import {
	applyModelToSession,
	clampThinking,
	findModel,
	resolveEffectiveDefault,
	resolveModelThinkingMeta,
} from "./model-policy.js";
import type { ManagedSession } from "./session-helpers.js";

function resolveDisabledKey(avail: readonly Model<Api>[], allKeySet: Set<string>, raw: string): string | undefined {
	const trimmed = raw.trim();
	if (!trimmed) return undefined;
	if (allKeySet.has(trimmed)) return trimmed;
	const match = avail.find((m) => m.id === trimmed);
	return match ? modelKey(match.provider, match.id) : trimmed;
}

export class ModelService {
	constructor(
		private deps: {
			getModelRuntime: () => Promise<ModelRuntime>;
			modelConfig: ModelConfigStore;
			listManagedSessions: () => ManagedSession[];
			resolveConversationId: (conversationId?: string) => string;
		},
	) {}

	async getModelsSnapshot(opts?: { includeDisabled?: boolean }): Promise<ModelsSnapshot> {
		const mr = await this.deps.getModelRuntime();
		const avail = await mr.getAvailable();
		const config = this.deps.modelConfig.read();
		const disabledSet = new Set(config.disabledModels);
		const effectiveDefault = resolveEffectiveDefault(avail, config);
		const defaultKey = effectiveDefault.model
			? modelKey(effectiveDefault.model.provider, effectiveDefault.model.id)
			: undefined;
		const configuredDefaultModel = config.defaultModel
			? modelKey(config.defaultModel.provider, config.defaultModel.model)
			: undefined;

		const allInfos: ModelInfo[] = avail.map((m) => {
			const key = modelKey(m.provider, m.id);
			const thinkingMeta = resolveModelThinkingMeta(m);
			return {
				provider: m.provider,
				id: m.id,
				key,
				name: m.name,
				reasoning: m.reasoning,
				supportedThinkingLevels: thinkingMeta.supportedThinkingLevels,
				thinkingLevelsExact: thinkingMeta.thinkingLevelsExact,
				contextWindow: m.contextWindow,
				enabled: !disabledSet.has(key),
				isDefault: key === defaultKey,
			};
		});

		const enabledCount = allInfos.filter((m) => m.enabled).length;
		const models = opts?.includeDisabled ? allInfos : allInfos.filter((m) => m.enabled);

		return {
			models,
			defaultModel: defaultKey,
			configuredDefaultModel,
			defaultSource: effectiveDefault.source,
			defaultThinkingLevel: effectiveDefault.thinkingLevel,
			enabledCount,
			totalCount: allInfos.length,
			disabledModels: config.disabledModels,
		};
	}

	async listModels(opts?: { includeDisabled?: boolean }): Promise<ModelInfo[]> {
		return (await this.getModelsSnapshot(opts)).models;
	}

	async setDefaultModel(opts: {
		provider?: string;
		model?: string;
		thinkingLevel?: ThinkingLevelValue;
	}) {
		if (!opts.provider && !opts.model && opts.thinkingLevel === undefined) {
			throw new Error("Provide model (with optional provider) and/or thinkingLevel for action='set_default'.");
		}
		const mr = await this.deps.getModelRuntime();
		const avail = await mr.getAvailable();

		let resolvedModel: Model<Api> | undefined;
		if (opts.provider || opts.model) {
			if (!opts.model) {
				throw new Error("model is required when provider is specified for action='set_default'.");
			}
			resolvedModel = findModel(avail, opts.provider, opts.model);
		}

		const { config, autoEnabled } = this.deps.modelConfig.setDefault({
			provider: resolvedModel?.provider,
			model: resolvedModel?.id,
			thinkingLevel: opts.thinkingLevel,
		});
		const effectiveDefault = resolveEffectiveDefault(avail, config);

		if (effectiveDefault.model) {
			for (const entry of this.deps.listManagedSessions()) {
				if (entry.session.isStreaming || config.sessionOverrides[entry.conversationId]) continue;
				await applyModelToSession(entry.session, effectiveDefault.model, effectiveDefault.thinkingLevel);
			}
		}

		return {
			defaultModel: effectiveDefault.model
				? modelKey(effectiveDefault.model.provider, effectiveDefault.model.id)
				: undefined,
			defaultProvider: effectiveDefault.model?.provider,
			defaultModelId: effectiveDefault.model?.id,
			defaultThinkingLevel: effectiveDefault.thinkingLevel,
			defaultSource: effectiveDefault.source,
			autoEnabled,
		};
	}

	async setModel(
		conversationId: string | undefined,
		provider: string | undefined,
		modelId: string,
		thinkingLevel?: ThinkingLevelValue,
	) {
		const cid = this.deps.resolveConversationId(conversationId);
		const mr = await this.deps.getModelRuntime();
		const avail = await mr.getAvailable();
		const target = findModel(avail, provider, modelId);
		const key = modelKey(target.provider, target.id);
		const configBefore = this.deps.modelConfig.read();

		if (configBefore.disabledModels.includes(key)) {
			throw new Error(`Model ${key} is disabled in Pi Partner settings. Enable it first or choose an enabled model.`);
		}

		const effectiveDefault = resolveEffectiveDefault(avail, configBefore);
		const effectiveThinking = clampThinking(
			target,
			thinkingLevel ?? configBefore.defaultThinkingLevel ?? effectiveDefault.thinkingLevel,
		);

		this.deps.modelConfig.setSessionOverride(cid, {
			provider: target.provider,
			model: target.id,
			...(thinkingLevel !== undefined ? { thinkingLevel: effectiveThinking } : {}),
		});

		for (const entry of this.deps.listManagedSessions()) {
			if (entry.conversationId === cid && !entry.session.isStreaming) {
				await applyModelToSession(entry.session, target, effectiveThinking);
			}
		}

		return {
			conversationId: cid,
			model: key,
			thinkingLevel: effectiveThinking,
			modelSource: "override" as const,
		};
	}

	async clearSessionModel(conversationId?: string) {
		const cid = this.deps.resolveConversationId(conversationId);
		const { config, existed } = this.deps.modelConfig.clearSessionOverride(cid);
		const mr = await this.deps.getModelRuntime();
		const avail = await mr.getAvailable();
		const effectiveDefault = resolveEffectiveDefault(avail, config);

		for (const entry of this.deps.listManagedSessions()) {
			if (entry.conversationId === cid && !entry.session.isStreaming && effectiveDefault.model) {
				await applyModelToSession(entry.session, effectiveDefault.model, effectiveDefault.thinkingLevel);
			}
		}

		return {
			conversationId: cid,
			model: effectiveDefault.model
				? modelKey(effectiveDefault.model.provider, effectiveDefault.model.id)
				: undefined,
			thinkingLevel: effectiveDefault.thinkingLevel,
			modelSource: "default" as const,
			cleared: existed,
		};
	}

	async setEnabledModels(opts: {
		provider?: string;
		model?: string;
		enabled?: boolean;
		enable?: string[];
		disable?: string[];
		enabledModels?: string[];
		disabledModels?: string[];
	}) {
		const mr = await this.deps.getModelRuntime();
		const avail = await mr.getAvailable();
		const allKeys = avail.map((m) => modelKey(m.provider, m.id));
		const allKeySet = new Set(allKeys);
		const currentConfig = this.deps.modelConfig.read();
		const nextDisabled = new Set<string>(currentConfig.disabledModels);
		let mutated = false;

		const resolveExplicitKey = (raw: string, explicitProvider?: string): string => {
			const found = findModel(avail, explicitProvider, raw);
			return modelKey(found.provider, found.id);
		};

		if (opts.enabledModels !== undefined) {
			mutated = true;
			const allowSet = new Set(opts.enabledModels.map((item) => resolveExplicitKey(item)));
			nextDisabled.clear();
			for (const k of allKeys) {
				if (!allowSet.has(k)) nextDisabled.add(k);
			}
		}

		if (opts.disabledModels !== undefined) {
			mutated = true;
			nextDisabled.clear();
			for (const item of opts.disabledModels) {
				const resolved = resolveDisabledKey(avail, allKeySet, item);
				if (resolved) nextDisabled.add(resolved);
			}
		}

		if (opts.enable !== undefined) {
			mutated = true;
			for (const item of opts.enable) {
				nextDisabled.delete(resolveExplicitKey(item));
			}
		}

		if (opts.disable !== undefined) {
			mutated = true;
			for (const item of opts.disable) {
				const resolved = resolveDisabledKey(avail, allKeySet, item);
				if (resolved) nextDisabled.add(resolved);
			}
		}

		if (opts.model !== undefined) {
			if (opts.enabled === undefined) {
				throw new Error("enabled boolean is required when toggling a model.");
			}
			mutated = true;
			const key = resolveExplicitKey(opts.model, opts.provider);
			if (opts.enabled) nextDisabled.delete(key);
			else nextDisabled.add(key);
		} else if (opts.provider !== undefined) {
			if (opts.enabled === undefined) {
				throw new Error("enabled boolean is required when toggling a provider.");
			}
			mutated = true;
			const matching = avail.filter((m) => m.provider === opts.provider);
			if (matching.length === 0) {
				throw new Error(`Provider not found or has no available models: ${opts.provider}`);
			}
			for (const m of matching) {
				const key = modelKey(m.provider, m.id);
				if (opts.enabled) nextDisabled.delete(key);
				else nextDisabled.add(key);
			}
		}

		if (!mutated) {
			throw new Error("Specify enabledModels, disabledModels, enable, disable, or (provider/model + enabled) for action='set_enabled'.");
		}

		const firstEnabled = avail.find((m) => !nextDisabled.has(modelKey(m.provider, m.id)));
		const enabledFallback: ModelRef | undefined = firstEnabled
			? { provider: firstEnabled.provider, model: firstEnabled.id }
			: undefined;

		const { config, defaultChangedTo, clearedOverrides } = this.deps.modelConfig.updateDisabledModels(
			[...nextDisabled],
			enabledFallback,
		);

		const effectiveDefault = resolveEffectiveDefault(avail, config);
		if (effectiveDefault.model) {
			const clearedSet = new Set(clearedOverrides);
			for (const entry of this.deps.listManagedSessions()) {
				if (entry.session.isStreaming) continue;
				const cid = entry.conversationId;
				const affectedByDefault = defaultChangedTo !== undefined && !config.sessionOverrides[cid];
				const affectedByClear = clearedSet.has(cid);
				if (!affectedByDefault && !affectedByClear) continue;
				await applyModelToSession(entry.session, effectiveDefault.model, effectiveDefault.thinkingLevel);
			}
		}

		const snapshot = await this.getModelsSnapshot({ includeDisabled: true });
		return {
			...snapshot,
			defaultChangedTo,
			clearedOverrides,
		};
	}
}
