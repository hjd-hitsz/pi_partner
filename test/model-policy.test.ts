import type { Api, Model } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import { clampThinking, findModel, resolveModelThinkingMeta } from "../src/hub/model-policy.js";

function makeModel(overrides: Partial<Model<Api>>): Model<Api> {
	return {
		id: "test-model",
		name: "Test Model",
		api: "openai-completions",
		provider: "test-provider",
		baseUrl: "http://127.0.0.1:8080/v1",
		reasoning: false,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 32768,
		maxTokens: 2048,
		...overrides,
	};
}

describe("hub/model-policy", () => {
	it("resolves exact non-reasoning thinking levels as ['off']", () => {
		const nonReasoning = makeModel({ id: "gpt-4.1-mini", reasoning: false });
		expect(resolveModelThinkingMeta(nonReasoning)).toEqual({
			supportedThinkingLevels: ["off"],
			thinkingLevelsExact: true,
		});
		expect(clampThinking(nonReasoning, "high")).toBe("off");
	});

	it("resolves exact thinking levels and clamps to supported levels when thinkingLevelMap is present", () => {
		const glmExact = makeModel({
			provider: "fireworks",
			id: "glm-5.3",
			reasoning: true,
			thinkingLevelMap: {
				off: null,
				minimal: null,
				low: "low",
				medium: null,
				high: "high",
				max: "max",
			},
		});
		expect(resolveModelThinkingMeta(glmExact)).toEqual({
			supportedThinkingLevels: ["low", "high", "max"],
			thinkingLevelsExact: true,
		});
		expect(clampThinking(glmExact, "medium")).toBe("high");
		expect(clampThinking(glmExact, "off")).toBe("low");
		expect(clampThinking(glmExact, "max")).toBe("max");
	});

	it("falls back to full range ['off', 'low', 'medium', 'high', 'xhigh', 'max'] for reasoning models without thinkingLevelMap", () => {
		const customReasoning = makeModel({
			provider: "local",
			id: "deepseek-r1",
			reasoning: true,
		});
		expect(resolveModelThinkingMeta(customReasoning)).toEqual({
			supportedThinkingLevels: ["off", "low", "medium", "high", "xhigh", "max"],
			thinkingLevelsExact: false,
		});
		expect(clampThinking(customReasoning, "max")).toBe("max");
	});

	it("finds models by provider/id, key, or bare id", () => {
		const avail = [
			makeModel({ provider: "openai", id: "gpt-5" }),
			makeModel({ provider: "openrouter", id: "anthropic/claude-opus-4-6" }),
		];
		expect(findModel(avail, "openai", "gpt-5").id).toBe("gpt-5");
		expect(findModel(avail, undefined, "openrouter/anthropic/claude-opus-4-6").provider).toBe("openrouter");
		expect(findModel(avail, undefined, "gpt-5").provider).toBe("openai");
	});
});
