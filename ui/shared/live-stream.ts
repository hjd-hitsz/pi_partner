import type { App } from "@modelcontextprotocol/ext-apps";
import type { RunState, RunStreamDelta } from "../../src/types.js";
import { formatCompactNumber, formatHeartbeatAge, t, type Lang } from "../i18n.js";
import { extractThinkingPreview } from "./components.js";
import { attrEsc, isNearBottom } from "./dom.js";

export const DEFAULT_LIVE_THINKING_MAX_CHARS = 16_000;
export const LIVE_STREAM_WAIT_MS = 1200;
const STREAM_ERROR_BACKOFF_MS = 500;
const PENDING_RUN_RETRY_MS = 180;

export function isRunStreamDelta(value: unknown): value is RunStreamDelta {
	return (
		typeof value === "object" &&
		value !== null &&
		(value as Record<string, unknown>).delta === true &&
		typeof (value as Record<string, unknown>).runId === "string"
	);
}

export function shouldAcceptIncomingRunSnapshot(
	current: RunState | undefined,
	incoming: RunState,
): boolean {
	if (!current || current.runId !== incoming.runId) return true;
	if (incoming.status !== "running") return true;
	if (current.status !== "running") return true;
	const curRev = current.streamRev ?? 0;
	const nextRev = incoming.streamRev ?? 0;
	return nextRev >= curRev;
}

export interface AppliedRunDelta {
	thinking?: {
		id: string;
		append: string;
		totalChars: number;
		truncated: boolean;
		updatedAt: string;
		fullText: string;
	};
	output?: {
		append: string;
		totalChars: number;
	};
}

export function applyRunStreamDeltaToRun(
	run: RunState,
	delta: RunStreamDelta,
	maxLiveChars = DEFAULT_LIVE_THINKING_MAX_CHARS,
): AppliedRunDelta | null {
	if (run.runId !== delta.runId) return null;
	if ((run.streamRev ?? 0) > delta.streamRev) return null;

	run.streamRev = delta.streamRev;
	run.structureRev = delta.structureRev;
	if (delta.liveActivityUpdatedAt && run.liveActivity) {
		run.liveActivity.updatedAt = delta.liveActivityUpdatedAt;
	}

	const applied: AppliedRunDelta = {};
	if (delta.thinkingDelta) {
		const td = delta.thinkingDelta;
		const item = run.thinkingTrace?.find((entry) => entry.id === td.id);
		if (!item) return null;
		if (td.append.length > 0) {
			const combined = item.text + td.append;
			item.text = combined.length > maxLiveChars ? combined.slice(-maxLiveChars) : combined;
		}
		item.totalChars = td.totalChars;
		if (td.truncated) item.truncated = true;
		item.updatedAt = td.updatedAt;
		if (run.liveActivity && run.liveActivity.phase === "thinking") {
			run.liveActivity.updatedAt = td.updatedAt;
		}
		applied.thinking = {
			id: td.id,
			append: td.append,
			totalChars: td.totalChars,
			truncated: Boolean(item.truncated),
			updatedAt: td.updatedAt,
			fullText: item.text,
		};
	}

	if (delta.outputDelta) {
		const od = delta.outputDelta;
		if (od.append.length > 0) {
			run.outputText += od.append;
		}
		applied.output = {
			append: od.append,
			totalChars: od.totalChars,
		};
	}

	return applied;
}

export function takeSurrogateSafeSlice(queue: string, targetChars: number): { chunk: string; rest: string } {
	if (queue.length <= targetChars) {
		return { chunk: queue, rest: "" };
	}
	let cut = Math.max(1, targetChars);
	const lastCode = queue.charCodeAt(cut - 1);
	if (lastCode >= 0xd800 && lastCode <= 0xdbff && cut < queue.length) {
		cut += 1;
	}
	return { chunk: queue.slice(0, cut), rest: queue.slice(cut) };
}

export function computeSmoothDrainChars(queueLength: number): number {
	if (queueLength <= 4) return queueLength;
	return Math.max(2, Math.ceil(queueLength / 5));
}

interface ThinkingStreamQueueEntry {
	id: string;
	queue: string;
	totalChars: number;
	truncated: boolean;
	updatedAt: string;
}

interface OutputStreamQueueEntry {
	queue: string;
}

export interface SmoothTextStreamer {
	enqueueThinking: (params: {
		id: string;
		append: string;
		totalChars: number;
		truncated: boolean;
		updatedAt: string;
	}) => void;
	enqueueOutput: (append: string) => void;
	clear: () => void;
}

function getOrCreateTextNode(container: HTMLElement): Text {
	const first = container.firstChild;
	if (first && first.nodeType === Node.TEXT_NODE) {
		return first as Text;
	}
	const textNode = document.createTextNode(container.textContent ?? "");
	container.textContent = "";
	container.appendChild(textNode);
	return textNode;
}

export function createSmoothTextStreamer(opts: {
	getRoot: () => ParentNode;
	getOutputPreId: () => string;
	getLang: () => Lang;
	maxLiveChars?: number;
}): SmoothTextStreamer {
	const maxLiveChars = opts.maxLiveChars ?? DEFAULT_LIVE_THINKING_MAX_CHARS;
	const thinkingQueues = new Map<string, ThinkingStreamQueueEntry>();
	let outputQueue: OutputStreamQueueEntry | null = null;
	let rafId: number | null = null;

	const applyThinkingChunkToDom = (entry: ThinkingStreamQueueEntry, chunk: string) => {
		const root = opts.getRoot();
		const safeId = attrEsc(entry.id);
		const preEl = root.querySelector<HTMLElement>(`.thinking-stream[data-thinking-stream-id="${safeId}"]`);
		if (!preEl) return;

		const atBottom = isNearBottom(preEl);
		const textHost = preEl.querySelector<HTMLElement>(".thinking-text");
		let currentRenderedText = "";
		if (textHost) {
			const textNode = getOrCreateTextNode(textHost);
			if (chunk.length > 0) {
				textNode.appendData(chunk);
				if (textNode.length > maxLiveChars) {
					textNode.deleteData(0, textNode.length - maxLiveChars);
				}
			}
			currentRenderedText = textNode.data;
		}

		if (currentRenderedText.length > 0) {
			preEl.querySelector(".thinking-placeholder")?.remove();
		}

		if (atBottom) {
			preEl.scrollTop = preEl.scrollHeight;
		}

		const card = preEl.closest<HTMLElement>(`.thinking-card[data-thinking-id="${safeId}"]`);
		if (!card) return;
		const lang = opts.getLang();

		const charsEl = card.querySelector<HTMLElement>(".thinking-chars");
		if (charsEl && entry.totalChars > 0) {
			charsEl.hidden = false;
			charsEl.textContent = formatCompactNumber(entry.totalChars);
		}

		const previewEl = card.querySelector<HTMLElement>(".thinking-preview");
		if (previewEl && currentRenderedText.length > 0) {
			const preview = extractThinkingPreview(currentRenderedText, true);
			if (preview) {
				previewEl.hidden = false;
				previewEl.textContent = preview;
				previewEl.title = preview;
			}
		}

		const copyBtn = card.querySelector<HTMLButtonElement>(".thinking-copy-btn");
		if (copyBtn && currentRenderedText.trim().length > 0) {
			copyBtn.hidden = false;
		}

		const agoEl = card.querySelector<HTMLElement>(".live-ago[data-live-ago]");
		if (agoEl && entry.updatedAt) {
			agoEl.dataset.liveAgo = entry.updatedAt;
			agoEl.textContent = t(lang, "run.lastUpdated", { age: formatHeartbeatAge(entry.updatedAt, lang) });
		}

		if (entry.truncated) {
			const truncEl = card.querySelector<HTMLElement>(`[data-thinking-trunc-id="${safeId}"]`);
			if (truncEl) {
				truncEl.textContent = t(lang, "run.thinkingTruncated", { total: formatCompactNumber(entry.totalChars) });
			}
		}
	};

	const applyOutputChunkToDom = (chunk: string) => {
		const outEl = document.getElementById(opts.getOutputPreId());
		if (!outEl) return;
		const atBottom = isNearBottom(outEl);
		const textNode = getOrCreateTextNode(outEl);
		if (chunk.length > 0) {
			textNode.appendData(chunk);
		}
		if (atBottom) {
			outEl.scrollTop = outEl.scrollHeight;
		}
	};

	const step = () => {
		rafId = null;
		let hasMore = false;

		for (const [id, entry] of thinkingQueues.entries()) {
			if (entry.queue.length > 0) {
				const count = computeSmoothDrainChars(entry.queue.length);
				const { chunk, rest } = takeSurrogateSafeSlice(entry.queue, count);
				entry.queue = rest;
				applyThinkingChunkToDom(entry, chunk);
				if (entry.queue.length > 0) hasMore = true;
				else thinkingQueues.delete(id);
			} else {
				applyThinkingChunkToDom(entry, "");
				thinkingQueues.delete(id);
			}
		}

		if (outputQueue) {
			if (outputQueue.queue.length > 0) {
				const count = computeSmoothDrainChars(outputQueue.queue.length);
				const { chunk, rest } = takeSurrogateSafeSlice(outputQueue.queue, count);
				outputQueue.queue = rest;
				applyOutputChunkToDom(chunk);
				if (outputQueue.queue.length > 0) hasMore = true;
				else outputQueue = null;
			} else {
				outputQueue = null;
			}
		}

		if (hasMore) {
			schedule();
		}
	};

	const schedule = () => {
		if (rafId !== null) return;
		rafId = window.requestAnimationFrame(step);
	};

	return {
		enqueueThinking({ id, append, totalChars, truncated, updatedAt }) {
			const existing = thinkingQueues.get(id);
			if (existing) {
				existing.queue += append;
				existing.totalChars = totalChars;
				existing.truncated = truncated;
				existing.updatedAt = updatedAt;
			} else {
				thinkingQueues.set(id, { id, queue: append, totalChars, truncated, updatedAt });
			}
			schedule();
		},
		enqueueOutput(append) {
			if (!append) return;
			if (outputQueue) {
				outputQueue.queue += append;
			} else {
				outputQueue = { queue: append };
			}
			schedule();
		},
		clear() {
			if (rafId !== null) {
				window.cancelAnimationFrame(rafId);
				rafId = null;
			}
			thinkingQueues.clear();
			outputQueue = null;
		},
	};
}

export interface LiveRunStreamTarget {
	conversationId?: string;
	runId?: string;
	run?: RunState;
	includeRuns?: boolean;
}

export interface LiveRunStreamController {
	ensureRunning: () => void;
	restart: () => void;
	stop: () => void;
	isActive: () => boolean;
}

export function createLiveRunStreamController(deps: {
	app: App;
	getTarget: () => LiveRunStreamTarget | null;
	onDelta: (delta: RunStreamDelta) => boolean;
	onSnapshot: (run: RunState, runs?: RunState[]) => void;
	onMissingRun?: () => void;
	onTerminal?: (run: RunState) => void;
}): LiveRunStreamController {
	let active = false;
	let epoch = 0;
	let runningEpoch: number | null = null;

	const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

	const loop = async (myEpoch: number) => {
		try {
			while (active && epoch === myEpoch) {
				const target = deps.getTarget();
				if (!target) {
					if (epoch === myEpoch) active = false;
					break;
				}
				const run = target.run;
				const activeThinking = run?.thinkingTrace?.find((item) => item.status === "streaming");
				const canUseDelta = Boolean(
					run &&
						run.status === "running" &&
						typeof run.streamRev === "number" &&
						typeof run.structureRev === "number",
				);

				const args: Record<string, unknown> = {
					...(target.conversationId ? { conversationId: target.conversationId } : {}),
					...(target.runId ? { runId: target.runId } : {}),
					...(target.includeRuns ? { includeRuns: true } : {}),
					waitMs: LIVE_STREAM_WAIT_MS,
				};

				if (canUseDelta && run) {
					args.sinceRev = run.streamRev;
					args.sinceStructureRev = run.structureRev;
					args.deltaOnly = true;
					if (activeThinking) {
						args.thinkingId = activeThinking.id;
						args.thinkingChars = activeThinking.totalChars;
					}
					args.outputChars = run.outputText.length;
				}

				try {
					const res = await deps.app.callServerTool({ name: "status", arguments: args });
					if (!active || epoch !== myEpoch) break;

					const sc = res.structuredContent as Record<string, unknown> | undefined;
					if (isRunStreamDelta(sc)) {
						if (!sc.unchanged) {
							const applied = deps.onDelta(sc);
							if (!applied) {
								// Client cursor fell out of sync with delta -> force an immediate full snapshot sync.
								const fullRes = await deps.app.callServerTool({
									name: "status",
									arguments: {
										...(target.conversationId ? { conversationId: target.conversationId } : {}),
										...(target.runId ? { runId: target.runId } : {}),
										...(target.includeRuns ? { includeRuns: true } : {}),
									},
								});
								if (!active || epoch !== myEpoch) break;
								const fullSc = fullRes.structuredContent as (RunState & { runs?: RunState[] }) | undefined;
								if (fullSc && "runId" in fullSc && "status" in fullSc) {
									deps.onSnapshot(fullSc, Array.isArray(fullSc.runs) ? fullSc.runs : undefined);
									if (fullSc.status !== "running") {
										active = false;
										deps.onTerminal?.(fullSc);
										break;
									}
								}
							}
						}
						continue;
					}

					if (sc && "runId" in sc && "status" in sc) {
						const nextRun = sc as unknown as RunState & { runs?: RunState[] };
						deps.onSnapshot(nextRun, Array.isArray(nextRun.runs) ? nextRun.runs : undefined);
						if (nextRun.status !== "running") {
							active = false;
							deps.onTerminal?.(nextRun);
							break;
						}
						continue;
					}

					deps.onMissingRun?.();
					await sleep(PENDING_RUN_RETRY_MS);
				} catch {
					if (!active || epoch !== myEpoch) break;
					await sleep(STREAM_ERROR_BACKOFF_MS);
				}
			}
		} finally {
			if (runningEpoch === myEpoch) {
				runningEpoch = null;
			}
		}
	};

	return {
		ensureRunning() {
			if (active && runningEpoch === epoch) return;
			active = true;
			runningEpoch = epoch;
			void loop(epoch);
		},
		restart() {
			epoch += 1;
			active = true;
			runningEpoch = epoch;
			void loop(epoch);
		},
		stop() {
			active = false;
			epoch += 1;
			runningEpoch = null;
		},
		isActive() {
			return active;
		},
	};
}
