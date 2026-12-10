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
import { renderMarkdown } from "../ui/markdown.js";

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
		expect(t("en", "memory.stepRange", { n: 12 })).toBe("Synced to Step #12");
		expect(t("zh", "memory.stepRange", { n: 12 })).toBe("已接力至第 #12 步");

		expect(formatCompactNumber(850)).toBe("850");
		expect(formatCompactNumber(128_000)).toBe("128k");
		expect(formatCompactNumber(1_500_000)).toBe("1.5M");

		expect(formatDuration("2026-01-01T00:00:00.000Z", "2026-01-01T00:01:14.000Z", "en")).toBe("1m 14s");
		expect(formatStatus("running", "en")).toBe("Running");
		expect(formatStatus("running", "zh")).toBe("运行中");
		expect(formatThinkingLevel("high", "en")).toBe("High");
		expect(formatThinkingLevel("high", "zh")).toBe("高");
		expect(formatThinkingLevel("xhigh", "en")).toBe("XHigh");
		expect(formatThinkingLevel("xhigh", "zh")).toBe("超高");
		expect(formatThinkingLevel("max", "en")).toBe("Max");
		expect(formatThinkingLevel("max", "zh")).toBe("最高");
		expect(formatRole("toolResult", "en")).toBe("Tool Result");
		expect(formatRole("toolResult", "zh")).toBe("工具结果");
	});
});

describe("UI Markdown renderer", () => {
	it("renders structured Markdown safely and blocks XSS/null-byte tricks", () => {
		const md = [
			"# Top Title",
			"",
			"## Summary",
			"",
			"Updated **core** and *styles* (`ui/dashboard.ts`).",
			"",
			"- Item A with [Docs](https://example.com/docs)",
			"- Unsafe [XSS](javascript:alert(1)) & <script>alert(1)</script>",
			"",
			"| Col | Val |",
			"| --- | --- |",
			"| ok | \0true |",
			"",
			"```ts",
			"const x = 1 < 2;",
			"```",
		].join("\n");

		const html = renderMarkdown(md);
		expect(html).toContain("<h2>Top Title</h2>");
		expect(html).toContain("<h3>Summary</h3>");
		expect(html).toContain("<strong>core</strong>");
		expect(html).toContain("<em>styles</em>");
		expect(html).toContain("<code>ui/dashboard.ts</code>");
		expect(html).toContain('<a href="https://example.com/docs" target="_blank" rel="noopener noreferrer">Docs</a>');
		expect(html).not.toContain("<script>");
		expect(html).not.toContain('href="javascript:');
		expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
		expect(html).toContain('<div class="md-table-wrap"><table>');
		expect(html).toContain("<td>true</td>");
		expect(html).not.toContain("\0");
		expect(html).toContain('<pre class="md-pre"><code>const x = 1 &lt; 2;</code></pre>');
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
		expect(dashboardHtml).toContain("Execution");
		expect(dashboardHtml).toContain("实时执行");
		expect(dashboardHtml).toContain("Memory");
		expect(dashboardHtml).toContain("对话记忆");
		expect(dashboardHtml).toContain("Synced Skills");
		expect(dashboardHtml).toContain("已同步技能");
		expect(dashboardHtml).toContain("Global Default");
		expect(dashboardHtml).toContain("全局默认");
		expect(dashboardHtml).toContain("Models");
		expect(dashboardHtml).toContain("模型");
		expect(dashboardHtml).toContain("Follow Default");
		expect(dashboardHtml).toContain("跟随全局默认");
		expect(dashboardHtml).toContain("No thinking");
		expect(dashboardHtml).toContain("无思考模式");
		expect(dashboardHtml).toContain("Connecting to Pi Partner...");
		expect(dashboardHtml).toContain("正在连接 Pi Partner...");
		expect(dashboardHtml).toContain("中文");

		expect(cardHtml.startsWith("<!doctype html>")).toBe(true);
		expect(cardHtml).toContain('<html lang="en">');
		expect(cardHtml).toContain('<body class="page-card">');
		expect(cardHtml).toContain("Connecting to Pi Partner...");
		expect(cardHtml).toContain("正在连接 Pi Partner...");
		expect(cardHtml).toContain("Steps");
		expect(cardHtml).toContain("执行步骤");
		expect(cardHtml).toContain("中文");

		for (const html of [dashboardHtml, cardHtml]) {
			expect(html).not.toMatch(/<link[^>]+href=["']https?:\/\//i);
			expect(html).not.toMatch(/<script[^>]+src=["']https?:\/\//i);
		}
	});
});
