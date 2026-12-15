import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { SessionManager } from "@earendil-works/pi-coding-agent";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
	AntigravityTitleStore,
	cleanExplicitTitle,
	deriveAntigravityDataDir,
	extractTitleFromSessionManager,
	normalizeTitleText,
	parseAnnotationPbtxtTitle,
	readFirstTranscriptTitle,
	SessionTitleResolver,
} from "../src/hub/session-title.js";
import type { BridgeContext, InspectInfo, SessionSummary } from "../src/types.js";
import { createDashboardState } from "../ui/dashboard/state.js";
import { renderMemoryTab } from "../ui/dashboard/views/memory.js";
import { renderResetConfirmBar, renderSidebarInner, renderTopbarInner } from "../ui/dashboard/views/topbar.js";

const createdTmpDirs: string[] = [];

function tmpDir(prefix = "pi-partner-title-"): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	createdTmpDirs.push(dir);
	return dir;
}

afterAll(() => {
	for (const dir of createdTmpDirs) {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

function makeBridge(overrides: Partial<BridgeContext> = {}): BridgeContext {
	return {
		conversationId: "conv-1",
		workspacePaths: ["/workspace/pi-partner"],
		cwd: "/workspace/pi-partner",
		updatedAt: "2026-12-15T12:00:00.000Z",
		...overrides,
	};
}

function makeMockSm(entries: unknown[]): SessionManager {
	return {
		getBranch: () => entries,
	} as unknown as SessionManager;
}

describe("normalizeTitleText", () => {
	it("strips Antigravity envelopes, system wrappers, and attached files boilerplate", () => {
		const raw = [
			"<ADDITIONAL_METADATA>meta</ADDITIONAL_METADATA>",
			"<USER_REQUEST>",
			"<EPHEMERAL_MESSAGE>hidden notice</EPHEMERAL_MESSAGE>",
			"<system-reminder>reminder text</system-reminder>",
			'<skill name="pi-delegate" location="/tmp/SKILL.md">',
			"# Skill body",
			"</skill>",
			"Fix dashboard sidebar titles in [topbar.ts](file:///home/user/ui/topbar.ts)",
			"",
			"Attached files available in the workspace:",
			"- file:///home/user/image.png",
			"</USER_REQUEST>",
		].join("\n");

		expect(normalizeTitleText(raw)).toBe("Fix dashboard sidebar titles in topbar.ts");
	});

	it("returns undefined for attachment-only or empty prompts", () => {
		expect(normalizeTitleText(undefined)).toBeUndefined();
		expect(normalizeTitleText("   \n\t  ")).toBeUndefined();
		expect(
			normalizeTitleText(
				"<USER_REQUEST>\nAttached files available in the workspace:\n- file:///tmp/img.png\n</USER_REQUEST>",
			),
		).toBeUndefined();
	});

	it("skips code fences, horizontal rules, HTML comments, bare slash commands, and generic headings", () => {
		const md = [
			"<!-- hidden comment -->",
			"---",
			"```ts",
			"```",
			"/pi-delegate",
			"### Goal",
			"- Implement **session title** resolution",
			"Additional details here",
		].join("\n");

		expect(normalizeTitleText(md)).toBe("Implement **session title** resolution");

		expect(normalizeTitleText("/skill:team-tdd Build cache invalidation\nMore details")).toBe(
			"Build cache invalidation",
		);
		expect(normalizeTitleText("### 任务目标：\n优化会话列表展示")).toBe("优化会话列表展示");
		expect(normalizeTitleText("## Goal")).toBe("Goal");
	});

	it("joins short or colon-terminated lead lines and truncates CJK/emoji safely", () => {
		expect(normalizeTitleText("Task:\nFix OAuth redirect")).toBe("Task: Fix OAuth redirect");
		expect(normalizeTitleText("背景：\n左侧会话列表全显示文件夹")).toBe("背景：左侧会话列表全显示文件夹");
		expect(normalizeTitleText("登录页\n修复移动端样式")).toBe("登录页 修复移动端样式");

		const emojis = "🚀".repeat(15);
		const truncated = normalizeTitleText(emojis, 10);
		expect(truncated).toBe(`${"🚀".repeat(9)}…`);
		expect(Array.from(truncated ?? "").length).toBe(10);
	});
});

describe("readFirstTranscriptTitle & SessionTitleResolver", () => {
	it("skips bookkeeping steps and attachment-only first input to find the first meaningful USER_INPUT", () => {
		const dir = tmpDir();
		const transcriptPath = path.join(dir, "transcript.jsonl");
		const lines = [
			{ step_index: 0, type: "CONVERSATION_HISTORY", content: "history" },
			{ step_index: 1, type: "CHECKPOINT", content: "chk" },
			{
				step_index: 2,
				type: "USER_INPUT",
				content: "<USER_REQUEST>\nAttached files available in the workspace:\n- file:///tmp/a.png\n</USER_REQUEST>",
			},
			{ step_index: 3, type: "PLANNER_RESPONSE", content: "Waiting for prompt" },
			{
				step_index: 4,
				type: "USER_INPUT",
				content: "<USER_REQUEST>\n这里都是按文件夹显示的，用标题显示不好吗\n</USER_REQUEST>",
			},
		];
		fs.writeFileSync(transcriptPath, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);

		expect(readFirstTranscriptTitle(transcriptPath)).toBe("这里都是按文件夹显示的，用标题显示不好吗");
	});

	it("decodes multi-byte UTF-8 CJK characters split across the 32KB chunk boundary", () => {
		const dir = tmpDir();
		const transcriptPath = path.join(dir, "chunk-boundary.jsonl");
		// Create a bookkeeping step whose JSON line ends right before 32KB so the USER_INPUT CJK text straddles 32KB.
		const targetChunk = 32 * 1024;
		const padLinePrefix = `${JSON.stringify({ step_index: 0, type: "CONVERSATION_HISTORY", content: "a" })}\n`;
		const fillerNeeded = Math.max(100, targetChunk - padLinePrefix.length - 85);
		const paddingStep = JSON.stringify({
			step_index: 0,
			type: "CONVERSATION_HISTORY",
			content: "x".repeat(fillerNeeded),
		});
		const userStep = JSON.stringify({
			step_index: 1,
			type: "USER_INPUT",
			content: `<USER_REQUEST>\n${"中".repeat(40)}跨块标题测试\n</USER_REQUEST>`,
		});
		fs.writeFileSync(transcriptPath, `${paddingStep}\n${userStep}\n`);

		const title = readFirstTranscriptTitle(transcriptPath);
		expect(title).toBe(`${"中".repeat(40)}跨块标题测试`);
		expect(title).not.toContain("\uFFFD");
	});

	it("handles transcripts whose size is an exact 32KB multiple without a trailing newline", () => {
		const dir = tmpDir();
		const transcriptPath = path.join(dir, "exact-32k.jsonl");
		const targetBytes = 32 * 1024;
		const userLine = JSON.stringify({
			step_index: 1,
			type: "USER_INPUT",
			content: "<USER_REQUEST>Exact 32KB boundary title</USER_REQUEST>",
		});
		const basePad = JSON.stringify({ step_index: 0, type: "CONVERSATION_HISTORY", content: "" });
		const padCount = targetBytes - Buffer.byteLength(`${basePad}\n${userLine}`, "utf8");
		const padLine = JSON.stringify({ step_index: 0, type: "CONVERSATION_HISTORY", content: "a".repeat(padCount) });
		const payload = `${padLine}\n${userLine}`;
		expect(Buffer.byteLength(payload, "utf8")).toBe(targetBytes);
		fs.writeFileSync(transcriptPath, payload);

		expect(readFirstTranscriptTitle(transcriptPath)).toBe("Exact 32KB boundary title");
	});

	it("extracts prefix of oversized single-line USER_INPUT exceeding 256KB scan cap", () => {
		const dir = tmpDir();
		const transcriptPath = path.join(dir, "oversized.jsonl");
		const hugeBody = "Fix memory leak in worker pool\n" + "a".repeat(300 * 1024);
		const oversizedLine = JSON.stringify({
			step_index: 0,
			type: "USER_INPUT",
			content: `<USER_REQUEST>\n${hugeBody}\n</USER_REQUEST>`,
		});
		fs.writeFileSync(transcriptPath, `${oversizedLine}\n`);

		expect(readFirstTranscriptTitle(transcriptPath)).toBe("Fix memory leak in worker pool");
	});

	it("caches transcript titles across append-only growth and invalidates on file shrink or inode replacement", () => {
		const dir = tmpDir();
		const transcriptPath = path.join(dir, "cached.jsonl");
		fs.writeFileSync(
			transcriptPath,
			`${JSON.stringify({ step_index: 0, type: "USER_INPUT", content: "<USER_REQUEST>Initial title</USER_REQUEST>" })}\n`,
		);

		const resolver = new SessionTitleResolver({ antigravityDataDirs: [] });
		const openSpy = vi.spyOn(fs, "openSync");

		expect(resolver.resolve({ bridge: makeBridge({ transcriptPath }) })).toBe("Initial title");
		expect(openSpy).toHaveBeenCalledTimes(1);

		// Append new step -> size increases, same inode, cached title must be reused without re-opening file
		fs.appendFileSync(
			transcriptPath,
			`${JSON.stringify({ step_index: 1, type: "PLANNER_RESPONSE", content: "ok" })}\n`,
		);
		expect(resolver.resolve({ bridge: makeBridge({ transcriptPath }) })).toBe("Initial title");
		expect(openSpy).toHaveBeenCalledTimes(1);

		// Truncate to shorter content -> size shrinks -> cache invalidates and re-reads
		fs.writeFileSync(
			transcriptPath,
			`${JSON.stringify({ step_index: 0, type: "USER_INPUT", content: "<USER_REQUEST>Short</USER_REQUEST>" })}\n`,
		);
		expect(resolver.resolve({ bridge: makeBridge({ transcriptPath }) })).toBe("Short");
		expect(openSpy).toHaveBeenCalledTimes(2);

		// Replace file via atomic rename (new inode, larger size) -> cache invalidates and re-reads
		const tmpFile = path.join(dir, "cached.jsonl.tmp");
		fs.writeFileSync(
			tmpFile,
			`${JSON.stringify({ step_index: 0, type: "USER_INPUT", content: "<USER_REQUEST>Replaced conversation title</USER_REQUEST>" })}\n`,
		);
		fs.renameSync(tmpFile, transcriptPath);
		expect(resolver.resolve({ bridge: makeBridge({ transcriptPath }) })).toBe("Replaced conversation title");
		expect(openSpy).toHaveBeenCalledTimes(3);

		openSpy.mockRestore();
	});

	it("enforces full fallback priority order and skips synced artifact user messages", () => {
		const dir = tmpDir();
		const transcriptPath = path.join(dir, "priority.jsonl");
		fs.writeFileSync(
			transcriptPath,
			`${JSON.stringify({ step_index: 0, type: "USER_INPUT", content: "<USER_REQUEST>From transcript</USER_REQUEST>" })}\n`,
		);

		const resolver = new SessionTitleResolver({ antigravityDataDirs: [] });

		const smWithInfo = makeMockSm([
			{ type: "session_info", name: "Old Explicit" },
			{ type: "session_info", name: "Latest Explicit" },
			{ type: "message", message: { role: "user", content: "[Synced Antigravity plan/artifacts]\n### plan.md" } },
			{ type: "message", message: { role: "user", content: "First real SM user message" } },
		]);

		// 1. bridge.title wins over everything
		expect(
			resolver.resolve({
				bridge: makeBridge({ title: "Bridge Explicit", transcriptPath, firstUserInput: "First input", lastUserInput: "Last input" }),
				sessionManager: smWithInfo,
				runLabel: "Run Label",
				runTask: "Run Task",
			}),
		).toBe("Bridge Explicit");

		// 2. session_info.name wins over transcriptPath
		expect(
			resolver.resolve({
				bridge: makeBridge({ transcriptPath, firstUserInput: "First input", lastUserInput: "Last input" }),
				sessionManager: smWithInfo,
				runLabel: "Run Label",
				runTask: "Run Task",
			}),
		).toBe("Latest Explicit");

		// 3. transcriptPath wins over firstUserInput & SM user message
		const smUserOnly = makeMockSm([
			{ type: "message", message: { role: "user", content: "[Synced Antigravity plan/artifacts]\n### plan.md" } },
			{ type: "message", message: { role: "user", content: [{ type: "text", text: "First real SM user message" }] } },
		]);
		expect(
			resolver.resolve({
				bridge: makeBridge({ transcriptPath, firstUserInput: "First input", lastUserInput: "Last input" }),
				sessionManager: smUserOnly,
				runLabel: "Run Label",
				runTask: "Run Task",
			}),
		).toBe("From transcript");

		// 4. bridge.firstUserInput wins over SM user message
		expect(
			resolver.resolve({
				bridge: makeBridge({ firstUserInput: "First input", lastUserInput: "Last input" }),
				sessionManager: smUserOnly,
				runLabel: "Run Label",
				runTask: "Run Task",
			}),
		).toBe("First input");

		// 5. SM first user message wins over runLabel/runTask
		expect(
			resolver.resolve({
				bridge: makeBridge({ lastUserInput: "Last input" }),
				sessionManager: smUserOnly,
				runLabel: "Run Label",
				runTask: "Run Task",
			}),
		).toBe("First real SM user message");

		// 6. runLabel wins over runTask, runTask wins over lastUserInput
		expect(
			resolver.resolve({
				bridge: makeBridge({ lastUserInput: "Last input" }),
				runLabel: "Run Label",
				runTask: "Run Task",
			}),
		).toBe("Run Label");
		expect(
			resolver.resolve({
				bridge: makeBridge({ lastUserInput: "Last input" }),
				runTask: "Run Task",
			}),
		).toBe("Run Task");

		// 7. lastUserInput as final fallback
		expect(resolver.resolve({ bridge: makeBridge({ lastUserInput: "Last input" }) })).toBe("Last input");

		// Extract directly skips synthetic artifact messages
		expect(extractTitleFromSessionManager(smUserOnly)).toEqual({
			explicitTitle: undefined,
			firstUserTitle: "First real SM user message",
		});
	});
});

describe("Antigravity native title resolution", () => {
	it("cleanExplicitTitle preserves prefixes, normalizes whitespace, and rejects placeholders", () => {
		expect(cleanExplicitTitle("#123 Fix -v flag")).toBe("#123 Fix -v flag");
		expect(cleanExplicitTitle("- Keep leading dash")).toBe("- Keep leading dash");
		expect(cleanExplicitTitle("Line 1\r\n\tLine 2   end\x07")).toBe("Line 1 Line 2 end");
		expect(cleanExplicitTitle("")).toBeUndefined();
		expect(cleanExplicitTitle("   \n\t  ")).toBeUndefined();
		expect(cleanExplicitTitle("Untitled")).toBeUndefined();
		expect(cleanExplicitTitle("Untitled Conversation")).toBeUndefined();
		expect(cleanExplicitTitle("  (untitled)  ")).toBeUndefined();
		expect(cleanExplicitTitle("New Conversation")).toBeUndefined();
		expect(cleanExplicitTitle("new chat")).toBeUndefined();
		expect(cleanExplicitTitle("未命名")).toBeUndefined();
		expect(cleanExplicitTitle("未命名对话")).toBeUndefined();
		expect(cleanExplicitTitle("新对话")).toBeUndefined();

		const emojis = "🚀".repeat(15);
		expect(cleanExplicitTitle(emojis, 10)).toBe(`${"🚀".repeat(9)}…`);
	});

	it("deriveAntigravityDataDir resolves appDataDir across Desktop, CLI, and nested brain paths", () => {
		expect(
			deriveAntigravityDataDir("/home/user/.gemini/antigravity/brain/cid-1/.system_generated/logs/transcript.jsonl"),
		).toBe(path.resolve("/home/user/.gemini/antigravity"));
		expect(deriveAntigravityDataDir("/home/user/.gemini/antigravity-cli/brain/cid-2")).toBe(
			path.resolve("/home/user/.gemini/antigravity-cli"),
		);
		expect(
			deriveAntigravityDataDir("/home/user/.gemini/jetski/brain/v1/default/devbox/cid-3"),
		).toBe(path.resolve("/home/user/.gemini/jetski"));
		expect(deriveAntigravityDataDir("/workspace/repo/transcript.jsonl")).toBeUndefined();
		expect(deriveAntigravityDataDir(undefined)).toBeUndefined();
	});

	it("parseAnnotationPbtxtTitle parses Protobuf TextFormat strings, escapes, comments, and nesting", () => {
		expect(parseAnnotationPbtxtTitle('title: "Optimize sidebar"\narchived: false\n')).toBe("Optimize sidebar");
		expect(parseAnnotationPbtxtTitle('title:"Port tds to python" last_user_view_time:{seconds:1788}')).toBe(
			"Port tds to python",
		);
		expect(parseAnnotationPbtxtTitle("title: 'Single quoted title'\n")).toBe("Single quoted title");
		expect(
			parseAnnotationPbtxtTitle(
				[
					"# header comment",
					'subtitle: "Not the title"',
					'note: "string containing title: \\"Fake\\" and { braces }"',
					"metadata {",
					'  title: "Nested title must be ignored"',
					"}",
					"extra <",
					'  title: "Angle nested title"',
					">",
					'title: "Multi " # inline comment',
					'  "part title"',
				].join("\n"),
			),
		).toBe("Multi part title");

		// Octal UTF-8 encoded Chinese ("优化标题")
		expect(parseAnnotationPbtxtTitle('title: "\\344\\274\\230\\345\\214\\226\\346\\240\\207\\351\\242\\230"\n')).toBe(
			"优化标题",
		);
		// Hex, Unicode BMP, supplementary, and escaped quotes/backslashes
		expect(
			parseAnnotationPbtxtTitle('title: "\\x41\\u4e2d\\U0001F680 \\"quoted\\" \\\\slash"\n'),
		).toBe('A中🚀 "quoted" \\slash');
		// Placeholders rejected, multiple top-level valid titles keep last valid
		expect(parseAnnotationPbtxtTitle('title: "Untitled Conversation"\n')).toBeUndefined();
		expect(parseAnnotationPbtxtTitle('title: "Initial Real"\ntitle: "Renamed Real"\ntitle: "Untitled"\n')).toBe(
			"Renamed Real",
		);
	});

	it("reads conversation_summaries.db in WAL mode read-only and invalidates cache on WAL commits", () => {
		const dataDir = tmpDir();
		const dbPath = path.join(dataDir, "conversation_summaries.db");
		const walWriter = new DatabaseSync(dbPath);
		try {
			walWriter.exec("PRAGMA journal_mode = WAL;");
			walWriter.exec("PRAGMA wal_autocheckpoint = 0;");
			walWriter.exec("CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, title TEXT);");
			walWriter.exec("CREATE VIRTUAL TABLE conversations_fts USING fts5(conversation_id, title, user_body);");
			walWriter.prepare("INSERT INTO conversation_summaries VALUES (?, ?)").run("conv-wal", "优化侧栏会话标题");
			walWriter.prepare("INSERT INTO conversation_summaries VALUES (?, ?)").run("conv-fts-fallback", "");
			walWriter
				.prepare("INSERT INTO conversations_fts VALUES (?, ?, ?)")
				.run("conv-wal", "Stale FTS Title", "body");
			walWriter
				.prepare("INSERT INTO conversations_fts VALUES (?, ?, ?)")
				.run("conv-fts-fallback", "历史 FTS 标题", "body");

			expect(fs.existsSync(`${dbPath}-wal`)).toBe(true);
			const store = new AntigravityTitleStore({ dataDirs: [dataDir] });

			// Reads uncommitted WAL frames cleanly; non-empty primary wins over stale FTS; empty primary falls back to FTS
			expect(store.resolveTitle({ conversationId: "conv-wal" })).toBe("优化侧栏会话标题");
			expect(store.resolveTitle({ conversationId: "conv-fts-fallback" })).toBe("历史 FTS 标题");

			// Mutate via writer without checkpointing DB -> -wal changes -> cache must invalidate immediately
			walWriter.prepare("UPDATE conversation_summaries SET title = ? WHERE conversation_id = ?").run(
				"重命名后的实时标题",
				"conv-wal",
			);
			expect(store.resolveTitle({ conversationId: "conv-wal" })).toBe("重命名后的实时标题");
		} finally {
			walWriter.close();
		}
	});

	it("supports alternate summaries(cascade_id, summary) schema and tolerates corrupt DB files", () => {
		const altDir = tmpDir();
		const altDbPath = path.join(altDir, "conversation_summaries.db");
		const db = new DatabaseSync(altDbPath);
		db.exec("CREATE TABLE summaries (cascade_id TEXT PRIMARY KEY, summary TEXT);");
		db.prepare("INSERT INTO summaries VALUES (?, ?)").run("casc-1", "Refactor crawler worker pool");
		db.close();

		const altStore = new AntigravityTitleStore({ dataDirs: [altDir] });
		expect(altStore.resolveTitle({ conversationId: "casc-1" })).toBe("Refactor crawler worker pool");

		// Corrupt DB must not throw and should cleanly fall back to transcript.jsonl
		const corruptDir = tmpDir();
		fs.writeFileSync(path.join(corruptDir, "conversation_summaries.db"), "corrupt-sqlite-bytes");
		const transcriptPath = path.join(corruptDir, "transcript.jsonl");
		fs.writeFileSync(
			transcriptPath,
			`${JSON.stringify({ step_index: 0, type: "USER_INPUT", content: "<USER_REQUEST>Fallback from transcript</USER_REQUEST>" })}\n`,
		);
		const resolver = new SessionTitleResolver({ antigravityDataDirs: [corruptDir] });
		expect(
			resolver.resolve({ bridge: makeBridge({ conversationId: "c-corrupt", transcriptPath }) }),
		).toBe("Fallback from transcript");
	});

	it("prefers annotations/*.pbtxt over DB, caches metadata.json, guards traversal, and enforces full priority order", () => {
		const dataDir = tmpDir();
		const annotationsDir = path.join(dataDir, "annotations");
		const cacheDir = path.join(dataDir, "cache");
		const transcriptDir = path.join(dataDir, "brain", "conv-prio", ".system_generated", "logs");
		fs.mkdirSync(annotationsDir, { recursive: true });
		fs.mkdirSync(cacheDir, { recursive: true });
		fs.mkdirSync(transcriptDir, { recursive: true });

		// Escape target outside annotations/ must never be read for traversal cid
		fs.writeFileSync(path.join(dataDir, "escape.pbtxt"), 'title: "Escaped Secret"\n');

		const db = new DatabaseSync(path.join(dataDir, "conversation_summaries.db"));
		db.exec("CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, title TEXT);");
		db.prepare("INSERT INTO conversation_summaries VALUES (?, ?)").run("conv-db-only", "Title From SQLite DB");
		db.prepare("INSERT INTO conversation_summaries VALUES (?, ?)").run("conv-prio", "DB Title For Prio");
		db.close();

		const pbtxtPath = path.join(annotationsDir, "conv-prio.pbtxt");
		fs.writeFileSync(pbtxtPath, 'title: "Renamed Title In Annotation"\n');

		const metaPath = path.join(cacheDir, "conversation_metadata.json");
		fs.writeFileSync(
			metaPath,
			JSON.stringify({
				conversations: {
					"conv-cli-meta": { summary: { Title: "CLI Metadata Title" } },
					"conv-db-only": { summary: { Title: "Stale Metadata Title" } },
				},
			}),
		);

		const transcriptPath = path.join(transcriptDir, "transcript.jsonl");
		fs.writeFileSync(
			transcriptPath,
			`${JSON.stringify({
				step_index: 0,
				type: "USER_INPUT",
				content: "<USER_REQUEST>这里都是按文件夹显示的，看着实在太没有辨识度了，用标题显示不好吗</USER_REQUEST>",
			})}\n`,
		);

		const resolver = new SessionTitleResolver({ antigravityDataDirs: [dataDir] });
		const smWithInfo = makeMockSm([{ type: "session_info", name: "#42 Pi Explicit Name" }]);
		const smUserOnly = makeMockSm([{ type: "message", message: { role: "user", content: "SM user prompt" } }]);

		// Priority: bridge.title > session_info.name > annotations/*.pbtxt > conversation_summaries.db > metadata.json > transcript
		expect(
			resolver.resolve({
				conversationId: "conv-prio",
				bridge: makeBridge({ conversationId: "conv-prio", title: "Explicit Bridge Title", transcriptPath }),
				sessionManager: smWithInfo,
			}),
		).toBe("Explicit Bridge Title");

		expect(
			resolver.resolve({
				conversationId: "conv-prio",
				bridge: makeBridge({ conversationId: "conv-prio", transcriptPath }),
				sessionManager: smWithInfo,
			}),
		).toBe("#42 Pi Explicit Name");

		// Annotations .pbtxt wins over DB and metadata and raw USER_INPUT transcript
		expect(
			resolver.resolve({
				conversationId: "conv-prio",
				bridge: makeBridge({ conversationId: "conv-prio", transcriptPath }),
				sessionManager: smUserOnly,
			}),
		).toBe("Renamed Title In Annotation");

		// Cache invalidates when .pbtxt changes on disk (use distinct size/content)
		fs.writeFileSync(pbtxtPath, 'title: "Updated Annotation Title V2"\n');
		expect(
			resolver.resolve({
				conversationId: "conv-prio",
				bridge: makeBridge({ conversationId: "conv-prio", transcriptPath }),
			}),
		).toBe("Updated Annotation Title V2");

		// SQLite DB wins over metadata.json
		expect(resolver.resolve({ conversationId: "conv-db-only" })).toBe("Title From SQLite DB");

		// metadata.json resolves when DB has no entry and caches/invalidates on edit
		expect(resolver.resolve({ conversationId: "conv-cli-meta" })).toBe("CLI Metadata Title");
		fs.writeFileSync(
			metaPath,
			JSON.stringify({
				conversations: {
					"conv-cli-meta": { summary: { Title: "Updated CLI Metadata Title" } },
				},
			}),
		);
		expect(resolver.resolve({ conversationId: "conv-cli-meta" })).toBe("Updated CLI Metadata Title");

		// Derived appDataDir works even when explicit antigravityDataDirs is empty []
		const derivedOnlyResolver = new SessionTitleResolver({ antigravityDataDirs: [] });
		expect(
			derivedOnlyResolver.resolve({
				conversationId: "conv-prio",
				bridge: makeBridge({ conversationId: "conv-prio", transcriptPath }),
			}),
		).toBe("Updated Annotation Title V2");

		// Traversal attempt cannot read ../escape.pbtxt
		const traversalStore = new AntigravityTitleStore({ dataDirs: [dataDir] });
		expect(traversalStore.resolveTitle({ conversationId: "../escape" })).toBeUndefined();
	});
});

describe("Dashboard conversation title UI rendering", () => {
	it("renders conversation titles with workspace metadata, omits idle Ready pills, and falls back cleanly", () => {
		const s = createDashboardState("0.3.1");
		s.lang = "zh";
		const nowIso = new Date().toISOString();
		const titledSession: SessionSummary = {
			conversationId: "conv-titled",
			title: "修复会话列表只显示文件夹的问题",
			cwd: "/home/antigravity/hjd-hitsz/pi_partner",
			sessionFile: "/tmp/conv-titled.jsonl",
			model: "openai/deepseek-v4.1-flash",
			lastSyncedStepIndex: 12,
			updatedAt: nowIso,
		};
		const runningSession: SessionSummary = {
			conversationId: "conv-running",
			title: "Implement worktree diff",
			cwd: "/home/antigravity/marsupial",
			sessionFile: "/tmp/conv-running.jsonl",
			model: "openai/deepseek-v4.1-flash",
			lastSyncedStepIndex: 4,
			lastRunStatus: "running",
			updatedAt: nowIso,
		};
		const untitledSession: SessionSummary = {
			conversationId: "conv-untitled",
			cwd: "/home/antigravity/marsupial-explorer",
			sessionFile: "/tmp/conv-untitled.jsonl",
			model: "openai/deepseek-v4.1-flash",
			lastSyncedStepIndex: 0,
			updatedAt: nowIso,
		};
		s.sessions = [titledSession, runningSession, untitledSession];
		s.selectedCid = "conv-titled";

		const sidebarHtml = renderSidebarInner(s);
		expect(sidebarHtml).toContain('<span class="session-nav-title">修复会话列表只显示文件夹的问题</span>');
		expect(sidebarHtml).toContain('<span class="session-nav-ws">');
		expect(sidebarHtml).toContain("pi_partner");
		// Idle session without lastRunStatus must not render "就绪" or "Ready" pill
		expect(sidebarHtml).not.toContain("就绪");
		expect(sidebarHtml).not.toContain("Ready");
		// Running session renders compact status badge
		expect(sidebarHtml).toContain('class="session-nav-status is-running"');
		expect(sidebarHtml).toContain("运行中");
		// Untitled session falls back to workspace folder as title and separates model and step without middle-dot
		expect(sidebarHtml).toContain('<span class="session-nav-title">marsupial-explorer</span>');
		expect(sidebarHtml).toContain(
			'<span class="session-nav-model mono truncate">deepseek-v4.1-flash</span><span class="session-nav-step mono">#0</span>',
		);
		// Rich tooltip contains title, cwd, and model (step)
		expect(sidebarHtml).toContain(
			'title="修复会话列表只显示文件夹的问题\n/home/antigravity/hjd-hitsz/pi_partner\ndeepseek-v4.1-flash (#12)"',
		);
		expect(sidebarHtml).not.toContain("·");

		const topbarHtml = renderTopbarInner(s);
		expect(topbarHtml).toContain('id="sessions-trigger-btn"');
		expect(topbarHtml).toContain('title="修复会话列表只显示文件夹的问题"');
		expect(topbarHtml).toContain('<span class="truncate">修复会话列表只显示文件夹的问题</span>');
		expect(topbarHtml).not.toContain("·");

		s.confirmReset = true;
		titledSession.title = "超长标题".repeat(20);
		const resetHtml = renderResetConfirmBar(s);
		expect(resetHtml).toContain("…");

		s.inspectData = {
			conversationId: "conv-titled",
			title: "修复会话列表只显示文件夹的问题",
			bridge: makeBridge({ cwd: "/home/antigravity/hjd-hitsz/pi_partner" }),
			cursor: { lastSyncedStepIndex: 12 },
			persistedMessageCount: 4,
			persistedPreview: [],
			pendingDeltaStats: {
				syncedSteps: 0,
				mappedToolCalls: 0,
				skippedEchoCalls: 0,
				externalNotes: 0,
				syncedArtifacts: 0,
			},
			pendingPreview: [],
		} satisfies InspectInfo;
		const memoryHtml = renderMemoryTab(s);
		expect(memoryHtml).toContain("对话标题");
		expect(memoryHtml).toContain("修复会话列表只显示文件夹的问题");
		expect(memoryHtml).not.toContain("·");
	});
});
