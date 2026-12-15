import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { DatabaseSync as NodeDatabaseSync } from "node:sqlite";
import { getAntigravityDataDirs } from "../bridge.js";

export const DEFAULT_MAX_EXPLICIT_TITLE_CHARS = 120;
const MAX_ANNOTATION_CACHE_ENTRIES = 500;
const MAX_DB_CACHE_ENTRIES = 32;
const MAX_META_CACHE_ENTRIES = 32;
const MAX_ANNOTATION_BYTES = 256 * 1024;
const MAX_METADATA_JSON_BYTES = 32 * 1024 * 1024;

const PLACEHOLDER_TITLES = new Set([
	"untitled",
	"untitled conversation",
	"(untitled)",
	"new conversation",
	"new chat",
	"未命名",
	"未命名对话",
	"新对话",
]);

const PRIMARY_SUMMARY_TABLES = ["conversation_summaries", "summaries"] as const;
const FTS_SUMMARY_TABLES = ["conversations_fts"] as const;
const SUMMARY_ID_COLUMNS = ["conversation_id", "cascade_id", "id"] as const;
const SUMMARY_TITLE_COLUMNS = ["title", "summary", "name"] as const;

interface SqliteModule {
	DatabaseSync: typeof NodeDatabaseSync;
}

const require = createRequire(import.meta.url);
let cachedSqliteModule: SqliteModule | null | undefined;

function getSqliteModule(): SqliteModule | null {
	if (cachedSqliteModule !== undefined) return cachedSqliteModule;
	try {
		const mod = require("node:sqlite") as Partial<SqliteModule>;
		cachedSqliteModule = typeof mod?.DatabaseSync === "function" ? (mod as SqliteModule) : null;
	} catch {
		cachedSqliteModule = null;
	}
	return cachedSqliteModule;
}

function truncateCodePoints(text: string, maxChars: number): string {
	const chars = Array.from(text);
	if (chars.length <= maxChars) return text;
	if (maxChars <= 1) return "…";
	return `${chars.slice(0, maxChars - 1).join("").trimEnd()}…`;
}

export function cleanExplicitTitle(
	raw: string | undefined,
	maxChars = DEFAULT_MAX_EXPLICIT_TITLE_CHARS,
): string | undefined {
	if (!raw) return undefined;
	const collapsed = raw
		.replace(/[\x00-\x1f\x7f]+/g, " ")
		.replace(/\s+/g, " ")
		.trim();
	if (!collapsed) return undefined;
	if (PLACEHOLDER_TITLES.has(collapsed.toLowerCase())) return undefined;
	return truncateCodePoints(collapsed, maxChars);
}

export function deriveAntigravityDataDir(fileOrDirPath?: string): string | undefined {
	if (!fileOrDirPath || !fileOrDirPath.trim()) return undefined;
	let cur = path.resolve(fileOrDirPath);
	const isWin = process.platform === "win32";
	while (true) {
		const base = path.basename(cur);
		const isBrain = isWin ? base.toLowerCase() === "brain" : base === "brain";
		if (isBrain) {
			const parent = path.dirname(cur);
			return parent && parent !== cur ? parent : undefined;
		}
		const parent = path.dirname(cur);
		if (parent === cur) break;
		cur = parent;
	}
	return undefined;
}

export function isSafeConversationIdSegment(conversationId: string): boolean {
	if (!conversationId || !conversationId.trim()) return false;
	if (conversationId === "." || conversationId === "..") return false;
	return !/[/\\\0]/.test(conversationId);
}

const SINGLE_CHAR_ESCAPES: Record<string, number> = {
	a: 0x07,
	b: 0x08,
	f: 0x0c,
	n: 0x0a,
	r: 0x0d,
	t: 0x09,
	v: 0x0b,
	"\\": 0x5c,
	'"': 0x22,
	"'": 0x27,
	"?": 0x3f,
};

function skipWhitespaceAndComments(input: string, index: number): number {
	let i = index;
	while (i < input.length) {
		const ch = input[i];
		if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
			i++;
			continue;
		}
		if (ch === "#") {
			while (i < input.length && input[i] !== "\n") {
				i++;
			}
			continue;
		}
		break;
	}
	return i;
}

function appendUtf8String(bytes: number[], text: string): void {
	for (const b of Buffer.from(text, "utf8")) {
		bytes.push(b);
	}
}

function readPbtxtStringLiteral(
	input: string,
	start: number,
	collectBytes?: number[],
): { nextIndex: number; ok: boolean } {
	const quote = input[start];
	if (quote !== '"' && quote !== "'") {
		return { nextIndex: start, ok: false };
	}

	let i = start + 1;
	while (i < input.length) {
		const ch = input[i];
		if (ch === quote) {
			return { nextIndex: i + 1, ok: true };
		}
		if (ch === "\n" || ch === "\r") {
			return { nextIndex: i, ok: false };
		}
		if (ch === "\\") {
			i++;
			if (i >= input.length) {
				return { nextIndex: i, ok: false };
			}
			const esc = input[i];

			const octMatch = /^[0-7]{1,3}/.exec(input.slice(i, i + 3));
			if (octMatch) {
				if (collectBytes) {
					collectBytes.push(Number.parseInt(octMatch[0], 8) & 0xff);
				}
				i += octMatch[0].length;
				continue;
			}

			if (esc === "x" || esc === "X") {
				const hexMatch = /^[0-9a-fA-F]{1,2}/.exec(input.slice(i + 1, i + 3));
				if (hexMatch) {
					if (collectBytes) {
						collectBytes.push(Number.parseInt(hexMatch[0], 16) & 0xff);
					}
					i += 1 + hexMatch[0].length;
					continue;
				}
				if (collectBytes) collectBytes.push(esc.charCodeAt(0));
				i++;
				continue;
			}

			if (esc === "u") {
				const uMatch = /^[0-9a-fA-F]{4}/.exec(input.slice(i + 1, i + 5));
				if (uMatch) {
					const cp = Number.parseInt(uMatch[0], 16);
					i += 5;
					if (cp >= 0xd800 && cp <= 0xdbff) {
						const pairMatch = /^\\u([0-9a-fA-F]{4})/.exec(input.slice(i, i + 6));
						const low = pairMatch ? Number.parseInt(pairMatch[1], 16) : -1;
						if (low >= 0xdc00 && low <= 0xdfff) {
							i += 6;
							const combined = 0x10000 + ((cp - 0xd800) << 10) + (low - 0xdc00);
							if (collectBytes) appendUtf8String(collectBytes, String.fromCodePoint(combined));
						}
					} else if (cp < 0xd800 || cp > 0xdfff) {
						if (collectBytes) appendUtf8String(collectBytes, String.fromCodePoint(cp));
					}
					continue;
				}
			}

			if (esc === "U") {
				const uMatch = /^[0-9a-fA-F]{8}/.exec(input.slice(i + 1, i + 9));
				if (uMatch) {
					const cp = Number.parseInt(uMatch[0], 16);
					i += 9;
					if (cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff)) {
						if (collectBytes) appendUtf8String(collectBytes, String.fromCodePoint(cp));
					}
					continue;
				}
			}

			if (esc in SINGLE_CHAR_ESCAPES) {
				if (collectBytes) collectBytes.push(SINGLE_CHAR_ESCAPES[esc]);
				i++;
				continue;
			}

			const cp = input.codePointAt(i);
			if (cp !== undefined) {
				const str = String.fromCodePoint(cp);
				if (collectBytes) appendUtf8String(collectBytes, str);
				i += str.length;
			} else {
				i++;
			}
			continue;
		}

		const cp = input.codePointAt(i);
		if (cp !== undefined) {
			const str = String.fromCodePoint(cp);
			if (collectBytes) appendUtf8String(collectBytes, str);
			i += str.length;
		} else {
			i++;
		}
	}

	return { nextIndex: i, ok: false };
}

export function parseAnnotationPbtxtTitle(content: string): string | undefined {
	if (!content) return undefined;

	let lastTitle: string | undefined;
	let depth = 0;
	let i = 0;

	while (i < content.length) {
		i = skipWhitespaceAndComments(content, i);
		if (i >= content.length) break;

		const ch = content[i];
		if (ch === '"' || ch === "'") {
			const res = readPbtxtStringLiteral(content, i);
			i = res.nextIndex;
			continue;
		}

		if (ch === "{" || ch === "<") {
			depth++;
			i++;
			continue;
		}

		if (ch === "}" || ch === ">") {
			if (depth > 0) depth--;
			i++;
			continue;
		}

		if (/[A-Za-z_]/.test(ch)) {
			const start = i;
			i++;
			while (i < content.length && /[A-Za-z0-9_]/.test(content[i])) {
				i++;
			}
			const ident = content.slice(start, i);
			if (depth === 0 && ident === "title") {
				let cursor = skipWhitespaceAndComments(content, i);
				if (content[cursor] === ":") {
					cursor = skipWhitespaceAndComments(content, cursor + 1);
					const bytes: number[] = [];
					let sawString = false;
					while (cursor < content.length && (content[cursor] === '"' || content[cursor] === "'")) {
						const lit = readPbtxtStringLiteral(content, cursor, bytes);
						cursor = lit.nextIndex;
						if (!lit.ok) {
							sawString = false;
							break;
						}
						sawString = true;
						cursor = skipWhitespaceAndComments(content, cursor);
					}
					if (sawString) {
						const decoded = Buffer.from(bytes).toString("utf8");
						const cleaned = cleanExplicitTitle(decoded);
						if (cleaned) lastTitle = cleaned;
					}
					i = cursor;
				}
			}
			continue;
		}

		i++;
	}

	return lastTitle;
}

interface FileCacheEntry {
	ino: number;
	size: number;
	mtimeMs: number;
	title?: string;
}

interface DbCacheEntry {
	signature: string;
	titles: Map<string, string>;
}

interface MetadataCacheEntry {
	ino: number;
	size: number;
	mtimeMs: number;
	titles: Map<string, string>;
}

function lruSet<K, V>(cache: Map<K, V>, key: K, value: V, maxEntries: number): void {
	if (cache.has(key)) {
		cache.delete(key);
	} else if (cache.size >= maxEntries) {
		const oldest = cache.keys().next().value;
		if (oldest !== undefined) cache.delete(oldest);
	}
	cache.set(key, value);
}

function lruTouch<K, V>(cache: Map<K, V>, key: K, value: V): void {
	cache.delete(key);
	cache.set(key, value);
}

function statSignature(stat: fs.Stats): string {
	return `${stat.ino}:${stat.mtimeMs}:${stat.size}`;
}

function extractMetadataTitle(entry: unknown): string | undefined {
	if (typeof entry === "string") return cleanExplicitTitle(entry);
	if (!entry || typeof entry !== "object") return undefined;
	const rec = entry as {
		summary?: { Title?: unknown; title?: unknown };
		Title?: unknown;
		title?: unknown;
		name?: unknown;
	};
	const summaryTitle =
		typeof rec.summary?.Title === "string"
			? rec.summary.Title
			: typeof rec.summary?.title === "string"
				? rec.summary.title
				: undefined;
	const directTitle =
		typeof rec.Title === "string"
			? rec.Title
			: typeof rec.title === "string"
				? rec.title
				: typeof rec.name === "string"
					? rec.name
					: undefined;
	return cleanExplicitTitle(summaryTitle ?? directTitle);
}

function parseMetadataJsonTitles(raw: string): Map<string, string> {
	const titles = new Map<string, string>();
	const parsed = JSON.parse(raw) as unknown;
	if (!parsed || typeof parsed !== "object") return titles;

	const root = parsed as Record<string, unknown>;
	if (Array.isArray(root.conversations)) {
		for (const item of root.conversations) {
			if (!item || typeof item !== "object") continue;
			const rec = item as Record<string, unknown>;
			const cid =
				typeof rec.conversation_id === "string"
					? rec.conversation_id
					: typeof rec.conversationId === "string"
						? rec.conversationId
						: typeof rec.cascade_id === "string"
							? rec.cascade_id
							: typeof rec.id === "string"
								? rec.id
								: undefined;
			if (!cid?.trim()) continue;
			const title = extractMetadataTitle(rec);
			if (title) titles.set(cid.trim(), title);
		}
		return titles;
	}

	if (root.conversations && typeof root.conversations === "object") {
		for (const [cid, entry] of Object.entries(root.conversations as Record<string, unknown>)) {
			if (!cid.trim()) continue;
			const title = extractMetadataTitle(entry);
			if (title) titles.set(cid.trim(), title);
		}
		return titles;
	}

	for (const [cid, entry] of Object.entries(root)) {
		if (!cid.trim()) continue;
		const title = extractMetadataTitle(entry);
		if (title) titles.set(cid.trim(), title);
	}
	return titles;
}

export class AntigravityTitleStore {
	private explicitDataDirs?: string[];
	private annotationCache = new Map<string, FileCacheEntry>();
	private summariesDbCache = new Map<string, DbCacheEntry>();
	private metadataJsonCache = new Map<string, MetadataCacheEntry>();

	constructor(opts?: { dataDirs?: string[] }) {
		if (opts?.dataDirs !== undefined) {
			const seen = new Set<string>();
			const dirs: string[] = [];
			for (const dir of opts.dataDirs) {
				const trimmed = dir.trim();
				if (!trimmed) continue;
				const resolved = path.resolve(trimmed);
				if (!seen.has(resolved)) {
					seen.add(resolved);
					dirs.push(resolved);
				}
			}
			this.explicitDataDirs = dirs;
		}
	}

	private readCachedAnnotationTitle(pbtxtPath: string): string | undefined {
		let stat: fs.Stats;
		try {
			stat = fs.statSync(pbtxtPath);
			if (!stat.isFile() || stat.size > MAX_ANNOTATION_BYTES) {
				this.annotationCache.delete(pbtxtPath);
				return undefined;
			}
		} catch {
			this.annotationCache.delete(pbtxtPath);
			return undefined;
		}

		const cached = this.annotationCache.get(pbtxtPath);
		if (cached && cached.ino === stat.ino && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) {
			lruTouch(this.annotationCache, pbtxtPath, cached);
			return cached.title;
		}

		let title: string | undefined;
		try {
			title = parseAnnotationPbtxtTitle(fs.readFileSync(pbtxtPath, "utf8"));
		} catch {
			return cached?.title;
		}

		lruSet(
			this.annotationCache,
			pbtxtPath,
			{
				ino: stat.ino,
				size: stat.size,
				mtimeMs: stat.mtimeMs,
				title,
			},
			MAX_ANNOTATION_CACHE_ENTRIES,
		);
		return title;
	}

	private readTableTitles(
		db: NodeDatabaseSync,
		allowedTable: string,
	): Array<[string, string]> {
		const cols = db.prepare(`PRAGMA table_info("${allowedTable}")`).all() as Array<{ name?: unknown }>;
		const colNames = new Set(
			cols.map((c) => (typeof c.name === "string" ? c.name.trim().toLowerCase() : "")).filter(Boolean),
		);
		const idCol = SUMMARY_ID_COLUMNS.find((col) => colNames.has(col));
		const titleCol = SUMMARY_TITLE_COLUMNS.find((col) => colNames.has(col));
		if (!idCol || !titleCol) return [];

		const rows = db
			.prepare(
				`SELECT "${idCol}" AS cid, "${titleCol}" AS title FROM "${allowedTable}" WHERE "${titleCol}" IS NOT NULL AND "${titleCol}" != ''`,
			)
			.all() as Array<{ cid?: unknown; title?: unknown }>;

		const out: Array<[string, string]> = [];
		for (const row of rows) {
			if (typeof row.cid !== "string" || !row.cid.trim()) continue;
			if (typeof row.title !== "string") continue;
			const cleaned = cleanExplicitTitle(row.title);
			if (cleaned) out.push([row.cid.trim(), cleaned]);
		}
		return out;
	}

	private readSummariesDatabase(dbPath: string): Map<string, string> | undefined {
		const sqlite = getSqliteModule();
		if (!sqlite) return undefined;

		let db: NodeDatabaseSync | undefined;
		try {
			db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
			db.exec("PRAGMA query_only = ON; PRAGMA busy_timeout = 200;");

			const tableRows = db
				.prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'view')")
				.all() as Array<{ name?: unknown }>;
			const presentTables = new Set(
				tableRows
					.map((r) => (typeof r.name === "string" ? r.name.trim().toLowerCase() : ""))
					.filter(Boolean),
			);

			const titles = new Map<string, string>();
			for (const tableName of PRIMARY_SUMMARY_TABLES) {
				if (!presentTables.has(tableName)) continue;
				for (const [cid, title] of this.readTableTitles(db, tableName)) {
					titles.set(cid, title);
				}
			}

			for (const tableName of FTS_SUMMARY_TABLES) {
				if (!presentTables.has(tableName)) continue;
				for (const [cid, title] of this.readTableTitles(db, tableName)) {
					if (!titles.has(cid)) {
						titles.set(cid, title);
					}
				}
			}

			return titles;
		} catch {
			return undefined;
		} finally {
			if (db) {
				try {
					db.close();
				} catch {
					// Best-effort close.
				}
			}
		}
	}

	private readCachedSummariesDbTitle(dbPath: string, conversationId: string): string | undefined {
		let dbStat: fs.Stats;
		try {
			dbStat = fs.statSync(dbPath);
			if (!dbStat.isFile()) {
				this.summariesDbCache.delete(dbPath);
				return undefined;
			}
		} catch {
			this.summariesDbCache.delete(dbPath);
			return undefined;
		}

		let walSig = "none";
		try {
			const walStat = fs.statSync(`${dbPath}-wal`);
			if (walStat.isFile()) {
				walSig = statSignature(walStat);
			}
		} catch {
			walSig = "none";
		}

		const signature = `${statSignature(dbStat)}|${walSig}`;
		const cached = this.summariesDbCache.get(dbPath);
		if (cached && cached.signature === signature) {
			lruTouch(this.summariesDbCache, dbPath, cached);
			return cached.titles.get(conversationId);
		}

		const titles = this.readSummariesDatabase(dbPath);
		if (titles === undefined) {
			return cached?.titles.get(conversationId);
		}

		lruSet(this.summariesDbCache, dbPath, { signature, titles }, MAX_DB_CACHE_ENTRIES);
		return titles.get(conversationId);
	}

	private readCachedMetadataJsonTitle(metaPath: string, conversationId: string): string | undefined {
		let stat: fs.Stats;
		try {
			stat = fs.statSync(metaPath);
			if (!stat.isFile() || stat.size > MAX_METADATA_JSON_BYTES) {
				this.metadataJsonCache.delete(metaPath);
				return undefined;
			}
		} catch {
			this.metadataJsonCache.delete(metaPath);
			return undefined;
		}

		const cached = this.metadataJsonCache.get(metaPath);
		if (cached && cached.ino === stat.ino && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) {
			lruTouch(this.metadataJsonCache, metaPath, cached);
			return cached.titles.get(conversationId);
		}

		let titles: Map<string, string>;
		try {
			titles = parseMetadataJsonTitles(fs.readFileSync(metaPath, "utf8"));
		} catch {
			return cached?.titles.get(conversationId);
		}

		lruSet(
			this.metadataJsonCache,
			metaPath,
			{
				ino: stat.ino,
				size: stat.size,
				mtimeMs: stat.mtimeMs,
				titles,
			},
			MAX_META_CACHE_ENTRIES,
		);
		return titles.get(conversationId);
	}

	resolveTitle(opts: {
		conversationId?: string;
		transcriptPath?: string;
		artifactDirectoryPath?: string;
	}): string | undefined {
		const cid = opts.conversationId?.trim();
		if (!cid) return undefined;

		const candidateDirs = [
			deriveAntigravityDataDir(opts.artifactDirectoryPath),
			deriveAntigravityDataDir(opts.transcriptPath),
			...(this.explicitDataDirs ?? getAntigravityDataDirs()),
		];

		const dataDirs: string[] = [];
		const seen = new Set<string>();
		for (const dir of candidateDirs) {
			if (!dir || !dir.trim()) continue;
			const resolved = path.resolve(dir);
			if (!seen.has(resolved)) {
				seen.add(resolved);
				dataDirs.push(resolved);
			}
		}

		const safeSegment = isSafeConversationIdSegment(cid);
		for (const dataDir of dataDirs) {
			if (safeSegment) {
				const pbtxtTitle = this.readCachedAnnotationTitle(path.join(dataDir, "annotations", `${cid}.pbtxt`));
				if (pbtxtTitle) return pbtxtTitle;
			}

			const dbTitle = this.readCachedSummariesDbTitle(path.join(dataDir, "conversation_summaries.db"), cid);
			if (dbTitle) return dbTitle;

			const metaTitle = this.readCachedMetadataJsonTitle(
				path.join(dataDir, "cache", "conversation_metadata.json"),
				cid,
			);
			if (metaTitle) return metaTitle;
		}

		return undefined;
	}
}
