import fs from "node:fs";
import { StringDecoder } from "node:string_decoder";
import type { SessionManager } from "@earendil-works/pi-coding-agent";
import { stripUserEnvelope } from "../translator.js";
import type { BridgeContext } from "../types.js";
import {
	AntigravityTitleStore,
	cleanExplicitTitle,
	deriveAntigravityDataDir,
	parseAnnotationPbtxtTitle,
} from "./antigravity-titles.js";

export { AntigravityTitleStore, cleanExplicitTitle, deriveAntigravityDataDir, parseAnnotationPbtxtTitle };

export const DEFAULT_MAX_TITLE_CHARS = 120;
const CHUNK_BYTES = 32 * 1024;
const MAX_SCAN_BYTES = 256 * 1024;
const MAX_CACHE_ENTRIES = 500;
const MAX_PARTIAL_CONTENT_CHARS = 2048;

const GENERIC_HEADING_LABELS = new Set([
	"goal",
	"task",
	"objective",
	"context",
	"background",
	"summary",
	"problem",
	"request",
	"prompt",
	"目标",
	"任务",
	"任务目标",
	"背景",
	"需求",
	"问题",
	"摘要",
]);

const PI_COMMAND_PREFIX_RE = /^\/(?:pi-delegate|pi-monitor|skill:[a-zA-Z0-9._-]+)(?:\s+([\s\S]+))?$/i;
const BARE_PI_COMMAND_RE = /^\/(?:pi-delegate|pi-monitor|skill:[a-zA-Z0-9._-]+)$/i;

export function truncateTitle(text: string, maxChars = DEFAULT_MAX_TITLE_CHARS): string {
	const chars = Array.from(text);
	if (chars.length <= maxChars) return text;
	if (maxChars <= 1) return "…";
	return `${chars.slice(0, maxChars - 1).join("").trimEnd()}…`;
}

function isGenericHeading(text: string): boolean {
	const key = text.replace(/[:：]+$/, "").trim().toLowerCase();
	return GENERIC_HEADING_LABELS.has(key);
}

interface CandidateLine {
	text: string;
	skipIfNext: boolean;
}

export function normalizeTitleText(raw: string | undefined, maxChars = DEFAULT_MAX_TITLE_CHARS): string | undefined {
	if (!raw || !raw.trim()) return undefined;

	let text = stripUserEnvelope(raw);
	if (/^\s*<USER_REQUEST>/i.test(text) && !/<\/USER_REQUEST>/i.test(text)) {
		text = text.replace(/^\s*<USER_REQUEST>\s*/i, "");
	}

	text = text
		.replace(/<EPHEMERAL_MESSAGE>[\s\S]*?<\/EPHEMERAL_MESSAGE>/gi, "")
		.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, "");

	const withoutSkill = text.replace(/^(?:\s*<skill\b[^>]*>[\s\S]*?<\/skill>\s*)+/i, "");
	if (withoutSkill.trim()) {
		text = withoutSkill;
	}

	text = text
		.replace(/\r?\n*Attached files available in the workspace:[\s\S]*$/i, "")
		.replace(/<!--[\s\S]*?-->/g, "")
		.replace(/\[([^\]\r\n]+)\]\([^)\r\n]+\)/g, "$1");

	const candidates: CandidateLine[] = [];
	const lines = text.split(/\r?\n/);

	for (const rawLine of lines) {
		let line = rawLine.trim();
		if (!line) continue;
		if (/^(?:`{3,}|~{3,})/.test(line)) continue;
		if (/^[-*_]{3,}$/.test(line)) continue;
		if (/^<!--/.test(line) || /-->$/.test(line)) continue;

		line = line.replace(/^(?:>\s*)+/, "").trim();
		if (!line) continue;

		const isHeading = /^#{1,6}\s+/.test(line);
		if (isHeading) {
			line = line.replace(/^#{1,6}\s+/, "");
		}

		line = line.replace(/^(?:[-*+]|\d+[.)])\s+/, "").trim();
		if (!line) continue;

		const isBareCommand = BARE_PI_COMMAND_RE.test(line);
		if (!isBareCommand) {
			const cmdMatch = line.match(PI_COMMAND_PREFIX_RE);
			if (cmdMatch?.[1]?.trim()) {
				line = cmdMatch[1].trim();
			}
		}

		line = line.replace(/\s+/g, " ").trim();
		if (!line) continue;

		const skipIfNext = isBareCommand || (isHeading && isGenericHeading(line));
		candidates.push({ text: line, skipIfNext });
	}

	if (candidates.length === 0) return undefined;

	let startIdx = 0;
	while (startIdx < candidates.length - 1 && candidates[startIdx].skipIfNext) {
		startIdx++;
	}

	const first = candidates[startIdx].text;
	const second = startIdx + 1 < candidates.length ? candidates[startIdx + 1].text : undefined;

	let combined = first;
	if (second && (first.endsWith(":") || first.endsWith("：") || Array.from(first).length < 10)) {
		combined = first.endsWith("：") ? `${first}${second}` : `${first} ${second}`;
	}

	combined = combined.replace(/\s+/g, " ").trim();
	if (!combined) return undefined;

	return truncateTitle(combined, maxChars);
}

function parseUserInputLine(rawLine: string): string | undefined {
	const trimmed = rawLine.trim();
	if (!trimmed || !trimmed.includes('"USER_INPUT"')) return undefined;
	try {
		const obj = JSON.parse(trimmed) as { type?: unknown; content?: unknown };
		if (obj && obj.type === "USER_INPUT" && typeof obj.content === "string") {
			return normalizeTitleText(obj.content);
		}
	} catch {
		return undefined;
	}
	return undefined;
}

function parseOversizedPartialUserInput(partial: string): string | undefined {
	if (!partial.includes('"USER_INPUT"')) return undefined;
	if (!/"type"\s*:\s*"USER_INPUT"/.test(partial)) return undefined;
	const match = /"content"\s*:\s*"/.exec(partial);
	if (!match) return undefined;

	const start = match.index + match[0].length;
	const maxEnd = Math.min(partial.length, start + MAX_PARTIAL_CONTENT_CHARS);
	let end = start;
	let escaped = false;

	while (end < maxEnd) {
		const ch = partial[end];
		if (escaped) {
			escaped = false;
			end++;
			continue;
		}
		if (ch === "\\") {
			if (end + 1 >= maxEnd) break;
			if (partial[end + 1] === "u" && end + 5 >= maxEnd) break;
			escaped = true;
			end++;
			continue;
		}
		if (ch === '"') break;
		end++;
	}

	const slice = partial.slice(start, end);
	if (!slice) return undefined;

	try {
		const content = JSON.parse(`"${slice}"`) as unknown;
		if (typeof content === "string") {
			return normalizeTitleText(content);
		}
	} catch {
		return undefined;
	}
	return undefined;
}

export function readFirstTranscriptTitle(transcriptPath: string): string | undefined {
	if (!transcriptPath) return undefined;
	let fd: number | undefined;
	try {
		fd = fs.openSync(transcriptPath, "r");
		const decoder = new StringDecoder("utf8");
		const buf = Buffer.allocUnsafe(CHUNK_BYTES);
		let leftover = "";
		let bytesReadTotal = 0;
		let eof = false;

		while (bytesReadTotal < MAX_SCAN_BYTES) {
			const toRead = Math.min(CHUNK_BYTES, MAX_SCAN_BYTES - bytesReadTotal);
			const n = fs.readSync(fd, buf, 0, toRead, bytesReadTotal);
			if (n <= 0) {
				eof = true;
				break;
			}
			bytesReadTotal += n;
			leftover += decoder.write(buf.subarray(0, n));

			const lines = leftover.split("\n");
			leftover = lines.pop() ?? "";

			for (const line of lines) {
				const title = parseUserInputLine(line);
				if (title) return title;
			}

			if (n < toRead) {
				eof = true;
				break;
			}
		}

		leftover += decoder.end();
		if (leftover) {
			return parseUserInputLine(leftover) ?? (!eof ? parseOversizedPartialUserInput(leftover) : undefined);
		}
	} catch {
		return undefined;
	} finally {
		if (fd !== undefined) {
			try {
				fs.closeSync(fd);
			} catch {
				// Best-effort close.
			}
		}
	}
	return undefined;
}

function extractTextFromMessageContent(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	const parts: string[] = [];
	for (const item of content) {
		if (!item || typeof item !== "object") continue;
		const rec = item as { type?: unknown; text?: unknown };
		if (rec.type === "text" && typeof rec.text === "string" && rec.text.trim()) {
			parts.push(rec.text);
		}
	}
	return parts.join("\n");
}

export function extractTitleFromSessionManager(sm?: SessionManager): {
	explicitTitle?: string;
	firstUserTitle?: string;
} {
	if (!sm || typeof sm.getBranch !== "function") return {};

	let explicitTitle: string | undefined;
	let firstUserTitle: string | undefined;

	try {
		for (const rawEntry of sm.getBranch()) {
			if (!rawEntry || typeof rawEntry !== "object") continue;
			const entry = rawEntry as { type?: unknown; name?: unknown; message?: unknown };

			if (entry.type === "session_info" && typeof entry.name === "string") {
				const cleaned = cleanExplicitTitle(entry.name);
				if (cleaned) explicitTitle = cleaned;
				continue;
			}

			if (!firstUserTitle && entry.type === "message" && entry.message && typeof entry.message === "object") {
				const msg = entry.message as { role?: unknown; content?: unknown };
				if (msg.role !== "user") continue;
				const text = extractTextFromMessageContent(msg.content);
				if (!text || text.trimStart().startsWith("[Synced Antigravity plan/artifacts]")) continue;
				const normalized = normalizeTitleText(text);
				if (normalized) firstUserTitle = normalized;
			}
		}
	} catch {
		return {};
	}

	return { explicitTitle, firstUserTitle };
}

interface CacheEntry {
	ino: number;
	size: number;
	mtimeMs: number;
	title?: string;
}

export class SessionTitleResolver {
	private cache = new Map<string, CacheEntry>();
	private agyTitles: AntigravityTitleStore;

	constructor(opts?: { antigravityDataDirs?: string[] }) {
		this.agyTitles = new AntigravityTitleStore(
			opts?.antigravityDataDirs !== undefined ? { dataDirs: opts.antigravityDataDirs } : undefined,
		);
	}

	private readCachedTranscriptTitle(transcriptPath?: string): string | undefined {
		if (!transcriptPath) return undefined;
		let stat: fs.Stats;
		try {
			stat = fs.statSync(transcriptPath);
			if (!stat.isFile()) return undefined;
		} catch {
			this.cache.delete(transcriptPath);
			return undefined;
		}

		const cached = this.cache.get(transcriptPath);
		if (
			cached &&
			cached.ino === stat.ino &&
			((cached.title !== undefined && stat.size >= cached.size) ||
				(cached.mtimeMs === stat.mtimeMs && cached.size === stat.size))
		) {
			this.cache.delete(transcriptPath);
			this.cache.set(transcriptPath, cached);
			return cached.title;
		}

		const title = readFirstTranscriptTitle(transcriptPath);
		if (this.cache.has(transcriptPath)) {
			this.cache.delete(transcriptPath);
		} else if (this.cache.size >= MAX_CACHE_ENTRIES) {
			const oldestKey = this.cache.keys().next().value;
			if (oldestKey !== undefined) this.cache.delete(oldestKey);
		}
		this.cache.set(transcriptPath, {
			ino: stat.ino,
			size: stat.size,
			mtimeMs: stat.mtimeMs,
			title,
		});
		return title;
	}

	resolve(opts: {
		conversationId?: string;
		bridge?: BridgeContext;
		sessionManager?: SessionManager;
		runLabel?: string;
		runTask?: string;
	}): string | undefined {
		const bridgeTitle = cleanExplicitTitle(opts.bridge?.title);
		if (bridgeTitle) return bridgeTitle;

		const smTitles = extractTitleFromSessionManager(opts.sessionManager);
		if (smTitles.explicitTitle) return smTitles.explicitTitle;

		const agyTitle = this.agyTitles.resolveTitle({
			conversationId: opts.conversationId ?? opts.bridge?.conversationId,
			transcriptPath: opts.bridge?.transcriptPath,
			artifactDirectoryPath: opts.bridge?.artifactDirectoryPath,
		});
		if (agyTitle) return agyTitle;

		const transcriptTitle = this.readCachedTranscriptTitle(opts.bridge?.transcriptPath);
		if (transcriptTitle) return transcriptTitle;

		const firstUserTitle = normalizeTitleText(opts.bridge?.firstUserInput);
		if (firstUserTitle) return firstUserTitle;

		if (smTitles.firstUserTitle) return smTitles.firstUserTitle;

		const runLabelTitle = normalizeTitleText(opts.runLabel);
		if (runLabelTitle) return runLabelTitle;

		const runTaskTitle = normalizeTitleText(opts.runTask);
		if (runTaskTitle) return runTaskTitle;

		return normalizeTitleText(opts.bridge?.lastUserInput);
	}
}
