import fs from "node:fs";
import path from "node:path";
import type { OutputPage } from "../types.js";

export const DEFAULT_MAX_OUTPUT_CHARS = 6000;

interface OpenFence {
	char: "`" | "~";
	length: number;
}

export interface TruncatedMarkdownResult {
	preview: string;
	truncated: boolean;
	totalChars: number;
	nextOffset: number;
}

function updateFenceState(line: string, current: OpenFence | null): OpenFence | null {
	const match = line.match(/^[ ]{0,3}(`{3,}|~{3,})(.*)$/);
	if (!match) return current;
	const marker = match[1];
	const info = match[2] ?? "";
	const char = marker[0] as "`" | "~";
	const length = marker.length;

	if (!current) {
		if (char === "`" && info.includes("`")) {
			return current;
		}
		return { char, length };
	}

	if (char === current.char && length >= current.length && info.trim() === "") {
		return null;
	}
	return current;
}

export function truncateMarkdownBlockSafe(
	text: string,
	maxChars = DEFAULT_MAX_OUTPUT_CHARS,
): TruncatedMarkdownResult {
	const limit = Math.max(200, Math.trunc(maxChars));
	if (text.length <= limit) {
		return {
			preview: text,
			truncated: false,
			totalChars: text.length,
			nextOffset: text.length,
		};
	}

	let openFence: OpenFence | null = null;
	let lastSafeCut = 0;
	let fenceAtLastSafeCut: OpenFence | null = null;
	let lastParagraphCut = 0;

	let lineStart = 0;
	while (lineStart < text.length) {
		const nlIdx = text.indexOf("\n", lineStart);
		const lineEnd = nlIdx === -1 ? text.length : nlIdx;
		const rawEnd = nlIdx === -1 ? text.length : nlIdx + 1;
		const line = text.slice(lineStart, lineEnd).replace(/\r$/, "");
		const nextFence = updateFenceState(line, openFence);

		if (rawEnd <= limit) {
			lastSafeCut = rawEnd;
			fenceAtLastSafeCut = nextFence ? { ...nextFence } : null;
			if (line.trim() === "" && nextFence === null) {
				lastParagraphCut = rawEnd;
			}
			openFence = nextFence;
			lineStart = rawEnd;
		} else {
			break;
		}
	}

	let cutOffset = limit;
	let fenceAtCut: OpenFence | null = null;

	if (lastParagraphCut > 0 && lastParagraphCut >= Math.floor(limit * 0.65)) {
		cutOffset = lastParagraphCut;
		fenceAtCut = null;
	} else if (lastSafeCut > 0) {
		cutOffset = lastSafeCut;
		fenceAtCut = fenceAtLastSafeCut;
	}

	let preview = text.slice(0, cutOffset).replace(/[ \t\r\n]+$/, "");
	if (fenceAtCut) {
		preview += `\n${fenceAtCut.char.repeat(fenceAtCut.length)}`;
	}

	return {
		preview,
		truncated: true,
		totalChars: text.length,
		nextOffset: cutOffset,
	};
}

export function sliceOutputPage(
	text: string,
	offset = 0,
	limit = DEFAULT_MAX_OUTPUT_CHARS,
): OutputPage {
	const safeOffset = Math.max(0, Math.min(text.length, Math.trunc(offset)));
	const safeLimit = Math.max(200, Math.min(50_000, Math.trunc(limit)));
	const end = Math.min(text.length, safeOffset + safeLimit);
	return {
		chunk: text.slice(safeOffset, end),
		offset: safeOffset,
		limit: safeLimit,
		totalChars: text.length,
		hasMore: end < text.length,
		nextOffset: end,
	};
}

export function outputFilePath(logsDir: string, runId: string): string {
	return path.join(logsDir, `${runId}.output.md`);
}

export function saveFullOutput(logsDir: string, runId: string, text: string): void {
	const target = outputFilePath(logsDir, runId);
	fs.mkdirSync(path.dirname(target), { recursive: true });
	const tmp = `${target}.${process.pid}.tmp`;
	fs.writeFileSync(tmp, text, "utf8");
	fs.renameSync(tmp, target);
}

export function readFullOutput(logsDir: string, runId: string): string | undefined {
	const target = outputFilePath(logsDir, runId);
	if (!fs.existsSync(target)) return undefined;
	try {
		return fs.readFileSync(target, "utf8");
	} catch {
		return undefined;
	}
}
