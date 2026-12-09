import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	formatCompactNumber,
	formatDuration,
	formatRole,
	formatStatus,
	formatThinkingLevel,
	getInitialLang,
	LANG_STORAGE_KEY,
	MESSAGES,
	saveLang,
	t,
} from "../ui/i18n.js";

describe("UI i18n module", () => {
	it("defaults strictly to English when storage is absent, invalid, or throws", () => {
		expect(getInitialLang(null)).toBe("en");
		expect(getInitialLang({ getItem: () => null })).toBe("en");
		expect(getInitialLang({ getItem: () => "fr" })).toBe("en");
		expect(getInitialLang({ getItem: () => "zh-CN" })).toBe("en");
		expect(
			getInitialLang({
				getItem: () => {
					throw new Error("SecurityError: storage disabled");
				},
			}),
		).toBe("en");
	});

	it("restores stored language and persists safely without throwing", () => {
		const map = new Map<string, string>();
		const store = {
			getItem: (k: string) => map.get(k) ?? null,
			setItem: (k: string, v: string) => {
				map.set(k, v);
			},
		};

		expect(getInitialLang(store)).toBe("en");
		saveLang("zh", store);
		expect(map.get(LANG_STORAGE_KEY)).toBe("zh");
		expect(getInitialLang(store)).toBe("zh");

		saveLang("en", store);
		expect(getInitialLang(store)).toBe("en");

		expect(() =>
			saveLang("zh", {
				setItem: () => {
					throw new Error("QuotaExceededError");
				},
			}),
		).not.toThrow();
	});

	it("keeps exact key parity and non-empty strings across EN and ZH dictionaries", () => {
		const enKeys = Object.keys(MESSAGES.en).sort();
		const zhKeys = Object.keys(MESSAGES.zh).sort();
		expect(zhKeys).toEqual(enKeys);

		for (const key of enKeys) {
			const k = key as keyof typeof MESSAGES.en;
			expect(MESSAGES.en[k].trim().length).toBeGreaterThan(0);
			expect(MESSAGES.zh[k].trim().length).toBeGreaterThan(0);
		}
	});

	it("interpolates template variables and formats metrics cleanly in EN and ZH", () => {
		expect(t("en", "overview.stepN", { n: 12 })).toBe("Step #12");
		expect(t("zh", "overview.stepN", { n: 12 })).toBe("第 12 步");

		expect(formatCompactNumber(850)).toBe("850");
		expect(formatCompactNumber(128_000)).toBe("128k");
		expect(formatCompactNumber(1_500_000)).toBe("1.5M");

		expect(formatDuration("2026-01-01T00:00:00.000Z", "2026-01-01T00:01:14.000Z", "en")).toBe("1m 14s");
		expect(formatStatus("running", "en")).toBe("Running");
		expect(formatStatus("running", "zh")).toBe("运行中");
		expect(formatThinkingLevel("high", "en")).toBe("High");
		expect(formatThinkingLevel("high", "zh")).toBe("高");
		expect(formatRole("toolResult", "en")).toBe("Tool Result");
		expect(formatRole("toolResult", "zh")).toBe("工具结果");
	});
});

describe("Built MCP Apps UI bundles", () => {
	const distUi = path.resolve(import.meta.dirname, "..", "dist", "ui");

	it("bundles dashboard.html and run-card.html with default EN, ZH strings, and zero external links", () => {
		const dashboardHtml = fs.readFileSync(path.join(distUi, "dashboard.html"), "utf8");
		const cardHtml = fs.readFileSync(path.join(distUi, "run-card.html"), "utf8");

		expect(dashboardHtml.startsWith("<!doctype html>")).toBe(true);
		expect(dashboardHtml).toContain('<html lang="en">');
		expect(dashboardHtml).toContain('<body class="page-dashboard">');
		expect(dashboardHtml).toContain("Live Execution");
		expect(dashboardHtml).toContain("实时执行");
		expect(dashboardHtml).toContain("Context Sync");
		expect(dashboardHtml).toContain("上下文同步");
		expect(dashboardHtml).toContain("Global Default");
		expect(dashboardHtml).toContain("全局默认配置");
		expect(dashboardHtml).toContain("Models");
		expect(dashboardHtml).toContain("模型管理");
		expect(dashboardHtml).toContain("Following Default");
		expect(dashboardHtml).toContain("跟随默认");
		expect(dashboardHtml).toContain("中文");

		expect(cardHtml.startsWith("<!doctype html>")).toBe(true);
		expect(cardHtml).toContain('<html lang="en">');
		expect(cardHtml).toContain('<body class="page-card">');
		expect(cardHtml).toContain("Waiting for Pi Partner execution...");
		expect(cardHtml).toContain("等待 Pi Partner 执行...");
		expect(cardHtml).toContain("中文");

		for (const html of [dashboardHtml, cardHtml]) {
			expect(html).not.toMatch(/<link[^>]+href=["']https?:\/\//i);
			expect(html).not.toMatch(/<script[^>]+src=["']https?:\/\//i);
		}
	});
});
