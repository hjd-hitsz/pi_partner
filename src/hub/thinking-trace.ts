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

export interface TraceEventResult {
	thinkingStarted?: boolean;
	thinkingDelta?: boolean;
	structuralChange?: boolean;
	activityTouched?: boolean;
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

function extractReasoningDetailsText(signature?: string): string {
	if (!signature || signature[0] !== "[") return "";
	try {
		const parsed = JSON.parse(signature) as unknown;
		if (!Array.isArray(parsed)) return "";
		const parts: string[] = [];
		for (const entry of parsed) {
			if (!entry || typeof entry !== "object") continue;
			const rec = entry as Record<string, unknown>;
			if (rec.type === "reasoning.text" && typeof rec.text === "string" && rec.text.trim()) {
				parts.push(rec.text);
			} else if (rec.type === "reasoning.summary" && typeof rec.summary === "string" && rec.summary.trim()) {
				parts.push(rec.summary);
			}
		}
		return parts.join("\n\n");
	} catch {
		return "";
	}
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

	private setPhase(phase: RunActivityPhase, detail?: string): boolean {
		const ts = this.now();
		const turn = this.turn;
		const prev = this.run.liveActivity;
		if (prev && prev.phase === phase && prev.detail === detail && prev.turn === turn) {
			prev.updatedAt = ts;
			return false;
		}
		this.run.liveActivity = {
			phase,
			...(detail ? { detail } : {}),
			startedAt: ts,
			updatedAt: ts,
			turn,
		};
		return true;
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
		readRedactedInitialText = true,
	): ThinkingTraceItem {
		const existing = this.openThinking.get(contentIndex);
		if (existing) return existing;

		const ts = this.now();
		if (this.turn === 0) this.turn = 1;
		const block = readThinkingContentBlock(partial, contentIndex);
		const isRedacted = Boolean(block?.redacted);
		// Per @earendil-works/pi-ai AssistantMessageEvent protocol, `partial` is a shared live
		// mutable response-so-far helper that may already include the first delta before `thinking_start`
		// is consumed; only redacted blocks are complete at start with no deltas.
		const initialText = readRedactedInitialText && isRedacted && typeof block?.thinking === "string" ? block.thinking : "";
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

	private appendThinkingDelta(
		contentIndex: number,
		delta: string,
		partial?: AssistantMessage,
	): { item: ThinkingTraceItem; becameTruncated: boolean } {
		const item = this.startThinkingBlock(contentIndex, partial, false);
		const wasTruncated = Boolean(item.truncated);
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
		return { item, becameTruncated: !wasTruncated && Boolean(item.truncated) };
	}

	private finalizeThinkingItem(
		contentIndex: number,
		item: ThinkingTraceItem,
		finalContent?: string,
		partial?: AssistantMessage,
	): void {
		const ts = this.now();
		const block = readThinkingContentBlock(partial, contentIndex);
		const resolvedFinal =
			typeof finalContent === "string" && finalContent.length > 0
				? finalContent
				: extractReasoningDetailsText(block?.thinkingSignature);
		if (
			resolvedFinal.length > 0 &&
			(item.totalChars === 0 || (!item.truncated && resolvedFinal.length > item.text.length))
		) {
			item.totalChars = resolvedFinal.length;
			item.text = resolvedFinal;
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

	private endThinkingBlock(contentIndex: number, finalContent?: string, partial?: AssistantMessage): boolean {
		const existing = this.openThinking.get(contentIndex);
		if (existing) {
			this.openThinking.delete(contentIndex);
			this.finalizeThinkingItem(contentIndex, existing, finalContent, partial);
			this.touchActivity();
			return true;
		}
		const previous = this.turnThinkingByIndex.get(contentIndex);
		if (previous && previous !== "dropped") {
			// Already finalized earlier when the assistant transitioned to toolcall/text in the same turn.
			this.touchActivity();
			return false;
		}
		const block = readThinkingContentBlock(partial, contentIndex);
		const resolvedFinal =
			typeof finalContent === "string" && finalContent.trim().length > 0
				? finalContent
				: extractReasoningDetailsText(block?.thinkingSignature);
		if (resolvedFinal.trim().length > 0) {
			const created = this.startThinkingBlock(contentIndex, partial, false);
			this.openThinking.delete(contentIndex);
			this.finalizeThinkingItem(contentIndex, created, resolvedFinal, partial);
			this.touchActivity();
			return true;
		}
		this.touchActivity();
		return false;
	}

	private closeAllOpenThinking(): boolean {
		if (this.openThinking.size === 0) return false;
		const entries = [...this.openThinking.entries()];
		this.openThinking.clear();
		for (const [contentIndex, item] of entries) {
			this.finalizeThinkingItem(contentIndex, item);
		}
		return true;
	}

	handleEvent(event: AgentSessionEvent): TraceEventResult {
		switch (event.type) {
			case "turn_start": {
				this.turn += 1;
				this.hadThinkingInAssistantMsg = false;
				this.turnThinkingByIndex.clear();
				this.streamingToolNames.clear();
				this.setPhase("waiting");
				return { structuralChange: true };
			}

			case "message_start": {
				if (event.message.role === "assistant") {
					if (this.turn === 0) this.turn = 1;
					this.hadThinkingInAssistantMsg = false;
					this.turnThinkingByIndex.clear();
					this.streamingToolNames.clear();
					const changed = this.setPhase("waiting");
					return { structuralChange: changed, activityTouched: !changed };
				}
				return {};
			}

			case "message_update": {
				const aev = event.assistantMessageEvent;
				switch (aev.type) {
					case "thinking_start": {
						const wasOpen = this.openThinking.has(aev.contentIndex);
						this.startThinkingBlock(aev.contentIndex, aev.partial);
						return { thinkingStarted: !wasOpen, structuralChange: !wasOpen };
					}
					case "thinking_delta": {
						const wasOpen = this.openThinking.has(aev.contentIndex);
						const { becameTruncated } = this.appendThinkingDelta(aev.contentIndex, aev.delta, aev.partial);
						return {
							thinkingStarted: !wasOpen,
							thinkingDelta: true,
							structuralChange: !wasOpen || becameTruncated,
						};
					}
					case "thinking_end": {
						const changed = this.endThinkingBlock(aev.contentIndex, aev.content, aev.partial);
						return { structuralChange: changed, activityTouched: !changed };
					}
					case "text_start": {
						const closed = this.closeAllOpenThinking();
						const phaseChanged = this.setPhase("responding");
						return { structuralChange: closed || phaseChanged, activityTouched: !(closed || phaseChanged) };
					}
					case "text_delta": {
						const closed = this.closeAllOpenThinking();
						const phaseChanged = this.setPhase("responding");
						return { structuralChange: closed || phaseChanged, activityTouched: !(closed || phaseChanged) };
					}
					case "text_end": {
						this.touchActivity();
						return { activityTouched: true };
					}
					case "toolcall_start":
					case "toolcall_delta": {
						const closed = this.closeAllOpenThinking();
						const tc = readToolCallBlock(aev.partial, aev.contentIndex);
						if (tc?.name) this.streamingToolNames.set(aev.contentIndex, tc.name);
						const toolName = this.streamingToolNames.get(aev.contentIndex);
						const phaseChanged = this.setPhase("calling_tool", toolName);
						return { structuralChange: closed || phaseChanged, activityTouched: !(closed || phaseChanged) };
					}
					case "toolcall_end": {
						this.streamingToolNames.delete(aev.contentIndex);
						const phaseChanged = this.setPhase("calling_tool", aev.toolCall.name);
						return { structuralChange: phaseChanged, activityTouched: !phaseChanged };
					}
					default:
						return {};
				}
			}

			case "tool_execution_start": {
				this.closeAllOpenThinking();
				this.activeTools.set(event.toolCallId, event.toolName);
				this.setPhase("running_tool", event.toolName);
				return { structuralChange: true };
			}

			case "tool_execution_update": {
				this.touchActivity();
				return { activityTouched: true };
			}

			case "tool_execution_end": {
				this.activeTools.delete(event.toolCallId);
				const remaining = [...this.activeTools.values()][0];
				if (remaining) {
					this.setPhase("running_tool", remaining);
				} else {
					this.setPhase("waiting");
				}
				return { structuralChange: true };
			}

			case "message_end": {
				if (event.message.role === "assistant") {
					this.closeAllOpenThinking();
					const msg = event.message as AssistantMessage;
					if (!this.hadThinkingInAssistantMsg && Array.isArray(msg.content)) {
						for (let i = 0; i < msg.content.length; i++) {
							const part = msg.content[i];
							if (part && part.type === "thinking") {
								const fallbackText = part.thinking.trim().length > 0 ? part.thinking : extractReasoningDetailsText(part.thinkingSignature);
								if (part.redacted || fallbackText.trim().length > 0) {
									const created = this.startThinkingBlock(i, msg, Boolean(part.redacted));
									this.openThinking.delete(i);
									this.finalizeThinkingItem(i, created, fallbackText, msg);
								}
							}
						}
					}
					return { structuralChange: true };
				}
				return {};
			}

			case "auto_retry_start": {
				this.closeAllOpenThinking();
				this.setPhase("retrying", `${event.attempt}/${event.maxAttempts}`);
				return { structuralChange: true };
			}

			case "auto_retry_end": {
				if (event.success) {
					this.setPhase("waiting");
					return { structuralChange: true };
				}
				return {};
			}

			case "compaction_start": {
				this.closeAllOpenThinking();
				this.setPhase("compacting");
				return { structuralChange: true };
			}

			case "compaction_end": {
				this.setPhase("waiting");
				return { structuralChange: true };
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
