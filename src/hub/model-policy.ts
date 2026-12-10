import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import {
	type Api,
	clampThinkingLevel,
	getSupportedThinkingLevels,
	type Model,
} from "@earendil-works/pi-ai";
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import { modelKey, parseModelKey, type ModelConfig } from "../model-config.js";
import type { DefaultModelSource, ThinkingLevelValue } from "../types.js";

export const FALLBACK_REASONING_LEVELS: readonly ThinkingLevelValue[] = [
	"off",
	"low",
	"medium",
	"high",
	"xhigh",
	"max",
];

export function findModel(avail: readonly Model<Api>[], provider?: string, modelId?: string): Model<Api> {
	if (provider && modelId) {
		const m = avail.find((item) => item.provider === provider && item.id === modelId);
		if (!m) throw new Error(`Model not found: ${provider}/${modelId}`);
		return m;
	}
	if (provider && !modelId) {
		const m = avail.find((item) => item.provider === provider);
		if (!m) throw new Error(`Model not found for provider: ${provider}`);
		return m;
	}
	const target = (modelId ?? "").trim();
	if (!target) {
		throw new Error("Model ID is required.");
	}
	const byFullKey = avail.find((m) => modelKey(m.provider, m.id) === target);
	if (byFullKey) return byFullKey;
	const byId = avail.find((m) => m.id === target);
	if (byId) return byId;
	const parsed = parseModelKey(target);
	if (parsed) {
		const byParsed = avail.find((m) => m.provider === parsed.provider && m.id === parsed.model);
		if (byParsed) return byParsed;
	}
	throw new Error(`Available model not found matching: ${target}`);
}

export function resolveModelThinkingMeta(model: Model<Api>): {
	supportedThinkingLevels: ThinkingLevelValue[];
	thinkingLevelsExact: boolean;
} {
	if (!model.reasoning) {
		return { supportedThinkingLevels: ["off"], thinkingLevelsExact: true };
	}
	if (model.thinkingLevelMap && Object.keys(model.thinkingLevelMap).length > 0) {
		const levels = getSupportedThinkingLevels(model) as ThinkingLevelValue[];
		return {
			supportedThinkingLevels: levels.length > 0 ? levels : ["off"],
			thinkingLevelsExact: true,
		};
	}
	return {
		supportedThinkingLevels: [...FALLBACK_REASONING_LEVELS],
		thinkingLevelsExact: false,
	};
}

export function clampThinking(model: Model<Api> | undefined, thinkingLevel?: ThinkingLevelValue): ThinkingLevelValue {
	if (!model || !model.reasoning) return "off";
	const requested = thinkingLevel ?? "medium";
	if (model.thinkingLevelMap && Object.keys(model.thinkingLevelMap).length > 0) {
		return clampThinkingLevel(model, requested as ThinkingLevel) as ThinkingLevelValue;
	}
	return requested;
}

export function resolveEffectiveDefault(
	avail: readonly Model<Api>[],
	config: ModelConfig,
): {
	model: Model<Api> | undefined;
	source: DefaultModelSource;
	thinkingLevel: ThinkingLevelValue;
} {
	const disabledSet = new Set(config.disabledModels);
	const enabledAvail = avail.filter((m) => !disabledSet.has(modelKey(m.provider, m.id)));

	let model: Model<Api> | undefined;
	let source: DefaultModelSource = "none";

	if (config.defaultModel) {
		const configured = enabledAvail.find(
			(m) => m.provider === config.defaultModel!.provider && m.id === config.defaultModel!.model,
		);
		if (configured) {
			model = configured;
			source = "configured";
		}
	}

	if (!model && enabledAvail.length > 0) {
		model = enabledAvail[0];
		source = "fallback";
	}

	const rawThinking: ThinkingLevelValue = config.defaultThinkingLevel ?? (model?.reasoning ? "medium" : "off");
	const thinkingLevel = model ? clampThinking(model, rawThinking) : rawThinking;
	return { model, source, thinkingLevel };
}

export async function applyModelToSession(
	session: AgentSession,
	target: Model<Api>,
	thinkingLevel: ThinkingLevelValue,
): Promise<void> {
	if (!session.model || session.model.provider !== target.provider || session.model.id !== target.id) {
		await session.setModel(target);
	}
	if (session.thinkingLevel !== thinkingLevel) {
		session.setThinkingLevel(thinkingLevel as ThinkingLevel);
	}
}

export function resolveTargetModelForRun(
	avail: readonly Model<Api>[],
	config: ModelConfig,
	cid: string,
	opts: { provider?: string; model?: string; thinkingLevel?: ThinkingLevel },
): { targetModel: Model<Api>; effectiveThinking: ThinkingLevel } {
	const disabledSet = new Set(config.disabledModels);
	const effectiveDefault = resolveEffectiveDefault(avail, config);

	let targetModel: Model<Api> | undefined;
	let usingOverride = false;
	let overrideThinking: ThinkingLevelValue | undefined;

	if (opts.provider || opts.model) {
		if (opts.provider && !opts.model) {
			const enabledInProvider = avail.find(
				(m) => m.provider === opts.provider && !disabledSet.has(modelKey(m.provider, m.id)),
			);
			if (enabledInProvider) {
				targetModel = enabledInProvider;
			} else {
				const anyInProvider = avail.find((m) => m.provider === opts.provider);
				if (anyInProvider) {
					const k = modelKey(anyInProvider.provider, anyInProvider.id);
					throw new Error(`Model ${k} is disabled in Pi Partner settings. Enable it first or choose an enabled model.`);
				}
				throw new Error(`Model not found for provider: ${opts.provider}`);
			}
		} else {
			const found = findModel(avail, opts.provider, opts.model);
			const k = modelKey(found.provider, found.id);
			if (disabledSet.has(k)) {
				throw new Error(`Model ${k} is disabled in Pi Partner settings. Enable it first or choose an enabled model.`);
			}
			targetModel = found;
		}
	} else {
		const ov = config.sessionOverrides[cid];
		if (ov) {
			const ovKey = modelKey(ov.provider, ov.model);
			if (!disabledSet.has(ovKey)) {
				const foundOv = avail.find((m) => m.provider === ov.provider && m.id === ov.model);
				if (foundOv) {
					targetModel = foundOv;
					usingOverride = true;
					overrideThinking = ov.thinkingLevel;
				}
			}
		}
		if (!targetModel) {
			targetModel = effectiveDefault.model;
		}
	}

	if (!targetModel) {
		if (avail.length === 0) {
			throw new Error("No authenticated Pi model available. Configure a model/key in ~/.pi/agent/models.json or auth.json.");
		}
		throw new Error("All configured Pi models are disabled. Enable at least one model in Pi Partner.");
	}

	const rawThinking: ThinkingLevelValue =
		(opts.thinkingLevel as ThinkingLevelValue | undefined) ??
		(usingOverride ? overrideThinking : undefined) ??
		config.defaultThinkingLevel ??
		(targetModel.reasoning ? "medium" : "off");
	const effectiveThinking = clampThinking(targetModel, rawThinking) as ThinkingLevel;

	return { targetModel, effectiveThinking };
}
