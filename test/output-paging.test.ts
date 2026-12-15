import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	DEFAULT_MAX_OUTPUT_CHARS,
	outputFilePath,
	readFullOutput,
	saveFullOutput,
	sliceOutputPage,
	truncateMarkdownBlockSafe,
} from "../src/hub/output-paging.js";

describe("output-paging", () => {
	it("returns short output untouched", () => {
		const text = "Hello world\nAll checks passed.";
		const res = truncateMarkdownBlockSafe(text, DEFAULT_MAX_OUTPUT_CHARS);
		expect(res).toEqual({
			preview: text,
			truncated: false,
			totalChars: text.length,
			nextOffset: text.length,
		});
	});

	it("truncates long output without leaving unclosed code fences", () => {
		const header = "# Build Report\n\nIntro paragraph.\n\n```ts\n";
		const body = Array.from({ length: 120 }, (_, i) => `const line_${i} = "value_${i}";`).join("\n");
		const full = `${header}${body}\n\`\`\`\n\nTail summary.`;

		const res = truncateMarkdownBlockSafe(full, 800);
		expect(res.truncated).toBe(true);
		expect(res.totalChars).toBe(full.length);
		expect(res.preview.length).toBeLessThanOrEqual(810);
		expect(res.preview.endsWith("\n```")).toBe(true);

		const fenceLines = res.preview.split("\n").filter((l) => /^```/.test(l.trim()));
		expect(fenceLines.length % 2).toBe(0);
	});

	it("pages through arbitrary text losslessly with sliceOutputPage", () => {
		const full = Array.from({ length: 200 }, (_, i) => `line-${i}: ${"x".repeat(25)}`).join("\n");
		let offset = 0;
		let assembled = "";
		let pages = 0;

		while (true) {
			const page = sliceOutputPage(full, offset, 500);
			pages++;
			assembled += page.chunk;
			expect(page.totalChars).toBe(full.length);
			if (!page.hasMore) {
				expect(page.nextOffset).toBe(full.length);
				break;
			}
			expect(page.nextOffset).toBeGreaterThan(offset);
			offset = page.nextOffset;
		}

		expect(pages).toBeGreaterThan(3);
		expect(assembled).toBe(full);
	});

	it("persists and reloads full output on disk atomically", () => {
		const logsDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-partner-paging-"));
		const content = "full output line 1\nline 2";
		saveFullOutput(logsDir, "run-abc", content);
		expect(fs.existsSync(outputFilePath(logsDir, "run-abc"))).toBe(true);
		expect(readFullOutput(logsDir, "run-abc")).toBe(content);
		expect(readFullOutput(logsDir, "missing-run")).toBeUndefined();
	});
});
