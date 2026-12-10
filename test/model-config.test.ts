import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ModelConfigStore, isThinkingLevel, modelKey, parseModelKey } from "../src/model-config.js";
import type { IsolatedPaths } from "../src/runtime.js";

function createTestPaths(): { paths: IsolatedPaths; cleanup: () => void } {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-partner-mcfg-"));
	const dataDir = path.join(root, "data");
	const agentDir = path.join(dataDir, "agent");
	const sessionsDir = path.join(dataDir, "sessions");
	const logsDir = path.join(dataDir, "logs");
	const hostDir = path.join(root, "host");
	for (const d of [agentDir, sessionsDir, logsDir, hostDir]) {
		fs.mkdirSync(d, { recursive: true });
	}
	return {
		paths: { dataDir, agentDir, sessionsDir, logsDir, hostDir },
		cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
	};
}

describe("modelKey & parseModelKey helpers", () => {
	it("splits only on the first slash so model IDs containing slashes stay intact", () => {
		const key = modelKey("openrouter", "anthropic/claude-sonnet-4");
		expect(key).toBe("openrouter/anthropic/claude-sonnet-4");
		expect(parseModelKey(key)).toEqual({
			provider: "openrouter",
			model: "anthropic/claude-sonnet-4",
		});

		expect(parseModelKey("mock-local/mock-coder")).toEqual({
			provider: "mock-local",
			model: "mock-coder",
		});
		expect(parseModelKey("noslash")).toBeUndefined();
		expect(parseModelKey("/leading")).toBeUndefined();
		expect(parseModelKey("trailing/")).toBeUndefined();
	});

	it("validates thinking levels accurately", () => {
		for (const lvl of ["off", "minimal", "low", "medium", "high", "xhigh", "max"]) {
			expect(isThinkingLevel(lvl)).toBe(true);
		}
		expect(isThinkingLevel("ultra")).toBe(false);
		expect(isThinkingLevel(undefined)).toBe(false);
	});
});

describe("ModelConfigStore", () => {
	it("seeds read-only from host settings.json without mutating host file", () => {
		const { paths, cleanup } = createTestPaths();
		try {
			const hostSettingsPath = path.join(paths.hostDir, "settings.json");
			const originalHost = JSON.stringify({
				defaultProvider: "mock-local",
				defaultModel: "mock-coder",
				defaultThinkingLevel: "high",
				unrelatedHostSetting: true,
			});
			fs.writeFileSync(hostSettingsPath, originalHost);

			const store = new ModelConfigStore(paths);
			const cfg = store.read();
			expect(cfg).toEqual({
				version: 1,
				defaultModel: { provider: "mock-local", model: "mock-coder" },
				defaultThinkingLevel: "high",
				disabledModels: [],
				sessionOverrides: {},
			});
			expect(fs.readFileSync(hostSettingsPath, "utf8")).toBe(originalHost);
			expect(fs.existsSync(path.join(paths.dataDir, "model-config.json"))).toBe(false);
		} finally {
			cleanup();
		}
	});

	it("persists setDefault atomically, preserves unrelated isolated settings, and auto-enables disabled default", () => {
		const { paths, cleanup } = createTestPaths();
		try {
			const hostSettingsPath = path.join(paths.hostDir, "settings.json");
			const originalHost = JSON.stringify({ defaultProvider: "mock-local", defaultModel: "mock-coder" });
			fs.writeFileSync(hostSettingsPath, originalHost);

			const localSettingsPath = path.join(paths.agentDir, "settings.json");
			fs.writeFileSync(localSettingsPath, JSON.stringify({ customKey: "keep-me", theme: "dark" }));

			const store = new ModelConfigStore(paths);
			store.updateDisabledModels(["openrouter/anthropic/claude-sonnet-4"]);

			const res = store.setDefault({
				provider: "openrouter",
				model: "anthropic/claude-sonnet-4",
				thinkingLevel: "medium",
			});
			expect(res.autoEnabled).toBe(true);
			expect(res.config.defaultModel).toEqual({
				provider: "openrouter",
				model: "anthropic/claude-sonnet-4",
			});
			expect(res.config.defaultThinkingLevel).toBe("medium");
			expect(res.config.disabledModels).toEqual([]);

			const savedLocalSettings = JSON.parse(fs.readFileSync(localSettingsPath, "utf8")) as Record<string, unknown>;
			expect(savedLocalSettings).toEqual({
				customKey: "keep-me",
				theme: "dark",
				defaultProvider: "openrouter",
				defaultModel: "anthropic/claude-sonnet-4",
				defaultThinkingLevel: "medium",
			});
			expect(fs.readFileSync(hostSettingsPath, "utf8")).toBe(originalHost);
		} finally {
			cleanup();
		}
	});

	it("manages per-session overrides and clears them cleanly", () => {
		const { paths, cleanup } = createTestPaths();
		try {
			const store = new ModelConfigStore(paths);
			store.setSessionOverride("conv-1", {
				provider: "mock-local",
				model: "mock-coder-pro",
				thinkingLevel: "high",
			});
			expect(store.read().sessionOverrides["conv-1"]).toMatchObject({
				provider: "mock-local",
				model: "mock-coder-pro",
				thinkingLevel: "high",
			});

			const cleared1 = store.clearSessionOverride("conv-1");
			expect(cleared1.existed).toBe(true);
			expect(cleared1.config.sessionOverrides["conv-1"]).toBeUndefined();

			const cleared2 = store.clearSessionOverride("conv-1");
			expect(cleared2.existed).toBe(false);
		} finally {
			cleanup();
		}
	});

	it("promotes fallback default and clears affected overrides when disabling models", () => {
		const { paths, cleanup } = createTestPaths();
		try {
			const store = new ModelConfigStore(paths);
			store.setDefault({ provider: "mock-local", model: "mock-coder", thinkingLevel: "low" });
			store.setSessionOverride("conv-a", { provider: "mock-alt", model: "alt-model", thinkingLevel: "off" });
			store.setSessionOverride("conv-b", { provider: "mock-local", model: "mock-coder-pro", thinkingLevel: "high" });

			// Disabling both default and conv-a's override promotes fallback and clears conv-a
			const res = store.updateDisabledModels(["mock-local/mock-coder", "mock-alt/alt-model"], {
				provider: "mock-local",
				model: "mock-coder-pro",
			});
			expect(res.defaultChangedTo).toBe("mock-local/mock-coder-pro");
			expect(res.clearedOverrides).toEqual(["conv-a"]);
			expect(res.config.defaultModel).toEqual({ provider: "mock-local", model: "mock-coder-pro" });
			expect(res.config.sessionOverrides["conv-a"]).toBeUndefined();
			expect(res.config.sessionOverrides["conv-b"]).toBeDefined();

			// Disabling all models clears defaultModel cleanly
			const resNone = store.updateDisabledModels(
				["mock-local/mock-coder", "mock-alt/alt-model", "mock-local/mock-coder-pro"],
				undefined,
			);
			expect(resNone.defaultChangedTo).toBeNull();
			expect(resNone.clearedOverrides).toEqual(["conv-b"]);
			expect(resNone.config.defaultModel).toBeUndefined();

			const savedSettings = JSON.parse(fs.readFileSync(path.join(paths.agentDir, "settings.json"), "utf8")) as Record<
				string,
				unknown
			>;
			expect(savedSettings.defaultProvider).toBeUndefined();
			expect(savedSettings.defaultModel).toBeUndefined();
		} finally {
			cleanup();
		}
	});
});
