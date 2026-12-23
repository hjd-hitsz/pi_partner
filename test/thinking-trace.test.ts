import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import { RunTraceTracker } from "../src/hub/thinking-trace.js";
import type { RunState } from "../src/types.js";
import { formatHeartbeatAge } from "../ui/i18n.js";
import {
	buildExecutionTimeline,
	extractThinkingPreview,
	renderExecutionTimelineNodes,
	renderLiveActivityNode,
	renderLivePhaseChip,
	renderThinkingCard,
	renderTimelineBadges,
	shouldShowLiveActivityTail,
} from "../ui/shared/components.js";
import {
	applyRunStreamDeltaToRun,
	computeSmoothDrainChars,
	isRunStreamDelta,
	shouldAcceptIncomingRunSnapshot,
	takeSurrogateSafeSlice,
} from "../ui/shared/live-stream.js";

function makeRun(overrides?: Partial<RunState>): RunState {
	return {
		runId: "run-test",
		conversationId: "conv-test",
		status: "running",
		task: "Inspect and fix the bug",
		startedAt: "2026-12-20T00:00:00.000Z",
		syncedSteps: 0,
		translatedMessages: 0,
		toolTrace: [],
		thinkingTrace: [],
		outputText: "",
		modifiedFiles: [],
		logPath: "/tmp/run-test.log",
		...overrides,
	};
}

function makePartialAssistant(content: AssistantMessage["content"]): AssistantMessage {
	return {
		role: "assistant",
		content,
		api: "openai-completions",
		provider: "mock-local",
		model: "mock-coder-pro",
		usage: {
			input: 10,
			output: 5,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 15,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "pending",
		timestamp: Date.now(),
	};
}

describe("RunTraceTracker", () => {
	it("tracks multi-turn thinking deltas, tool calls, and live activity phases in exact chronological order", () => {
		let tick = 0;
		const now = () => new Date(Date.parse("2026-12-20T00:00:00.000Z") + tick++ * 1000).toISOString();
		const run = makeRun();
		const tracker = new RunTraceTracker(run, { now });

		expect(run.liveActivity?.phase).toBe("starting");

		// Turn 1 starts -> waiting for TTFT
		tracker.handleEvent({ type: "turn_start" });
		expect(run.liveActivity?.phase).toBe("waiting");
		expect(run.liveActivity?.turn).toBe(1);

		// Thinking starts and streams deltas
		const p1Start = makePartialAssistant([{ type: "thinking", thinking: "" }]);
		const rStart = tracker.handleEvent({
			type: "message_update",
			message: p1Start,
			assistantMessageEvent: { type: "thinking_start", contentIndex: 0, partial: p1Start },
		});
		expect(rStart.thinkingStarted).toBe(true);
		expect(run.liveActivity?.phase).toBe("thinking");
		expect(run.thinkingTrace).toHaveLength(1);
		expect(run.thinkingTrace![0].status).toBe("streaming");

		const p1Delta1 = makePartialAssistant([{ type: "thinking", thinking: "Step 1: inspect " }]);
		tracker.handleEvent({
			type: "message_update",
			message: p1Delta1,
			assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "Step 1: inspect ", partial: p1Delta1 },
		});
		const p1Delta2 = makePartialAssistant([{ type: "thinking", thinking: "Step 1: inspect src/app.ts" }]);
		tracker.handleEvent({
			type: "message_update",
			message: p1Delta2,
			assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "src/app.ts", partial: p1Delta2 },
		});
		expect(run.thinkingTrace![0].text).toBe("Step 1: inspect src/app.ts");
		expect(run.thinkingTrace![0].totalChars).toBe("Step 1: inspect src/app.ts".length);

		tracker.handleEvent({
			type: "message_update",
			message: p1Delta2,
			assistantMessageEvent: {
				type: "thinking_end",
				contentIndex: 0,
				content: "Step 1: inspect src/app.ts",
				partial: p1Delta2,
			},
		});
		expect(run.thinkingTrace![0].status).toBe("done");
		expect(run.thinkingTrace![0].endedAt).toBeDefined();

		// Tool call streaming -> calling_tool phase with tool name
		const pToolCall = makePartialAssistant([
			{ type: "thinking", thinking: "Step 1: inspect src/app.ts" },
			{ type: "toolCall", id: "tc-1", name: "read", arguments: {} },
		]);
		tracker.handleEvent({
			type: "message_update",
			message: pToolCall,
			assistantMessageEvent: { type: "toolcall_start", contentIndex: 1, partial: pToolCall },
		});
		expect(run.liveActivity?.phase).toBe("calling_tool");
		expect(run.liveActivity?.detail).toBe("read");

		// Tool execution starts -> running_tool
		tracker.handleEvent({ type: "tool_execution_start", toolCallId: "tc-1", toolName: "read", args: { path: "src/app.ts" } });
		run.toolTrace.push({
			id: "tc-1",
			seq: tracker.nextSeq(),
			turn: tracker.currentTurn(),
			name: "read",
			argsPreview: '{"path":"src/app.ts"}',
			status: "running",
			startedAt: now(),
		});
		expect(run.liveActivity?.phase).toBe("running_tool");
		expect(run.liveActivity?.detail).toBe("read");

		// Tool execution ends -> waiting for next LLM turn
		tracker.handleEvent({
			type: "tool_execution_end",
			toolCallId: "tc-1",
			toolName: "read",
			result: "ok",
			isError: false,
		});
		expect(run.liveActivity?.phase).toBe("waiting");

		// Turn 2 thinking -> text output
		tracker.handleEvent({ type: "turn_start" });
		const p2 = makePartialAssistant([{ type: "thinking", thinking: "Now summarize the findings." }]);
		tracker.handleEvent({
			type: "message_update",
			message: p2,
			assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "Now summarize the findings.", partial: p2 },
		});
		// Defensive open from thinking_delta must NOT double-read partial.content[0].thinking!
		expect(run.thinkingTrace).toHaveLength(2);
		expect(run.thinkingTrace![1].text).toBe("Now summarize the findings.");
		expect(run.thinkingTrace![1].seq).toBeGreaterThan(run.toolTrace[0].seq!);

		// Transition straight to text_delta closes open thinking automatically
		const p2Text = makePartialAssistant([
			{ type: "thinking", thinking: "Now summarize the findings." },
			{ type: "text", text: "Done." },
		]);
		tracker.handleEvent({
			type: "message_update",
			message: p2Text,
			assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: "Done.", partial: p2Text },
		});
		expect(run.thinkingTrace![1].status).toBe("done");
		expect(run.liveActivity?.phase).toBe("responding");

		// Finish clears liveActivity cleanly
		tracker.finish();
		expect(run.liveActivity).toBeUndefined();
		expect(run.thinkingTrace![0].seq).toBeLessThan(run.toolTrace[0].seq!);
		expect(run.toolTrace[0].seq!).toBeLessThan(run.thinkingTrace![1].seq);
	});

	it("drops empty phantom thinking blocks, preserves redacted thinking, and handles retry/compaction phases", () => {
		const run = makeRun();
		const tracker = new RunTraceTracker(run);

		// Phantom empty thinking block (e.g. reasoning_opaque with no text)
		const pEmpty = makePartialAssistant([{ type: "thinking", thinking: "" }]);
		tracker.handleEvent({
			type: "message_update",
			message: pEmpty,
			assistantMessageEvent: { type: "thinking_start", contentIndex: 0, partial: pEmpty },
		});
		expect(run.thinkingTrace).toHaveLength(1);
		tracker.handleEvent({
			type: "message_update",
			message: pEmpty,
			assistantMessageEvent: { type: "thinking_end", contentIndex: 0, content: "   \n ", partial: pEmpty },
		});
		expect(run.thinkingTrace).toHaveLength(0);

		// Redacted thinking (Anthropic style: complete at thinking_start, no deltas)
		const pRedacted = makePartialAssistant([
			{ type: "thinking", thinking: "[Reasoning redacted]", redacted: true },
		]);
		tracker.handleEvent({
			type: "message_update",
			message: pRedacted,
			assistantMessageEvent: { type: "thinking_start", contentIndex: 0, partial: pRedacted },
		});
		tracker.handleEvent({
			type: "message_update",
			message: pRedacted,
			assistantMessageEvent: { type: "thinking_end", contentIndex: 0, content: "[Reasoning redacted]", partial: pRedacted },
		});
		expect(run.thinkingTrace).toHaveLength(1);
		expect(run.thinkingTrace![0].redacted).toBe(true);
		expect(run.thinkingTrace![0].status).toBe("done");

		// Retry & compaction phases
		tracker.handleEvent({
			type: "auto_retry_start",
			attempt: 2,
			maxAttempts: 3,
			delayMs: 1000,
			errorMessage: "429",
		});
		expect(run.liveActivity?.phase).toBe("retrying");
		expect(run.liveActivity?.detail).toBe("2/3");

		tracker.handleEvent({ type: "compaction_start", reason: "threshold" });
		expect(run.liveActivity?.phase).toBe("compacting");

		tracker.handleEvent({
			type: "compaction_end",
			reason: "threshold",
			result: undefined,
			aborted: false,
			willRetry: false,
		});
		expect(run.liveActivity?.phase).toBe("waiting");

		// Non-streaming message_end backfill when no thinking events were emitted for a turn
		tracker.handleEvent({ type: "turn_start" });
		const finalMsg = makePartialAssistant([
			{ type: "thinking", thinking: "Backfilled thought from non-streaming response" },
		]);
		tracker.handleEvent({ type: "message_end", message: finalMsg } as AgentSessionEvent);
		expect(run.thinkingTrace).toHaveLength(2);
		expect(run.thinkingTrace![1].text).toBe("Backfilled thought from non-streaming response");
		expect(run.thinkingTrace![1].status).toBe("done");
	});

	it("bounds live streaming text to rolling tail, trims completed text, and caps block count", () => {
		const run = makeRun();
		const tracker = new RunTraceTracker(run, { maxLiveChars: 40, maxDoneChars: 30, maxBlocks: 2 });

		const p = makePartialAssistant([{ type: "thinking", thinking: "" }]);
		tracker.handleEvent({
			type: "message_update",
			message: p,
			assistantMessageEvent: { type: "thinking_start", contentIndex: 0, partial: p },
		});
		tracker.handleEvent({
			type: "message_update",
			message: p,
			assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "A".repeat(30), partial: p },
		});
		tracker.handleEvent({
			type: "message_update",
			message: p,
			assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "B".repeat(25), partial: p },
		});
		expect(run.thinkingTrace![0].totalChars).toBe(55);
		expect(run.thinkingTrace![0].truncated).toBe(true);
		expect(run.thinkingTrace![0].text).toHaveLength(40);
		expect(run.thinkingTrace![0].text.endsWith("B".repeat(25))).toBe(true);

		tracker.handleEvent({
			type: "message_update",
			message: p,
			assistantMessageEvent: { type: "thinking_end", contentIndex: 0, content: "A".repeat(30) + "B".repeat(25), partial: p },
		});
		expect(run.thinkingTrace![0].text).toHaveLength(30);

		// Add two more completed blocks -> oldest evicted by maxBlocks=2
		for (const label of ["second-thought", "third-thought"]) {
			tracker.handleEvent({ type: "turn_start" });
			const pm = makePartialAssistant([{ type: "thinking", thinking: label }]);
			tracker.handleEvent({
				type: "message_update",
				message: pm,
				assistantMessageEvent: { type: "thinking_end", contentIndex: 0, content: label, partial: pm },
			});
		}
		expect(run.thinkingTrace).toHaveLength(2);
		expect(run.thinkingTrace!.map((x) => x.text)).toEqual(["second-thought", "third-thought"]);
	});

	it("closes dangling streaming thinking blocks on abort/finish", () => {
		const run = makeRun();
		const tracker = new RunTraceTracker(run);
		const p = makePartialAssistant([{ type: "thinking", thinking: "" }]);
		tracker.handleEvent({
			type: "message_update",
			message: p,
			assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "Halfway through...", partial: p },
		});
		expect(run.thinkingTrace![0].status).toBe("streaming");

		tracker.finish();
		expect(run.thinkingTrace![0].status).toBe("done");
		expect(run.thinkingTrace![0].endedAt).toBeDefined();
		expect(run.liveActivity).toBeUndefined();
	});

	it("does not duplicate thinking blocks when thinking_end arrives after toolcall_start or text_start", () => {
		const run = makeRun();
		const tracker = new RunTraceTracker(run);
		const p = makePartialAssistant([{ type: "thinking", thinking: "Inspect first" }]);
		tracker.handleEvent({ type: "turn_start" });
		tracker.handleEvent({
			type: "message_update",
			message: p,
			assistantMessageEvent: { type: "thinking_start", contentIndex: 0, partial: makePartialAssistant([{ type: "thinking", thinking: "" }]) },
		});
		tracker.handleEvent({
			type: "message_update",
			message: p,
			assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "Inspect first", partial: p },
		});
		const pWithTool = makePartialAssistant([
			{ type: "thinking", thinking: "Inspect first" },
			{ type: "toolCall", id: "tc-1", name: "read", arguments: {} },
		]);
		tracker.handleEvent({
			type: "message_update",
			message: pWithTool,
			assistantMessageEvent: { type: "toolcall_start", contentIndex: 1, partial: pWithTool },
		});
		// openai-completions emits thinking_end at stream end after toolcall_start already closed openThinking
		tracker.handleEvent({
			type: "message_update",
			message: pWithTool,
			assistantMessageEvent: { type: "thinking_end", contentIndex: 0, content: "Inspect first", partial: pWithTool },
		});
		expect(run.thinkingTrace).toHaveLength(1);
		expect(run.thinkingTrace![0].text).toBe("Inspect first");
		expect(run.thinkingTrace![0].status).toBe("done");
	});
});

describe("Thinking timeline and live activity UI rendering", () => {
	it("interleaves thinking and tool cards by seq, auto-expands streaming thoughts, and renders localized copy", () => {
		const run = makeRun({
			thinkingTrace: [
				{
					id: "think-1",
					seq: 1,
					turn: 1,
					text: "First check the config file.\nThen inspect tests.",
					totalChars: 47,
					status: "done",
					startedAt: "2026-12-20T00:00:01.000Z",
					endedAt: "2026-12-20T00:00:03.500Z",
					updatedAt: "2026-12-20T00:00:03.500Z",
				},
				{
					id: "think-2",
					seq: 3,
					turn: 2,
					text: "Found the root cause.\nChecking edge case in parser...",
					totalChars: 53,
					status: "streaming",
					startedAt: "2026-12-20T00:00:05.000Z",
					updatedAt: new Date().toISOString(),
				},
			],
			toolTrace: [
				{
					id: "tool-1",
					seq: 2,
					turn: 1,
					name: "read",
					argsPreview: '{"path":"config.ts"}',
					status: "done",
					startedAt: "2026-12-20T00:00:04.000Z",
					endedAt: "2026-12-20T00:00:04.010Z",
				},
			],
			liveActivity: {
				phase: "thinking",
				startedAt: "2026-12-20T00:00:05.000Z",
				updatedAt: new Date().toISOString(),
				turn: 2,
			},
		});

		const ordered = buildExecutionTimeline(run);
		expect(ordered.map((x) => `${x.kind}:${x.item.id}`)).toEqual(["thinking:think-1", "tool:tool-1", "thinking:think-2"]);

		// Because think-2 is actively streaming, no duplicate live tail node is added
		expect(shouldShowLiveActivityTail(run)).toBe(false);

		const zhTimeline = renderExecutionTimelineNodes({
			run,
			openToolIds: new Set(),
			openThinkingIds: new Set(),
			closedThinkingIds: new Set(),
			copiedKey: null,
			lang: "zh",
		});
		expect(zhTimeline.hasContent).toBe(true);
		expect(zhTimeline.thinkingCount).toBe(2);
		expect(zhTimeline.toolCount).toBe(1);
		expect(zhTimeline.html).toContain("已思考");
		expect(zhTimeline.html).toContain("正在思考");
		expect(zhTimeline.html).toContain('data-thinking-id="think-2" data-thinking-status="streaming" open');
		expect(zhTimeline.html).not.toContain('data-thinking-id="think-1" data-thinking-status="done" open');
		expect(zhTimeline.html).toContain("thinking-cursor");
		expect(zhTimeline.html).toContain("最近更新");

		// Respect explicit user collapse on streaming thinking card and explicit expand on done card
		const customCardClosed = renderThinkingCard({
			item: run.thinkingTrace![1],
			openThinkingIds: new Set(),
			closedThinkingIds: new Set(["think-2"]),
			copied: true,
			lang: "en",
		});
		expect(customCardClosed).not.toContain('data-thinking-status="streaming" open');
		expect(customCardClosed).toContain("<span>Copied</span>");

		const customCardOpened = renderThinkingCard({
			item: run.thinkingTrace![0],
			openThinkingIds: new Set(["think-1"]),
			closedThinkingIds: new Set(),
			copied: false,
			lang: "en",
		});
		expect(customCardOpened).toContain('data-thinking-status="done" open');
		expect(extractThinkingPreview(run.thinkingTrace![0].text, false)).toBe("First check the config file.");
		expect(extractThinkingPreview(run.thinkingTrace![1].text, true)).toBe("Checking edge case in parser...");

		const badgesZh = renderTimelineBadges(2, 1, "zh");
		expect(badgesZh).toContain("2 思考");
		expect(badgesZh).toContain("1 工具");

		const chipZh = renderLivePhaseChip(run.liveActivity, "running", "zh");
		expect(chipZh).toContain("正在思考");
		expect(renderLivePhaseChip(run.liveActivity, "completed", "zh")).toBe("");
	});

	it("renders live activity tail node when waiting after completed tools or preparing tool calls", () => {
		const waitingRun = makeRun({
			toolTrace: [
				{
					id: "tool-1",
					seq: 1,
					name: "bash",
					argsPreview: '{"command":"ls"}',
					status: "done",
					startedAt: "2026-12-20T00:00:01.000Z",
					endedAt: "2026-12-20T00:00:01.020Z",
				},
			],
			liveActivity: {
				phase: "waiting",
				startedAt: new Date().toISOString(),
				updatedAt: new Date().toISOString(),
				turn: 2,
			},
		});

		expect(shouldShowLiveActivityTail(waitingRun)).toBe(true);
		const zhRes = renderExecutionTimelineNodes({
			run: waitingRun,
			openToolIds: new Set(),
			openThinkingIds: new Set(),
			closedThinkingIds: new Set(),
			copiedKey: null,
			lang: "zh",
		});
		expect(zhRes.html).toContain("step-node-live");
		expect(zhRes.html).toContain("正在等待模型响应");

		const callingNodeEn = renderLiveActivityNode(
			{
				phase: "calling_tool",
				detail: "edit",
				startedAt: new Date().toISOString(),
				updatedAt: new Date().toISOString(),
				turn: 2,
			},
			"en",
		);
		expect(callingNodeEn).toContain("Preparing edit");

		expect(formatHeartbeatAge(new Date().toISOString(), "zh")).toBe("刚刚");
		expect(formatHeartbeatAge(new Date(Date.now() - 12_000).toISOString(), "en")).toBe("12s ago");
	});

	it("avoids duplicating first thinking delta when partial is already mutated before thinking_start is consumed", () => {
		const run = makeRun();
		const tracker = new RunTraceTracker(run);

		// Simulate @earendil-works/pi-ai openai-completions/google-generative-ai where partial.content[0].thinking
		// is mutated synchronously with the first delta before the async consumer reads thinking_start.
		const sharedPartial = makePartialAssistant([{ type: "thinking", thinking: "First chunk. " }]);
		const startRes = tracker.handleEvent({
			type: "message_update",
			message: sharedPartial,
			assistantMessageEvent: { type: "thinking_start", contentIndex: 0, partial: sharedPartial },
		});
		expect(startRes.thinkingStarted).toBe(true);
		expect(startRes.structuralChange).toBe(true);
		expect(run.thinkingTrace![0].text).toBe("");
		expect(run.thinkingTrace![0].totalChars).toBe(0);

		const delta1Res = tracker.handleEvent({
			type: "message_update",
			message: sharedPartial,
			assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "First chunk. ", partial: sharedPartial },
		});
		expect(delta1Res.thinkingDelta).toBe(true);
		expect(delta1Res.structuralChange).toBe(false);

		const delta2Res = tracker.handleEvent({
			type: "message_update",
			message: sharedPartial,
			assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "Second chunk.", partial: sharedPartial },
		});
		expect(delta2Res.thinkingDelta).toBe(true);
		expect(delta2Res.structuralChange).toBe(false);

		expect(run.thinkingTrace![0].text).toBe("First chunk. Second chunk.");
		expect(run.thinkingTrace![0].totalChars).toBe("First chunk. Second chunk.".length);
	});

	it("extracts fallback thinking text from OpenRouter reasoning_details signature when thinking text is empty", () => {
		const run = makeRun();
		const tracker = new RunTraceTracker(run);
		const sig = JSON.stringify([
			{ type: "reasoning.summary", summary: "Plan the edit." },
			{ type: "reasoning.text", text: "Check edge cases." },
		]);
		const pEnd = makePartialAssistant([{ type: "thinking", thinking: "", thinkingSignature: sig }]);
		tracker.handleEvent({
			type: "message_update",
			message: pEnd,
			assistantMessageEvent: { type: "thinking_start", contentIndex: 0, partial: pEnd },
		});
		tracker.handleEvent({
			type: "message_update",
			message: pEnd,
			assistantMessageEvent: { type: "thinking_end", contentIndex: 0, content: "", partial: pEnd },
		});
		expect(run.thinkingTrace).toHaveLength(1);
		expect(run.thinkingTrace![0].text).toBe("Plan the edit.\n\nCheck edge cases.");
		expect(run.thinkingTrace![0].status).toBe("done");
	});

	it("renders surgical streaming DOM hooks on empty and populated thinking cards", () => {
		const emptyStreaming = renderThinkingCard({
			item: {
				id: "think-empty",
				seq: 1,
				turn: 1,
				text: "",
				totalChars: 0,
				status: "streaming",
				startedAt: "2026-12-20T00:00:00.000Z",
				updatedAt: "2026-12-20T00:00:00.000Z",
			},
			openThinkingIds: new Set(),
			closedThinkingIds: new Set(),
			copied: false,
			lang: "zh",
		});
		expect(emptyStreaming).toContain('<span class="thinking-text"></span>');
		expect(emptyStreaming).toContain('<span class="thinking-placeholder">正在组织思路...</span>');
		expect(emptyStreaming).toContain('<span class="thinking-cursor"');
		expect(emptyStreaming).toContain('data-copy-thinking-id="think-empty" hidden>');
	});
});

describe("Live stream delta helpers", () => {
	it("applies incremental thinking and output deltas, bounds rolling tail, and rejects stale snapshots", () => {
		const run = makeRun({
			streamRev: 3,
			structureRev: 2,
			thinkingTrace: [
				{
					id: "think-1",
					seq: 1,
					turn: 1,
					text: "Hello ",
					totalChars: 6,
					status: "streaming",
					startedAt: "2026-12-20T00:00:00.000Z",
					updatedAt: "2026-12-20T00:00:01.000Z",
				},
			],
			liveActivity: {
				phase: "thinking",
				startedAt: "2026-12-20T00:00:00.000Z",
				updatedAt: "2026-12-20T00:00:01.000Z",
				turn: 1,
			},
		});

		const delta = {
			delta: true as const,
			runId: "run-test",
			conversationId: "conv-test",
			status: "running" as const,
			streamRev: 4,
			structureRev: 2,
			thinkingDelta: {
				id: "think-1",
				append: "world!",
				totalChars: 12,
				updatedAt: "2026-12-20T00:00:02.000Z",
			},
			outputDelta: {
				append: "Out1",
				totalChars: 4,
			},
		};
		expect(isRunStreamDelta(delta)).toBe(true);
		const applied = applyRunStreamDeltaToRun(run, delta, 10);
		expect(applied).not.toBeNull();
		expect(run.streamRev).toBe(4);
		expect(run.thinkingTrace![0].text).toBe("llo world!");
		expect(run.thinkingTrace![0].totalChars).toBe(12);
		expect(run.outputText).toBe("Out1");

		// Stale running snapshot with older streamRev must be rejected; terminal snapshot must be accepted
		expect(shouldAcceptIncomingRunSnapshot(run, makeRun({ streamRev: 3, status: "running" }))).toBe(false);
		expect(shouldAcceptIncomingRunSnapshot(run, makeRun({ streamRev: 4, status: "running" }))).toBe(true);
		expect(shouldAcceptIncomingRunSnapshot(run, makeRun({ streamRev: 2, status: "completed" }))).toBe(true);

		// Surrogate-safe slicing never splits an emoji pair
		const emojiText = "A🚀B";
		const s1 = takeSurrogateSafeSlice(emojiText, 2);
		expect(s1.chunk).toBe("A🚀");
		expect(s1.rest).toBe("B");
		expect(computeSmoothDrainChars(3)).toBe(3);
		expect(computeSmoothDrainChars(50)).toBe(10);
	});
});
