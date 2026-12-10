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
import { renderOutputPanel, renderTaskPanel } from "../ui/shared/components.js";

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

	it("renders complex prompt Markdown: headings, list start numbers, indented/tilde fences, soft breaks, and safe inline formatting", () => {
		const md = [
			"### Level 3",
			"#### Level 4",
			"##### Level 5",
			"",
			"1. First step",
			"- Sub-bullet",
			"   ```python",
			"   def foo():",
			"       return 1",
			"   ```",
			"2. Second step",
			"",
			"~~~bash",
			'echo "tilde"',
			"~~~",
			"",
			"3. Third step",
			"",
			"Compute 2 * 3 + 4 * 5 with *italic*, **bold**, ~~strike~~, `` `inline` ``, and [`code`](https://example.com/ref).",
			"",
			"Line one",
			"Line two",
		].join("\n");

		const html = renderMarkdown(md);
		expect(html).toContain("<h4>Level 3</h4>");
		expect(html).toContain("<h5>Level 4</h5>");
		expect(html).toContain("<h5>Level 5</h5>");
		expect(html).toContain("<ol><li>First step</li></ol>");
		expect(html).toContain("<ul><li>Sub-bullet</li></ul>");
		expect(html).toContain('<pre class="md-pre"><code>def foo():\n    return 1</code></pre>');
		expect(html).toContain('<ol start="2"><li>Second step</li></ol>');
		expect(html).toContain('<pre class="md-pre"><code>echo &quot;tilde&quot;</code></pre>');
		expect(html).toContain('<ol start="3"><li>Third step</li></ol>');
		expect(html).toContain("Compute 2 * 3 + 4 * 5 with <em>italic</em>, <strong>bold</strong>, <del>strike</del>");
		expect(html).not.toContain("<em> 3 + 4 </em>");
		expect(html).toContain("<code>`inline`</code>");
		expect(html).toContain('<a href="https://example.com/ref" target="_blank" rel="noopener noreferrer"><code>code</code></a>');
		expect(html).toContain("<p>Line one<br />Line two</p>");
	});
});

describe("UI Task and Output panels", () => {
	it("renders task input as Markdown with localized header, copy state, and single md-prose wrapper", () => {
		expect(renderTaskPanel({ task: "   \n\t ", copied: false, copyBtnId: "copy-task-btn", mdId: "run-task-md", lang: "en" })).toBe("");

		const task = [
			"### Exact File Changes",
			"",
			"1. Update `src/app.ts` with **strict** checks:",
			"   ```ts",
			"   export const ok = true;",
			"   ```",
			"- Preserve existing behavior",
		].join("\n");

		const enHtml = renderTaskPanel({ task, copied: false, copyBtnId: "copy-task-btn", mdId: "run-task-md", lang: "en" });
		expect(enHtml).toContain("<span>Input</span>");
		expect(enHtml).toContain("<span>Copy</span>");
		expect(enHtml).toContain('aria-label="Task input"');
		expect(enHtml).toContain('id="run-task-md" class="md-region"');
		expect(enHtml.match(/class="md-prose"/g)).toHaveLength(1);
		expect(enHtml).toContain("<h4>Exact File Changes</h4>");
		expect(enHtml).toContain("<code>src/app.ts</code>");
		expect(enHtml).toContain("<strong>strict</strong>");
		expect(enHtml).toContain('<pre class="md-pre"><code>export const ok = true;</code></pre>');
		expect(enHtml).toContain("<ul><li>Preserve existing behavior</li></ul>");

		const zhCopiedHtml = renderTaskPanel({ task, copied: true, copyBtnId: "card-copy-task-btn", mdId: "card-task-md", lang: "zh" });
		expect(zhCopiedHtml).toContain("<span>输入</span>");
		expect(zhCopiedHtml).toContain("<span>已复制</span>");
		expect(zhCopiedHtml).toContain('aria-label="任务输入"');
	});

	it("renders output panel with single md-prose when completed and raw pre when running", () => {
		const doneHtml = renderOutputPanel({
			outputText: "## Result\n\nAll **tests** passed.",
			status: "completed",
			copied: false,
			copyBtnId: "copy-output-btn",
			preId: "run-output-pre",
			mdId: "run-output-md",
			lang: "en",
		});
		expect(doneHtml).toContain('id="run-output-md" class="md-region"');
		expect(doneHtml.match(/class="md-prose"/g)).toHaveLength(1);
		expect(doneHtml).toContain("<h3>Result</h3>");
		expect(doneHtml).toContain("<strong>tests</strong>");

		const runningHtml = renderOutputPanel({
			outputText: "Streaming **raw** line",
			status: "running",
			copied: false,
			copyBtnId: "copy-output-btn",
			preId: "run-output-pre",
			mdId: "run-output-md",
			lang: "en",
		});
		expect(runningHtml).toContain('<pre id="run-output-pre" class="code-pre"');
		expect(runningHtml).not.toContain('class="md-prose"');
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
		expect(dashboardHtml).toContain("Task input");
		expect(dashboardHtml).toContain("任务输入");
		expect(dashboardHtml).toContain("run-task-md");
		expect(dashboardHtml).toContain("copy-task-btn");
		expect(dashboardHtml).toContain("中文");

		expect(cardHtml.startsWith("<!doctype html>")).toBe(true);
		expect(cardHtml).toContain('<html lang="en">');
		expect(cardHtml).toContain('<body class="page-card">');
		expect(cardHtml).toContain("Connecting to Pi Partner...");
		expect(cardHtml).toContain("正在连接 Pi Partner...");
		expect(cardHtml).toContain("Steps");
		expect(cardHtml).toContain("执行步骤");
		expect(cardHtml).toContain("Task input");
		expect(cardHtml).toContain("任务输入");
		expect(cardHtml).toContain("card-task-md");
		expect(cardHtml).toContain("card-copy-task-btn");
		expect(cardHtml).toContain("中文");

		for (const html of [dashboardHtml, cardHtml]) {
			expect(html).not.toMatch(/<link[^>]+href=["']https?:\/\//i);
			expect(html).not.toMatch(/<script[^>]+src=["']https?:\/\//i);
		}
	});
});
