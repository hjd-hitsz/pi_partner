import type { AssistantMessage, ThinkingContent, ToolCall } from "@earendil-works/pi-ai";
import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import type { RunActivityPhase, RunState, ThinkingTraceItem } from "../types.js";

export const MAX_LIVE_THINKING_CHARS = 16_000;
export const MAX_DONE_THINKING_CHARS = 8_000;
export const MAX_THINKING_BLOCKS = 60;

const DONE_HEAD_CHARS = 2_400;
const DONE_ELLIPSIS = "\n\n…\n\n";

export interface RunTraceTrackerOptions {
	now?: () => string;
	maxLiveChars?: number;
	maxDoneChars?: number;
	maxBlocks?: number;
}

function trimCompletedThinking(text: string, alreadyTailTruncated: boolean, maxDoneChars: number): { text: string; truncated: boolean } {
	if (text.length <= maxDoneChars) {
		return { text, truncated: alreadyTailTruncated };
	}
	if (alreadyTailTruncated) {
		return { text: text.slice(-maxDoneChars), truncated: true };
	}
	const headLen = Math.min(DONE_HEAD_CHARS, Math.floor(maxDoneChars * 0.3));
	const tailLen = Math.max(0, maxDoneChars - headLen - DONE_ELLIPSIS.length);
	if (tailLen <= 0) {
		return { text: text.slice(-maxDoneChars), truncated: true };
	}
	return {
		text: `${text.slice(0, headLen)}${DONE_ELLIPSIS}${text.slice(-tailLen)}`,
		truncated: true,
	};
}

function readThinkingContentBlock(partial: AssistantMessage | undefined, contentIndex: number): ThinkingContent | undefined {
	const block = partial?.content?.[contentIndex];
	if (block && block.type === "thinking") return block;
	return undefined;
}

function readToolCallBlock(partial: AssistantMessage | undefined, contentIndex: number): ToolCall | undefined {
	const block = partial?.content?.[contentIndex];
	if (block && block.type === "toolCall") return block;
	return undefined;
}

export class RunTraceTracker {
	private readonly now: () => string;
	private readonly maxLiveChars: number;
	private readonly maxDoneChars: number;
	private readonly maxBlocks: number;

	private seq = 0;
	private turn = 0;
	private thinkingCounter = 0;
	private hadThinkingInAssistantMsg = false;
	private openThinking = new Map<number, ThinkingTraceItem>();
	private turnThinkingByIndex = new Map<number, ThinkingTraceItem | "dropped">();
	private activeTools = new Map<string, string>();
	private streamingToolNames = new Map<number, string>();

	constructor(
		private readonly run: RunState,
		opts?: RunTraceTrackerOptions,
	) {
		this.now = opts?.now ?? (() => new Date().toISOString());
		this.maxLiveChars = opts?.maxLiveChars ?? MAX_LIVE_THINKING_CHARS;
		this.maxDoneChars = opts?.maxDoneChars ?? MAX_DONE_THINKING_CHARS;
		this.maxBlocks = opts?.maxBlocks ?? MAX_THINKING_BLOCKS;

		this.run.thinkingTrace ??= [];
		const ts = this.now();
		this.run.liveActivity = {
			phase: "starting",
			startedAt: ts,
			updatedAt: ts,
			turn: 0,
		};
	}

	nextSeq(): number {
		return ++this.seq;
	}

	currentTurn(): number {
		return Math.max(1, this.turn);
	}

	private setPhase(phase: RunActivityPhase, detail?: string): void {
		const ts = this.now();
		const turn = this.turn;
		const prev = this.run.liveActivity;
		if (prev && prev.phase === phase && prev.detail === detail && prev.turn === turn) {
			prev.updatedAt = ts;
			return;
		}
		this.run.liveActivity = {
			phase,
			...(detail ? { detail } : {}),
			startedAt: ts,
			updatedAt: ts,
			turn,
		};
	}

	private touchActivity(): void {
		if (this.run.liveActivity) {
			this.run.liveActivity.updatedAt = this.now();
		}
	}

	private enforceBlockLimit(): void {
		const list = this.run.thinkingTrace;
		if (!list || list.length <= this.maxBlocks) return;
		while (list.length > this.maxBlocks) {
			const idx = list.findIndex((item) => item.status === "done");
			if (idx === -1) break;
			list.splice(idx, 1);
		}
	}

	private startThinkingBlock(
		contentIndex: number,
		partial?: AssistantMessage,
		readInitialText = true,
	): ThinkingTraceItem {
		const existing = this.openThinking.get(contentIndex);
		if (existing) return existing;

		const ts = this.now();
		if (this.turn === 0) this.turn = 1;
		const block = readThinkingContentBlock(partial, contentIndex);
		const isRedacted = Boolean(block?.redacted);
		const initialText = readInitialText && typeof block?.thinking === "string" ? block.thinking : "";
		const trimmedInitial =
			initialText.length > this.maxLiveChars ? initialText.slice(-this.maxLiveChars) : initialText;

		const item: ThinkingTraceItem = {
			id: `think-${++this.thinkingCounter}`,
			seq: this.nextSeq(),
			turn: this.turn,
			text: trimmedInitial,
			totalChars: initialText.length,
			...(initialText.length > this.maxLiveChars ? { truncated: true } : {}),
			...(isRedacted ? { redacted: true } : {}),
			status: "streaming",
			startedAt: ts,
			updatedAt: ts,
		};

		this.run.thinkingTrace ??= [];
		this.run.thinkingTrace.push(item);
		this.enforceBlockLimit();
		this.openThinking.set(contentIndex, item);
		this.turnThinkingByIndex.set(contentIndex, item);
		this.hadThinkingInAssistantMsg = true;
		this.setPhase("thinking");
		return item;
	}

	private appendThinkingDelta(contentIndex: number, delta: string, partial?: AssistantMessage): void {
		const item = this.startThinkingBlock(contentIndex, partial, false);
		if (delta.length > 0) {
			item.totalChars += delta.length;
			const combined = item.text + delta;
			if (combined.length > this.maxLiveChars) {
				item.text = combined.slice(-this.maxLiveChars);
				item.truncated = true;
			} else {
				item.text = combined;
			}
		}
		item.updatedAt = this.now();
		this.setPhase("thinking");
	}

	private finalizeThinkingItem(contentIndex: number, item: ThinkingTraceItem, finalContent?: string): void {
		const ts = this.now();
		if (typeof finalContent === "string" && finalContent.length > 0 && item.totalChars === 0) {
			item.totalChars = finalContent.length;
			item.text = finalContent;
		}
		if (!item.redacted && item.text.trim().length === 0) {
			const list = this.run.thinkingTrace;
			if (list) {
				const idx = list.indexOf(item);
				if (idx !== -1) list.splice(idx, 1);
			}
			this.turnThinkingByIndex.set(contentIndex, "dropped");
			return;
		}
		const trimmed = trimCompletedThinking(item.text, Boolean(item.truncated), this.maxDoneChars);
		item.text = trimmed.text;
		if (trimmed.truncated) item.truncated = true;
		item.status = "done";
		item.endedAt = ts;
		item.updatedAt = ts;
		this.turnThinkingByIndex.set(contentIndex, item);
	}

	private endThinkingBlock(contentIndex: number, finalContent?: string, partial?: AssistantMessage): void {
		const existing = this.openThinking.get(contentIndex);
		if (existing) {
			this.openThinking.delete(contentIndex);
			this.finalizeThinkingItem(contentIndex, existing, finalContent);
		} else {
			const previous = this.turnThinkingByIndex.get(contentIndex);
			if (previous && previous !== "dropped") {
				// Already finalized earlier when the assistant transitioned to toolcall/text in the same turn.
				this.touchActivity();
				return;
			}
			if (typeof finalContent === "string" && finalContent.trim().length > 0) {
				const created = this.startThinkingBlock(contentIndex, partial, false);
				this.openThinking.delete(contentIndex);
				this.finalizeThinkingItem(contentIndex, created, finalContent);
			}
		}
		this.touchActivity();
	}

	private closeAllOpenThinking(): void {
		if (this.openThinking.size === 0) return;
		const entries = [...this.openThinking.entries()];
		this.openThinking.clear();
		for (const [contentIndex, item] of entries) {
			this.finalizeThinkingItem(contentIndex, item);
		}
	}

	handleEvent(event: AgentSessionEvent): { thinkingStarted?: boolean; thinkingDelta?: boolean } {
		switch (event.type) {
			case "turn_start": {
				this.turn += 1;
				this.hadThinkingInAssistantMsg = false;
				this.turnThinkingByIndex.clear();
				this.streamingToolNames.clear();
				this.setPhase("waiting");
				return {};
			}

			case "message_start": {
				if (event.message.role === "assistant") {
					if (this.turn === 0) this.turn = 1;
					this.hadThinkingInAssistantMsg = false;
					this.turnThinkingByIndex.clear();
					this.streamingToolNames.clear();
					this.setPhase("waiting");
				}
				return {};
			}

			case "message_update": {
				const aev = event.assistantMessageEvent;
				switch (aev.type) {
					case "thinking_start": {
						this.startThinkingBlock(aev.contentIndex, aev.partial);
						return { thinkingStarted: true };
					}
					case "thinking_delta": {
						const wasOpen = this.openThinking.has(aev.contentIndex);
						this.appendThinkingDelta(aev.contentIndex, aev.delta, aev.partial);
						return { thinkingStarted: !wasOpen, thinkingDelta: true };
					}
					case "thinking_end": {
						this.endThinkingBlock(aev.contentIndex, aev.content, aev.partial);
						return {};
					}
					case "text_start": {
						this.closeAllOpenThinking();
						this.setPhase("responding");
						return {};
					}
					case "text_delta": {
						this.closeAllOpenThinking();
						this.setPhase("responding");
						return {};
					}
					case "text_end": {
						this.touchActivity();
						return {};
					}
					case "toolcall_start":
					case "toolcall_delta": {
						this.closeAllOpenThinking();
						const tc = readToolCallBlock(aev.partial, aev.contentIndex);
						if (tc?.name) this.streamingToolNames.set(aev.contentIndex, tc.name);
						const toolName = this.streamingToolNames.get(aev.contentIndex);
						this.setPhase("calling_tool", toolName);
						return {};
					}
					case "toolcall_end": {
						this.streamingToolNames.delete(aev.contentIndex);
						this.setPhase("calling_tool", aev.toolCall.name);
						return {};
					}
					default:
						return {};
				}
			}

			case "tool_execution_start": {
				this.closeAllOpenThinking();
				this.activeTools.set(event.toolCallId, event.toolName);
				this.setPhase("running_tool", event.toolName);
				return {};
			}

			case "tool_execution_update": {
				this.touchActivity();
				return {};
			}

			case "tool_execution_end": {
				this.activeTools.delete(event.toolCallId);
				const remaining = [...this.activeTools.values()][0];
				if (remaining) {
					this.setPhase("running_tool", remaining);
				} else {
					this.setPhase("waiting");
				}
				return {};
			}

			case "message_end": {
				if (event.message.role === "assistant") {
					this.closeAllOpenThinking();
					const msg = event.message as AssistantMessage;
					if (!this.hadThinkingInAssistantMsg && Array.isArray(msg.content)) {
						for (let i = 0; i < msg.content.length; i++) {
							const part = msg.content[i];
							if (part && part.type === "thinking" && (part.redacted || part.thinking.trim().length > 0)) {
								const created = this.startThinkingBlock(i, msg, false);
								this.openThinking.delete(i);
								this.finalizeThinkingItem(i, created, part.thinking);
							}
						}
					}
				}
				return {};
			}

			case "auto_retry_start": {
				this.closeAllOpenThinking();
				this.setPhase("retrying", `${event.attempt}/${event.maxAttempts}`);
				return {};
			}

			case "auto_retry_end": {
				if (event.success) this.setPhase("waiting");
				return {};
			}

			case "compaction_start": {
				this.closeAllOpenThinking();
				this.setPhase("compacting");
				return {};
			}

			case "compaction_end": {
				this.setPhase("waiting");
				return {};
			}

			default:
				return {};
		}
	}

	finish(): void {
		this.closeAllOpenThinking();
		this.turnThinkingByIndex.clear();
		this.activeTools.clear();
		this.streamingToolNames.clear();
		this.run.liveActivity = undefined;
	}
}
