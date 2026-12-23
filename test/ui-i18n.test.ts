import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { injectUiLanguageIntoHtml, RuntimeConfigStore } from "../src/runtime-config.js";
import type { IsolatedPaths } from "../src/runtime.js";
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
import { createLanguageSyncController, type LanguageToolResult } from "../ui/shared/lang-sync.js";

describe("UI i18n module", () => {
	it("defaults strictly to English when storage and document fallback are absent, invalid, or throw", () => {
		expect(getInitialLang(null, null)).toBe("en");
		expect(getInitialLang({ getItem: () => null }, null)).toBe("en");
		expect(getInitialLang({ getItem: () => "fr" }, null)).toBe("en");
		expect(getInitialLang({ getItem: () => "zh-CN" }, null)).toBe("en");
		expect(
			getInitialLang(
				{
					getItem: () => {
						throw new Error("SecurityError: storage disabled");
					},
				},
				{ documentElement: { dataset: { uiLang: "fr" } } },
			),
		).toBe("en");
	});

	it("falls back to document data-ui-lang when storage is blocked or empty", () => {
		const throwingStorage = {
			getItem: () => {
				throw new Error("SecurityError: storage disabled");
			},
		};
		expect(getInitialLang(throwingStorage, { documentElement: { dataset: { uiLang: "zh" } } })).toBe("zh");
		expect(getInitialLang(null, { documentElement: { getAttribute: (name) => (name === "data-ui-lang" ? "zh" : null) } })).toBe(
			"zh",
		);
		expect(getInitialLang({ getItem: () => "en" }, { documentElement: { dataset: { uiLang: "zh" } } })).toBe("en");
	});

	it("restores stored language and persists safely without throwing", () => {
		const map = new Map<string, string>();
		const store = {
			getItem: (k: string) => map.get(k) ?? null,
			setItem: (k: string, v: string) => {
				map.set(k, v);
			},
		};

		expect(getInitialLang(store, null)).toBe("en");
		saveLang("zh", store);
		expect(map.get(LANG_STORAGE_KEY)).toBe("zh");
		expect(getInitialLang(store, null)).toBe("zh");

		saveLang("en", store);
		expect(getInitialLang(store, null)).toBe("en");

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
	it("renders task input collapsed by default with toggle preview, copy state, and expandable Markdown body", () => {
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
		expect(enHtml).toContain('aria-expanded="false"');
		expect(enHtml).toContain('aria-controls="run-task-md"');
		expect(enHtml).toContain('aria-label="Task input" hidden>');
		expect(enHtml).not.toContain("task-panel is-open");
		expect(enHtml).toContain('<span class="task-preview truncate" title="Exact File Changes">Exact File Changes</span>');
		expect(enHtml.match(/class="md-prose"/g)).toHaveLength(1);
		expect(enHtml).toContain("<h4>Exact File Changes</h4>");
		expect(enHtml).toContain("<code>src/app.ts</code>");
		expect(enHtml).toContain("<strong>strict</strong>");
		expect(enHtml).toContain('<pre class="md-pre"><code>export const ok = true;</code></pre>');
		expect(enHtml).toContain("<ul><li>Preserve existing behavior</li></ul>");

		const enOpenHtml = renderTaskPanel({
			task,
			copied: false,
			copyBtnId: "copy-task-btn",
			mdId: "run-task-md",
			toggleBtnId: "task-toggle-btn",
			open: true,
			lang: "en",
		});
		expect(enOpenHtml).toContain("task-panel is-open");
		expect(enOpenHtml).toContain('id="task-toggle-btn"');
		expect(enOpenHtml).toContain('aria-expanded="true"');
		expect(enOpenHtml).not.toContain('aria-label="Task input" hidden>');

		const zhCopiedHtml = renderTaskPanel({
			task,
			copied: true,
			copyBtnId: "card-copy-task-btn",
			mdId: "card-task-md",
			toggleBtnId: "card-task-toggle-btn",
			lang: "zh",
		});
		expect(zhCopiedHtml).toContain("<span>输入</span>");
		expect(zhCopiedHtml).toContain("<span>已复制</span>");
		expect(zhCopiedHtml).toContain('id="card-task-toggle-btn"');
		expect(zhCopiedHtml).toContain('aria-expanded="false"');
		expect(zhCopiedHtml).toContain('aria-label="任务输入" hidden>');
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
		expect(dashboardHtml).toContain("Chain of thought");
		expect(dashboardHtml).toContain("实时思维链");
		expect(dashboardHtml).toContain("Waiting for model response");
		expect(dashboardHtml).toContain("正在等待模型响应");
		expect(dashboardHtml).toContain("run-task-md");
		expect(dashboardHtml).toContain("task-toggle-btn");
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
		expect(cardHtml).toContain("Chain of thought");
		expect(cardHtml).toContain("实时思维链");
		expect(cardHtml).toContain("card-task-md");
		expect(cardHtml).toContain("card-task-toggle-btn");
		expect(cardHtml).toContain("card-copy-task-btn");
		expect(cardHtml).toContain("中文");

		for (const html of [dashboardHtml, cardHtml]) {
			expect(html).not.toMatch(/<link[^>]+href=["']https?:\/\//i);
			expect(html).not.toMatch(/<script[^>]+src=["']https?:\/\//i);
		}
	});
});

describe("RuntimeConfigStore UI language persistence", () => {
	function makePaths(dataDir: string): IsolatedPaths {
		return { dataDir } as unknown as IsolatedPaths;
	}

	it("defaults cleanly, handles legacy config files, and preserves worktreeMode across updates", () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-partner-rtcfg-"));
		const store = new RuntimeConfigStore(makePaths(root));

		expect(store.read()).toEqual({
			version: 1,
			worktreeMode: "smart",
			uiLanguage: "en",
		});

		// Legacy runtime-config.json lacking uiLanguage
		fs.writeFileSync(path.join(root, "runtime-config.json"), JSON.stringify({ version: 1, worktreeMode: "always" }));
		expect(store.read()).toEqual({
			version: 1,
			worktreeMode: "always",
			uiLanguage: "en",
		});

		expect(store.setUiLanguage("zh")).toEqual({
			version: 1,
			worktreeMode: "always",
			uiLanguage: "zh",
		});

		// Fresh instance reads persisted uiLanguage
		const store2 = new RuntimeConfigStore(makePaths(root));
		expect(store2.read()).toEqual({
			version: 1,
			worktreeMode: "always",
			uiLanguage: "zh",
		});

		// Updating worktreeMode preserves uiLanguage
		expect(store2.setWorktreeMode("in_place")).toEqual({
			version: 1,
			worktreeMode: "in_place",
			uiLanguage: "zh",
		});
		expect(() => store2.setUiLanguage("fr" as "en")).toThrow(/Invalid uiLanguage/);
	});

	it("injects saved UI language into HTML opening tag", () => {
		const sample = '<!doctype html>\n<html lang="en">\n<head></head></html>';
		expect(injectUiLanguageIntoHtml(sample, "zh")).toContain('<html lang="zh-CN" data-ui-lang="zh">');
		expect(injectUiLanguageIntoHtml(sample, "en")).toContain('<html lang="en" data-ui-lang="en">');
	});
});

describe("UI language sync controller (createLanguageSyncController)", () => {
	it("loads persisted language on connect and saves subsequent toggles", async () => {
		let currentLang: "en" | "zh" = "en";
		const calls: Array<{ name: string; arguments?: Record<string, unknown> }> = [];
		const persistedLocal: string[] = [];

		const ctrl = createLanguageSyncController({
			client: {
				callServerTool: async (params) => {
					calls.push(params);
					if (params.arguments?.action === "get_ui_language") {
						return { structuredContent: { uiLanguage: "zh" } };
					}
					return { structuredContent: { uiLanguage: params.arguments?.uiLanguage } };
				},
			},
			getLang: () => currentLang,
			setLocalLang: (next) => {
				currentLang = next;
			},
			persistLocal: (lang) => {
				persistedLocal.push(lang);
			},
		});

		await ctrl.onConnected();
		expect(currentLang).toBe("zh");
		expect(persistedLocal).toEqual(["zh"]);
		expect(calls).toEqual([{ name: "sessions", arguments: { action: "get_ui_language" } }]);

		ctrl.selectLanguage("en");
		expect(currentLang).toBe("en");
		await new Promise((r) => setTimeout(r, 0));
		expect(calls).toEqual([
			{ name: "sessions", arguments: { action: "get_ui_language" } },
			{ name: "sessions", arguments: { action: "set_ui_language", uiLanguage: "en" } },
		]);
	});

	it("queues pre-connect click and flushes on connect without overwriting from get_ui_language", async () => {
		let currentLang: "en" | "zh" = "en";
		const calls: Array<{ name: string; arguments?: Record<string, unknown> }> = [];

		const ctrl = createLanguageSyncController({
			client: {
				callServerTool: async (params) => {
					calls.push(params);
					return { structuredContent: { uiLanguage: "en" } };
				},
			},
			getLang: () => currentLang,
			setLocalLang: (next) => {
				currentLang = next;
			},
			persistLocal: () => {},
		});

		ctrl.selectLanguage("zh");
		expect(currentLang).toBe("zh");
		expect(calls).toHaveLength(0);

		await ctrl.onConnected();
		expect(currentLang).toBe("zh");
		expect(calls).toEqual([{ name: "sessions", arguments: { action: "set_ui_language", uiLanguage: "zh" } }]);
	});

	it("serializes rapid clicks while save is in-flight and ignores stale server snapshots", async () => {
		let currentLang: "en" | "zh" = "en";
		const savedOrder: string[] = [];
		let releaseFirstSave!: () => void;
		let firstSave = true;

		const ctrl = createLanguageSyncController({
			client: {
				callServerTool: async (params) => {
					if (params.arguments?.action === "get_ui_language") {
						return { structuredContent: { uiLanguage: "en" } };
					}
					savedOrder.push(String(params.arguments?.uiLanguage));
					if (firstSave) {
						firstSave = false;
						await new Promise<void>((resolve) => {
							releaseFirstSave = resolve;
						});
					}
					return { structuredContent: { uiLanguage: params.arguments?.uiLanguage } };
				},
			},
			getLang: () => currentLang,
			setLocalLang: (next) => {
				currentLang = next;
			},
			persistLocal: () => {},
		});

		await ctrl.onConnected();
		const staleSeq = ctrl.captureSeq();

		ctrl.selectLanguage("zh");
		ctrl.selectLanguage("en");
		ctrl.selectLanguage("zh");
		expect(currentLang).toBe("zh");

		// Stale response captured before clicks must not overwrite user's choice.
		expect(ctrl.applyServerLanguage("en", staleSeq)).toBe(false);
		expect(currentLang).toBe("zh");

		releaseFirstSave();
		await new Promise((r) => setTimeout(r, 10));

		// Coalesced: first call saved "zh", intermediate "en" coalesced to latest "zh"
		expect(savedOrder).toEqual(["zh", "zh"]);
		expect(currentLang).toBe("zh");

		// A response captured before the clicks still cannot apply after flush because seq changed
		expect(ctrl.applyServerLanguage("en", staleSeq)).toBe(false);
		expect(currentLang).toBe("zh");
	});

	it("preserves local choice when save fails and retries cleanly on next click", async () => {
		let currentLang: "en" | "zh" = "en";
		let shouldFail = true;
		let attempts = 0;

		const ctrl = createLanguageSyncController({
			client: {
				callServerTool: async (params): Promise<LanguageToolResult> => {
					if (params.arguments?.action === "get_ui_language") {
						return { structuredContent: { uiLanguage: "en" } };
					}
					attempts += 1;
					if (shouldFail) {
						return { isError: true, content: [{ type: "text", text: "save failed" }] };
					}
					return { structuredContent: { uiLanguage: params.arguments?.uiLanguage } };
				},
			},
			getLang: () => currentLang,
			setLocalLang: (next) => {
				currentLang = next;
			},
			persistLocal: () => {},
		});

		await ctrl.onConnected();
		ctrl.selectLanguage("zh");
		await new Promise((r) => setTimeout(r, 0));

		expect(attempts).toBe(1);
		expect(currentLang).toBe("zh");
		// Server still says "en", but unsavedLocalOverride blocks reverting the user's UI
		expect(ctrl.applyServerLanguage("en")).toBe(false);
		expect(currentLang).toBe("zh");

		shouldFail = false;
		ctrl.selectLanguage("zh");
		await new Promise((r) => setTimeout(r, 0));
		expect(attempts).toBe(2);
		expect(currentLang).toBe("zh");
		// Once saved, external server snapshot can sync again
		expect(ctrl.applyServerLanguage("en")).toBe(true);
		expect(currentLang).toBe("en");
	});
});
