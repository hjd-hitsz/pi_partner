import type { ModelInfo, ThinkingLevelValue } from "../../src/types.js";

export const THINKING_RANK: readonly ThinkingLevelValue[] = [
	"off",
	"minimal",
	"low",
	"medium",
	"high",
	"xhigh",
	"max",
];

export const FALLBACK_THINKING_LEVELS: readonly ThinkingLevelValue[] = [
	"off",
	"low",
	"medium",
	"high",
	"xhigh",
	"max",
];

export function resolveThinkingCapabilities(
	allModels: readonly ModelInfo[],
	modelKey: string,
): {
	levels: readonly ThinkingLevelValue[];
	exact: boolean;
	reasoning: boolean;
} {
	const meta = allModels.find((m) => m.key === modelKey);
	if (!meta) {
		return { levels: FALLBACK_THINKING_LEVELS, exact: false, reasoning: true };
	}
	if (!meta.reasoning) {
		return { levels: ["off"], exact: true, reasoning: false };
	}
	const levels =
		Array.isArray(meta.supportedThinkingLevels) && meta.supportedThinkingLevels.length > 0
			? meta.supportedThinkingLevels
			: FALLBACK_THINKING_LEVELS;
	return {
		levels,
		exact: Boolean(meta.thinkingLevelsExact),
		reasoning: true,
	};
}

export function clampThinkingToSupported(
	level: ThinkingLevelValue,
	supported: readonly ThinkingLevelValue[],
): ThinkingLevelValue {
	if (!supported.length) return "off";
	if (supported.includes(level)) return level;
	if (supported.length === 1) return supported[0];
	const targetRank = THINKING_RANK.indexOf(level);
	if (targetRank < 0) return supported[0];
	let bestLower: ThinkingLevelValue | undefined;
	let bestHigher: ThinkingLevelValue | undefined;
	for (const cand of supported) {
		const r = THINKING_RANK.indexOf(cand);
		if (r <= targetRank) bestLower = cand;
		else if (!bestHigher) bestHigher = cand;
	}
	return bestLower ?? bestHigher ?? supported[0];
}
