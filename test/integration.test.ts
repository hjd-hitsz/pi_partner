import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ReadOnlyHostCredentialStore } from "../src/runtime.js";
import { SessionHub } from "../src/session-hub.js";

interface RecordedRequest {
	model?: string;
	tools?: unknown[];
	messages: Array<{ role: string; content?: unknown; tool_calls?: Array<{ function: { name: string } }> }>;
}

function startMockOpenAIServer() {
	const requests: RecordedRequest[] = [];
	const server = http.createServer((req, res) => {
		if (req.method === "GET" && req.url === "/repos/hjd-hitsz/pi_partner/releases/latest") {
			res.writeHead(200, { "Content-Type": "application/json" });
			res.end(
				JSON.stringify({
					tag_name: "v9.9.9",
					name: "v9.9.9",
					body: "Mock release notes",
					html_url: "https://github.com/hjd-hitsz/pi_partner/releases/tag/v9.9.9",
					assets: [],
				}),
			);
			return;
		}
		if (req.method !== "POST" || !req.url?.endsWith("/chat/completions")) {
			res.writeHead(404).end();
			return;
		}
		let body = "";
		req.on("data", (c) => {
			body += c;
		});
		req.on("end", () => {
			const parsed = JSON.parse(body) as RecordedRequest;
			requests.push(parsed);
			const reqModel = parsed.model || "mock-coder";
			const lastRole = parsed.messages.at(-1)?.role;
			const lastUser = [...parsed.messages].reverse().find((m) => m.role === "user");
			const userText = typeof lastUser?.content === "string" ? lastUser.content : JSON.stringify(lastUser?.content ?? "");
			const isSlow = userText.includes("[SLOW_RUN]");
			const delayMatch = userText.match(/\[DELAY_(\d+)\]/);
			const delayMs = delayMatch ? Number(delayMatch[1]) : isSlow ? 120 : 0;
			const holdUntilAbort = userText.includes("[HOLD_UNTIL_ABORT]");
			const isLongOutput = userText.includes("[LONG_OUTPUT]");
			const isWtWorker = userText.includes("[WT_WORKER]");
			const isReasoningRun = userText.includes("[REASONING_RUN]");
			const isCompactionCall = !Array.isArray(parsed.tools) || parsed.tools.length === 0;

			res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
			const sendChunk = (payload: unknown) => {
				if (!res.writableEnded) res.write(`data: ${JSON.stringify(payload)}\n\n`);
			};

			if (holdUntilAbort && lastRole === "user") {
				sendChunk({
					id: "chatcmpl-hold",
					object: "chat.completion.chunk",
					model: reqModel,
					choices: [{ index: 0, delta: { role: "assistant", content: "Working..." }, finish_reason: null }],
				});
				const safetyTimer = setTimeout(() => {
					if (!res.writableEnded) res.end();
				}, 5000);
				res.on("close", () => {
					clearTimeout(safetyTimer);
					if (!res.writableEnded) res.end();
				});
				return;
			}

			if (isReasoningRun && lastRole === "user") {
				sendChunk({
					id: "chatcmpl-reason-1",
					object: "chat.completion.chunk",
					model: reqModel,
					choices: [
						{
							index: 0,
							delta: { role: "assistant", reasoning_content: "Analyzing workspace files... " },
							finish_reason: null,
						},
					],
				});
				const reasonTimer1 = setTimeout(() => {
					if (res.writableEnded) return;
					sendChunk({
						id: "chatcmpl-reason-1",
						object: "chat.completion.chunk",
						model: reqModel,
						choices: [
							{
								index: 0,
								delta: { reasoning_content: "Ready to write created-by-pi.txt." },
								finish_reason: null,
							},
						],
					});
				}, 90);
				const reasonTimer2 = setTimeout(() => {
					if (res.writableEnded) return;
					sendChunk({
						id: "chatcmpl-reason-1",
						object: "chat.completion.chunk",
						model: reqModel,
						choices: [
							{
								index: 0,
								delta: {
									tool_calls: [
										{
											index: 0,
											id: "call_reason_w1",
											type: "function",
											function: {
												name: "write",
												arguments: JSON.stringify({ path: "created-by-pi.txt", content: "hello from reasoning pi" }),
											},
										},
									],
								},
								finish_reason: null,
							},
						],
					});
					sendChunk({
						id: "chatcmpl-reason-1",
						object: "chat.completion.chunk",
						model: reqModel,
						choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
						usage: { prompt_tokens: 20, completion_tokens: 12, total_tokens: 32 },
					});
					if (!res.writableEnded) {
						res.write("data: [DONE]\n\n");
						res.end();
					}
				}, 240);
				res.on("close", () => {
					clearTimeout(reasonTimer1);
					clearTimeout(reasonTimer2);
				});
				return;
			}

			const finishResponse = () => {
				if (res.writableEnded) return;
				if (isCompactionCall && lastRole === "user") {
					sendChunk({
						id: "chatcmpl-compact",
						object: "chat.completion.chunk",
						model: reqModel,
						choices: [
							{
								index: 0,
								delta: { role: "assistant", content: "## Goal\nMock compacted summary.\n## Progress\nDone." },
								finish_reason: null,
							},
						],
					});
					sendChunk({
						id: "chatcmpl-compact",
						object: "chat.completion.chunk",
						model: reqModel,
						choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
						usage: { prompt_tokens: 15, completion_tokens: 10, total_tokens: 25 },
					});
				} else if (lastRole === "user") {
					const targetFile = isWtWorker ? "worker-isolated.txt" : "created-by-pi.txt";
					const targetContent = isWtWorker ? "hello from isolated worktree" : "hello from pi";
					sendChunk({
						id: "chatcmpl-1",
						object: "chat.completion.chunk",
						model: reqModel,
						choices: [
							{
								index: 0,
								delta: {
									role: "assistant",
									content: null,
									tool_calls: [{ index: 0, id: "call_w1", type: "function", function: { name: "write", arguments: "" } }],
								},
								finish_reason: null,
							},
						],
					});
					sendChunk({
						id: "chatcmpl-1",
						object: "chat.completion.chunk",
						model: reqModel,
						choices: [
							{
								index: 0,
								delta: {
									tool_calls: [
										{
											index: 0,
											function: { arguments: JSON.stringify({ path: targetFile, content: targetContent }) },
										},
									],
								},
								finish_reason: null,
							},
						],
					});
					sendChunk({
						id: "chatcmpl-1",
						object: "chat.completion.chunk",
						model: reqModel,
						choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
						usage: { prompt_tokens: 20, completion_tokens: 8, total_tokens: 28 },
					});
				} else {
					if (isReasoningRun) {
						sendChunk({
							id: "chatcmpl-reason-2",
							object: "chat.completion.chunk",
							model: reqModel,
							choices: [
								{
									index: 0,
									delta: { role: "assistant", reasoning_content: "Confirmed write succeeded, replying concisely." },
									finish_reason: null,
								},
							],
						});
					}
					const finalText = isLongOutput
						? [
								"## Long Report",
								"",
								"```ts",
								...Array.from({ length: 180 }, (_, i) => `export const longLine_${i} = "value_${i}_${"x".repeat(16)}";`),
								"```",
								"",
								"END_OF_LONG_REPORT",
							].join("\n")
						: isWtWorker
							? "Done writing worker-isolated.txt."
							: "Done writing created-by-pi.txt.";
					sendChunk({
						id: "chatcmpl-2",
						object: "chat.completion.chunk",
						model: reqModel,
						choices: [{ index: 0, delta: { role: "assistant", content: finalText }, finish_reason: null }],
					});
					sendChunk({
						id: "chatcmpl-2",
						object: "chat.completion.chunk",
						model: reqModel,
						choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
						usage: { prompt_tokens: 30, completion_tokens: 6, total_tokens: 36 },
					});
				}
				if (!res.writableEnded) {
					res.write("data: [DONE]\n\n");
					res.end();
				}
			};

			if (delayMs > 0) {
				const delayTimer = setTimeout(finishResponse, delayMs);
				res.on("close", () => {
					if (!res.writableEnded) clearTimeout(delayTimer);
				});
			} else {
				finishResponse();
			}
		});
	});

	return new Promise<{ url: string; origin: string; requests: RecordedRequest[]; close: () => Promise<void> }>((resolve) => {
		server.listen(0, "127.0.0.1", () => {
			const addr = server.address() as { port: number };
			resolve({
				url: `http://127.0.0.1:${addr.port}/v1`,
				origin: `http://127.0.0.1:${addr.port}`,
				requests,
				close: () => {
					server.closeAllConnections?.();
					return new Promise((r) => server.close(() => r()));
				},
			});
		});
	});
}

describe("ReadOnlyHostCredentialStore isolation", () => {
	it("never mutates or locks host auth.json", async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-partner-auth-"));
		const hostAuth = path.join(root, "host-auth.json");
		const overlayAuth = path.join(root, "overlay", "auth-overlay.json");
		const original = JSON.stringify({ "mock-local": { type: "api_key", key: "host-key" } });
		fs.writeFileSync(hostAuth, original);

		const store = new ReadOnlyHostCredentialStore(hostAuth, overlayAuth);
		expect(await store.read("mock-local")).toEqual({ type: "api_key", key: "host-key" });

		await store.modify("mock-local", async () => ({ type: "api_key", key: "overlay-key" }));
		expect(await store.read("mock-local")).toEqual({ type: "api_key", key: "overlay-key" });
		expect(fs.readFileSync(hostAuth, "utf8")).toBe(original);
		expect(fs.existsSync(`${hostAuth}.lock`)).toBe(false);

		await store.delete("mock-local");
		expect(await store.read("mock-local")).toBeUndefined();
		expect(fs.readFileSync(hostAuth, "utf8")).toBe(original);
	});
});

describe("Pi Partner real Pi SDK & MCP stdio integration", () => {
	let mockServer: Awaited<ReturnType<typeof startMockOpenAIServer>>;
	let tempRoot: string;
	let workspace: string;
	let hostPiDir: string;
	let agyConfigDir: string;
	let agyDataDir: string;
	let bridgeDir: string;
	let dataDir: string;
	let transcriptPath: string;
	let titledTranscriptPath: string;
	let originalHostSettings: string;
	const savedEnv = { ...process.env };

	beforeAll(async () => {
		mockServer = await startMockOpenAIServer();
		tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pi-partner-e2e-"));
		workspace = path.join(tempRoot, "workspace");
		hostPiDir = path.join(tempRoot, "host-pi");
		agyConfigDir = path.join(tempRoot, "agy-config");
		agyDataDir = path.join(tempRoot, "agy-data");
		bridgeDir = path.join(tempRoot, "bridge");
		dataDir = path.join(tempRoot, "data");
		fs.mkdirSync(workspace, { recursive: true });
		fs.mkdirSync(hostPiDir, { recursive: true });
		fs.mkdirSync(agyConfigDir, { recursive: true });
		fs.mkdirSync(agyDataDir, { recursive: true });
		fs.mkdirSync(path.join(bridgeDir, "conversations"), { recursive: true });
		fs.mkdirSync(dataDir, { recursive: true });

		fs.writeFileSync(
			path.join(hostPiDir, "auth.json"),
			JSON.stringify({ "mock-local": { type: "api_key", key: "k" }, "mock-alt": { type: "api_key", key: "k2" } }),
		);
		originalHostSettings = JSON.stringify({
			defaultProvider: "mock-local",
			defaultModel: "mock-coder",
			defaultThinkingLevel: "off",
		});
		fs.writeFileSync(path.join(hostPiDir, "settings.json"), originalHostSettings);
		fs.writeFileSync(
			path.join(hostPiDir, "models.json"),
			JSON.stringify({
				providers: {
					"mock-local": {
						baseUrl: mockServer.url,
						api: "openai-completions",
						apiKey: "k",
						authHeader: true,
						models: [
							{
								id: "mock-coder",
								name: "Mock Coder",
								reasoning: false,
								input: ["text"],
								contextWindow: 32768,
								maxTokens: 2048,
								cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
							},
							{
								id: "mock-coder-pro",
								name: "Mock Coder Pro",
								reasoning: true,
								input: ["text"],
								contextWindow: 65536,
								maxTokens: 4096,
								cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
							},
						],
					},
					"mock-alt": {
						baseUrl: mockServer.url,
						api: "openai-completions",
						apiKey: "k2",
						authHeader: true,
						models: [
							{
								id: "alt-model",
								name: "Alt Model",
								reasoning: false,
								input: ["text"],
								contextWindow: 16384,
								maxTokens: 2048,
								cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
							},
						],
					},
				},
			}),
		);

		const summariesDb = new DatabaseSync(path.join(agyDataDir, "conversation_summaries.db"));
		summariesDb.exec("PRAGMA journal_mode = WAL;");
		summariesDb.exec("CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, title TEXT);");
		summariesDb
			.prepare("INSERT INTO conversation_summaries (conversation_id, title) VALUES (?, ?)")
			.run("conv-e2e-titled", "优化侧栏会话标题");
		summariesDb.close();

		transcriptPath = path.join(tempRoot, "transcript.jsonl");
		fs.writeFileSync(
			transcriptPath,
			[
				JSON.stringify({ step_index: 0, type: "USER_INPUT", content: "<USER_REQUEST>Inspect README</USER_REQUEST>" }),
				JSON.stringify({
					step_index: 1,
					type: "PLANNER_RESPONSE",
					content: "Checked project.",
					tool_calls: [{ name: "read_file", args: { Path: "README.md" } }],
				}),
				JSON.stringify({ step_index: 2, type: "VIEW_FILE", content: "# Sample repo" }),
			].join("\n") + "\n",
		);

		titledTranscriptPath = path.join(tempRoot, "transcript-titled.jsonl");
		fs.writeFileSync(
			titledTranscriptPath,
			[
				JSON.stringify({
					step_index: 0,
					type: "USER_INPUT",
					content: "<USER_REQUEST>这里都是按文件夹显示的，看着实在太没有辨识度了，用标题显示不好吗</USER_REQUEST>",
				}),
			].join("\n") + "\n",
		);

		const bridgeRecord = {
			conversationId: "conv-e2e-1",
			transcriptPath,
			workspacePaths: [workspace],
			cwd: workspace,
			modelName: "gemini-4-neon",
			updatedAt: new Date().toISOString(),
		};
		const titledBridgeRecord = {
			conversationId: "conv-e2e-titled",
			transcriptPath: titledTranscriptPath,
			workspacePaths: [workspace],
			cwd: workspace,
			modelName: "gemini-4-neon",
			updatedAt: new Date().toISOString(),
		};
		fs.writeFileSync(path.join(bridgeDir, "conversations", "conv-e2e-1.json"), JSON.stringify(bridgeRecord));
		fs.writeFileSync(path.join(bridgeDir, "conversations", "conv-e2e-titled.json"), JSON.stringify(titledBridgeRecord));
		fs.writeFileSync(path.join(bridgeDir, "latest.json"), JSON.stringify(bridgeRecord));

		process.env.PI_PARTNER_HOST_PI_DIR = hostPiDir;
		process.env.PI_PARTNER_AGY_CONFIG_DIR = agyConfigDir;
		process.env.PI_PARTNER_AGY_DATA_DIR = agyDataDir;
		process.env.PI_PARTNER_BRIDGE_DIR = bridgeDir;
		process.env.PI_PARTNER_DATA_DIR = dataDir;
	});

	afterAll(async () => {
		process.env = savedEnv;
		await mockServer.close();
	});

	it("runs real Pi SDK with structural multi-turn Antigravity history and isolated sessions", async () => {
		const hub = new SessionHub();
		try {
			const models = await hub.listModels();
			expect(models.some((m) => m.provider === "mock-local" && m.id === "mock-coder")).toBe(true);

			const run = await hub.execute({ conversationId: "conv-e2e-1", task: "Create created-by-pi.txt" });
			expect(run.status).toBe("completed");
			expect(run.syncedSteps).toBe(3);
			expect(run.translatedMessages).toBe(3);
			expect(run.outputText).toContain("Done writing created-by-pi.txt.");
			expect(run.modifiedFiles).toContain("created-by-pi.txt");
			expect(fs.readFileSync(path.join(workspace, "created-by-pi.txt"), "utf8")).toBe("hello from pi");

			const firstReq = mockServer.requests[0];
			expect(firstReq.messages.some((m) => m.role === "assistant" && m.tool_calls?.some((tc) => tc.function.name === "read"))).toBe(true);
			expect(firstReq.messages.some((m) => m.role === "tool")).toBe(true);

			expect(fs.existsSync(path.join(hostPiDir, "sessions"))).toBe(false);
			expect(fs.existsSync(path.join(dataDir, "sessions", "conv-e2e-1.jsonl"))).toBe(true);

			const run2 = await hub.execute({ conversationId: "conv-e2e-1", task: "Follow up check" });
			expect(run2.status).toBe("completed");
			expect(run2.syncedSteps).toBe(0);

			const sessions = await hub.listSessions();
			const e2eSummary = sessions.find((s) => s.conversationId === "conv-e2e-1");
			expect(e2eSummary?.title).toBe("Inspect README");
			expect(hub.inspectSync("conv-e2e-1").title).toBe("Inspect README");

			const titledSummary = sessions.find((s) => s.conversationId === "conv-e2e-titled");
			expect(titledSummary?.title).toBe("优化侧栏会话标题");
			expect(hub.inspectSync("conv-e2e-titled").title).toBe("优化侧栏会话标题");
		} finally {
			hub.disposeAll();
		}
	});

	it("serves MCP tools and MCP Apps UI resources over stdio", async () => {
		const distServer = path.resolve(import.meta.dirname, "..", "dist", "mcp-server.mjs");
		const transport = new StdioClientTransport({
			command: "node",
			args: [distServer],
			env: {
				...process.env,
				PI_PARTNER_HOST_PI_DIR: hostPiDir,
				PI_PARTNER_AGY_DATA_DIR: agyDataDir,
				PI_PARTNER_BRIDGE_DIR: bridgeDir,
				PI_PARTNER_DATA_DIR: dataDir,
				PI_PARTNER_UPDATE_API_BASE: mockServer.origin,
			},
		});
		const client = new Client({ name: "test-client", version: "0.1.0" });
		await client.connect(transport);

		try {
			const toolsRes = await client.listTools();
			const names = toolsRes.tools.map((t) => t.name).sort();
			expect(names).toEqual(["abort", "execute", "models", "monitor", "sessions", "status", "steer", "update", "wait"]);

			const execTool = toolsRes.tools.find((t) => t.name === "execute")!;
			expect((execTool._meta as Record<string, unknown>)?.ui).toEqual({ resourceUri: "ui://pi-partner/run-card.html" });

			const monitorTool = toolsRes.tools.find((t) => t.name === "monitor")!;
			const agMeta = (monitorTool._meta as Record<string, unknown>)?.["com.google.antigravity/ui"] as { entrypoints: unknown[] };
			expect(agMeta.entrypoints).toHaveLength(2);

			const updateTool = toolsRes.tools.find((t) => t.name === "update")!;
			expect((updateTool._meta as Record<string, unknown>)?.ui).toEqual({ visibility: ["app"] });

			const resourcesRes = await client.listResources();
			expect(resourcesRes.resources.map((r) => r.uri).sort()).toEqual([
				"ui://pi-partner/dashboard.html",
				"ui://pi-partner/run-card.html",
			]);

			const cardRes = await client.readResource({ uri: "ui://pi-partner/run-card.html" });
			expect(cardRes.contents[0].mimeType).toBe("text/html;profile=mcp-app");
			expect("text" in cardRes.contents[0] ? cardRes.contents[0].text : "").toContain("<!doctype html>");

			const modelsRes = await client.callTool({ name: "models", arguments: { action: "list" } });
			expect((modelsRes.content as Array<{ text: string }>)[0].text).toContain("mock-local/mock-coder");

			const execRes = await client.callTool({
				name: "execute",
				arguments: { conversationId: "conv-e2e-mcp", task: "Write hello via MCP" },
			});
			expect((execRes.structuredContent as { status: string }).status).toBe("completed");

			const statusRes = await client.callTool({ name: "status", arguments: { conversationId: "conv-e2e-mcp" } });
			expect((statusRes.structuredContent as { status: string }).status).toBe("completed");

			const setModelRes = await client.callTool({
				name: "models",
				arguments: { action: "set", conversationId: "conv-e2e-mcp", provider: "mock-local", model: "mock-coder", thinkingLevel: "off" },
			});
			expect((setModelRes.structuredContent as { model: string }).model).toBe("mock-local/mock-coder");

			const inspectRes = await client.callTool({ name: "sessions", arguments: { action: "inspect", conversationId: "conv-e2e-mcp" } });
			expect((inspectRes.structuredContent as { persistedMessageCount: number }).persistedMessageCount).toBeGreaterThan(0);

			const listSessionsRes = await client.callTool({ name: "sessions", arguments: { action: "list" } });
			const mcpSessions = (listSessionsRes.structuredContent as { sessions: Array<{ conversationId: string; title?: string }> }).sessions;
			expect(mcpSessions.find((s) => s.conversationId === "conv-e2e-titled")?.title).toBe("优化侧栏会话标题");
			expect(mcpSessions.find((s) => s.conversationId === "conv-e2e-1")?.title).toBe("Inspect README");

			const expectedVersion = (
				JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, "..", "plugin.json"), "utf8")) as { version: string }
			).version;

			const monitorRes = await client.callTool({ name: "monitor", arguments: { conversationId: "conv-e2e-mcp" } });
			expect((monitorRes.structuredContent as { sessions: unknown[]; version: string }).sessions.length).toBeGreaterThan(0);
			expect((monitorRes.structuredContent as { version: string }).version).toBe(expectedVersion);

			const updateCheckRes = await client.callTool({ name: "update", arguments: { action: "check" } });
			expect(updateCheckRes.structuredContent).toMatchObject({
				currentVersion: expectedVersion,
				latestVersion: "9.9.9",
				hasUpdate: true,
			});

			const resetRes = await client.callTool({ name: "sessions", arguments: { action: "reset", conversationId: "conv-e2e-mcp" } });
			expect((resetRes.structuredContent as { reset: boolean }).reset).toBe(true);
		} finally {
			await client.close();
		}
	});

	it("manages global default model, per-conversation overrides, and enabled/disabled model filtering", async () => {
		const hubDataDir = path.join(tempRoot, "data-hub-models");
		fs.mkdirSync(hubDataDir, { recursive: true });
		const prevDataDir = process.env.PI_PARTNER_DATA_DIR;
		process.env.PI_PARTNER_DATA_DIR = hubDataDir;

		const hub = new SessionHub();
		try {
			const reqStart = mockServer.requests.length;
			const runInitial = await hub.execute({ conversationId: "conv-follow", task: "Run with seeded default" });
			expect(runInitial.model).toBe("mock-local/mock-coder");
			expect(mockServer.requests.slice(reqStart).some((r) => r.model === "mock-coder")).toBe(true);

			// Pin conv-pinned to mock-alt/alt-model
			const pinnedSet = await hub.setModel("conv-pinned", "mock-alt", "alt-model", "off");
			expect(pinnedSet).toMatchObject({
				conversationId: "conv-pinned",
				model: "mock-alt/alt-model",
				modelSource: "override",
			});

			const reqPinnedStart = mockServer.requests.length;
			const runPinned1 = await hub.execute({ conversationId: "conv-pinned", task: "Run with pinned model" });
			expect(runPinned1.model).toBe("mock-alt/alt-model");
			expect(mockServer.requests.slice(reqPinnedStart).some((r) => r.model === "alt-model")).toBe(true);

			// Change global default to mock-local/mock-coder-pro (high thinking)
			const defRes = await hub.setDefaultModel({
				provider: "mock-local",
				model: "mock-coder-pro",
				thinkingLevel: "high",
			});
			expect(defRes).toMatchObject({
				defaultModel: "mock-local/mock-coder-pro",
				defaultThinkingLevel: "high",
				defaultSource: "configured",
			});

			// Previously-run follower conversation switches immediately on next execute
			const reqFollow2 = mockServer.requests.length;
			const runFollow2 = await hub.execute({ conversationId: "conv-follow", task: "Follow new global default" });
			expect(runFollow2.model).toBe("mock-local/mock-coder-pro");
			expect(runFollow2.thinkingLevel).toBe("high");
			expect(mockServer.requests.slice(reqFollow2).some((r) => r.model === "mock-coder-pro")).toBe(true);

			// Brand-new conversation also uses the new global default
			const runBrandNew = await hub.execute({ conversationId: "conv-new", task: "Brand new default check" });
			expect(runBrandNew.model).toBe("mock-local/mock-coder-pro");

			// Pinned conversation stays on mock-alt/alt-model
			const runPinned2 = await hub.execute({ conversationId: "conv-pinned", task: "Still pinned" });
			expect(runPinned2.model).toBe("mock-alt/alt-model");

			// Clear override so conv-pinned follows global default again
			const cleared = await hub.clearSessionModel("conv-pinned");
			expect(cleared).toMatchObject({
				conversationId: "conv-pinned",
				model: "mock-local/mock-coder-pro",
				modelSource: "default",
				cleared: true,
			});
			const runPinned3 = await hub.execute({ conversationId: "conv-pinned", task: "Now follows default" });
			expect(runPinned3.model).toBe("mock-local/mock-coder-pro");

			const sessions = await hub.listSessions();
			const followSummary = sessions.find((s) => s.conversationId === "conv-follow");
			expect(followSummary?.modelSource).toBe("default");
			expect(followSummary?.model).toBe("mock-local/mock-coder-pro");
		} finally {
			hub.disposeAll();
			process.env.PI_PARTNER_DATA_DIR = prevDataDir;
		}

		// Verify Pi-only session (empty bridge dir) derives title from first task and preserves it across follow-up runs
		const piOnlyBridgeDir = path.join(tempRoot, "bridge-pi-only");
		const piOnlyDataDir = path.join(tempRoot, "data-pi-only");
		fs.mkdirSync(path.join(piOnlyBridgeDir, "conversations"), { recursive: true });
		fs.mkdirSync(piOnlyDataDir, { recursive: true });
		const prevBridgeDir = process.env.PI_PARTNER_BRIDGE_DIR;
		process.env.PI_PARTNER_BRIDGE_DIR = piOnlyBridgeDir;
		process.env.PI_PARTNER_DATA_DIR = piOnlyDataDir;
		const piOnlyHub = new SessionHub();
		try {
			await piOnlyHub.execute({ conversationId: "conv-pi-only", cwd: workspace, task: "Build Pi-only feature" });
			await piOnlyHub.execute({ conversationId: "conv-pi-only", cwd: workspace, task: "Follow-up task" });
			const piSessions = await piOnlyHub.listSessions();
			expect(piSessions.find((s) => s.conversationId === "conv-pi-only")?.title).toBe("Build Pi-only feature");
			expect(piOnlyHub.inspectSync("conv-pi-only").title).toBe("Build Pi-only feature");
		} finally {
			piOnlyHub.disposeAll();
			process.env.PI_PARTNER_BRIDGE_DIR = prevBridgeDir;
			process.env.PI_PARTNER_DATA_DIR = prevDataDir;
		}

		// Verify full MCP stdio models workflows in a clean isolated dataDir
		const mcpDataDir = path.join(tempRoot, "data-mcp-models");
		fs.mkdirSync(mcpDataDir, { recursive: true });
		const distServer = path.resolve(import.meta.dirname, "..", "dist", "mcp-server.mjs");
		const transport = new StdioClientTransport({
			command: "node",
			args: [distServer],
			env: {
				...process.env,
				PI_PARTNER_HOST_PI_DIR: hostPiDir,
				PI_PARTNER_BRIDGE_DIR: bridgeDir,
				PI_PARTNER_DATA_DIR: mcpDataDir,
				PI_PARTNER_UPDATE_API_BASE: mockServer.origin,
			},
		});
		const client = new Client({ name: "models-test-client", version: "0.1.0" });
		await client.connect(transport);

		try {
			const list1 = await client.callTool({ name: "models", arguments: { action: "list" } });
			expect(list1.structuredContent).toMatchObject({
				defaultModel: "mock-local/mock-coder",
				enabledCount: 3,
				totalCount: 3,
			});

			// Disable mock-alt/alt-model
			const disableAlt = await client.callTool({
				name: "models",
				arguments: { action: "set_enabled", provider: "mock-alt", model: "alt-model", enabled: false },
			});
			expect(disableAlt.structuredContent).toMatchObject({ enabledCount: 2, totalCount: 3 });

			const listFiltered = await client.callTool({ name: "models", arguments: { action: "list" } });
			const filteredModels = (listFiltered.structuredContent as { models: Array<{ key: string }> }).models;
			expect(filteredModels.map((m) => m.key)).not.toContain("mock-alt/alt-model");

			const listAll = await client.callTool({ name: "models", arguments: { action: "list", includeDisabled: true } });
			const allModels = (listAll.structuredContent as { models: Array<{ key: string; enabled: boolean }> }).models;
			expect(allModels.find((m) => m.key === "mock-alt/alt-model")?.enabled).toBe(false);

			// Executing or setting a disabled model fails cleanly
			const execDisabled = await client.callTool({
				name: "execute",
				arguments: { conversationId: "conv-mcp-m", task: "Try disabled", model: "mock-alt/alt-model" },
			});
			expect(execDisabled.isError).toBe(true);

			const setDisabled = await client.callTool({
				name: "models",
				arguments: { action: "set", conversationId: "conv-mcp-m", provider: "mock-alt", model: "alt-model" },
			});
			expect(setDisabled.isError).toBe(true);

			// Setting disabled model as default auto-enables it
			const setDefDisabled = await client.callTool({
				name: "models",
				arguments: { action: "set_default", provider: "mock-alt", model: "alt-model", thinkingLevel: "off" },
			});
			expect(setDefDisabled.structuredContent).toMatchObject({
				defaultModel: "mock-alt/alt-model",
				autoEnabled: true,
			});

			// Disabling the current default auto-promotes another enabled model
			const disableDefault = await client.callTool({
				name: "models",
				arguments: { action: "set_enabled", provider: "mock-alt", model: "alt-model", enabled: false },
			});
			expect(disableDefault.structuredContent).toMatchObject({
				enabledCount: 2,
				defaultChangedTo: "mock-local/mock-coder",
			});

			// Disabling all models prevents execute cleanly
			const disableAll = await client.callTool({
				name: "models",
				arguments: { action: "set_enabled", enabledModels: [] },
			});
			expect(disableAll.structuredContent).toMatchObject({
				enabledCount: 0,
				defaultChangedTo: null,
			});

			const execNone = await client.callTool({
				name: "execute",
				arguments: { conversationId: "conv-mcp-m", task: "No models enabled" },
			});
			expect(execNone.isError).toBe(true);

			// Re-enable mock-local/mock-coder-pro and run
			const reenablePro = await client.callTool({
				name: "models",
				arguments: { action: "set_enabled", enable: ["mock-local/mock-coder-pro"] },
			});
			expect(reenablePro.structuredContent).toMatchObject({
				enabledCount: 1,
				defaultModel: "mock-local/mock-coder-pro",
			});

			const execOk = await client.callTool({
				name: "execute",
				arguments: { conversationId: "conv-mcp-m", task: "Run re-enabled model" },
			});
			expect((execOk.structuredContent as { status: string; model: string }).status).toBe("completed");
			expect((execOk.structuredContent as { model: string }).model).toBe("mock-local/mock-coder-pro");

			const monitorRes = await client.callTool({ name: "monitor", arguments: { conversationId: "conv-mcp-m" } });
			expect(monitorRes.structuredContent).toMatchObject({
				defaultModel: "mock-local/mock-coder-pro",
				enabledCount: 1,
				totalCount: 3,
			});

			// Host settings.json must never be mutated
			expect(fs.readFileSync(path.join(hostPiDir, "settings.json"), "utf8")).toBe(originalHostSettings);
		} finally {
			await client.close();
		}
	});

	it("configures native background execution, emits MCP progress notifications, and propagates AbortSignal", async () => {
		const mcpCfg = JSON.parse(
			fs.readFileSync(path.resolve(import.meta.dirname, "..", "mcp_config.json"), "utf8"),
		) as {
			mcpServers: {
				pi: {
					timeoutSeconds?: number;
					tools?: Record<string, { background?: string; eager?: boolean }>;
				};
			};
		};
		expect(mcpCfg.mcpServers.pi.timeoutSeconds).toBe(-1);
		expect(mcpCfg.mcpServers.pi.tools?.execute?.background).toBe("always");
		expect(mcpCfg.mcpServers.pi.tools?.monitor?.eager).toBe(true);
		expect(mcpCfg.mcpServers.pi.tools?.monitor?.background).toBe("off");

		// 1. Direct SessionHub.execute AbortSignal propagation & synchronous running registration
		const hubDataDir = path.join(tempRoot, "data-hub-abort");
		fs.mkdirSync(hubDataDir, { recursive: true });
		const prevDataDir = process.env.PI_PARTNER_DATA_DIR;
		process.env.PI_PARTNER_DATA_DIR = hubDataDir;
		const hub = new SessionHub();
		try {
			const hubModels = await hub.getModelsSnapshot({ includeDisabled: true });
			const coder = hubModels.models.find((m) => m.key === "mock-local/mock-coder");
			const coderPro = hubModels.models.find((m) => m.key === "mock-local/mock-coder-pro");
			expect(coder?.supportedThinkingLevels).toEqual(["off"]);
			expect(coder?.thinkingLevelsExact).toBe(true);
			expect(coderPro?.supportedThinkingLevels).toEqual(["off", "low", "medium", "high", "xhigh", "max"]);
			expect(coderPro?.thinkingLevelsExact).toBe(false);

			const hubAbort = new AbortController();
			let hubTriggerTimer: ReturnType<typeof setTimeout> | undefined;
			const hubFallbackTimer = setTimeout(() => hubAbort.abort(), 1500);
			const execPromise = hub.execute({
				conversationId: "conv-hub-abort",
				task: "[HOLD_UNTIL_ABORT] wait for cancel",
				signal: hubAbort.signal,
				onProgress: () => {
					if (!hubAbort.signal.aborted && !hubTriggerTimer) {
						hubTriggerTimer = setTimeout(() => hubAbort.abort(), 50);
					}
				},
			});
			expect(hub.getStatus("conv-hub-abort")?.status).toBe("running");
			const abortedRun = await execPromise;
			clearTimeout(hubFallbackTimer);
			if (hubTriggerTimer) clearTimeout(hubTriggerTimer);
			expect(abortedRun.status).toBe("aborted");
		} finally {
			hub.disposeAll();
			process.env.PI_PARTNER_DATA_DIR = prevDataDir;
		}

		// 2. MCP stdio progress notifications & client-side AbortController cancellation
		const mcpAbortDataDir = path.join(tempRoot, "data-mcp-progress");
		fs.mkdirSync(mcpAbortDataDir, { recursive: true });
		const distServer = path.resolve(import.meta.dirname, "..", "dist", "mcp-server.mjs");
		const transport = new StdioClientTransport({
			command: "node",
			args: [distServer],
			env: {
				...process.env,
				PI_PARTNER_HOST_PI_DIR: hostPiDir,
				PI_PARTNER_BRIDGE_DIR: bridgeDir,
				PI_PARTNER_DATA_DIR: mcpAbortDataDir,
				PI_PARTNER_UPDATE_API_BASE: mockServer.origin,
			},
		});
		const client = new Client({ name: "progress-abort-client", version: "0.1.0" });
		await client.connect(transport);

		try {
			const progressUpdates: Array<{ progress: number; message?: string }> = [];
			const slowRes = await client.callTool(
				{
					name: "execute",
					arguments: { conversationId: "conv-mcp-progress", task: "[SLOW_RUN] Write via slow mock" },
				},
				undefined,
				{
					onprogress: (p) => {
						progressUpdates.push({ progress: p.progress, message: p.message });
					},
				},
			);
			expect((slowRes.structuredContent as { status: string }).status).toBe("completed");
			expect(progressUpdates.length).toBeGreaterThanOrEqual(2);
			expect(progressUpdates.some((p) => (p.message ?? "").includes("Running write"))).toBe(true);

			const mcpAbort = new AbortController();
			let cancelTriggerTimer: ReturnType<typeof setTimeout> | undefined;
			const cancelFallbackTimer = setTimeout(() => mcpAbort.abort(), 1500);
			try {
				await expect(
					client.callTool(
						{
							name: "execute",
							arguments: { conversationId: "conv-mcp-abort", task: "[HOLD_UNTIL_ABORT] wait forever" },
						},
						undefined,
						{
							signal: mcpAbort.signal,
							onprogress: () => {
								if (!mcpAbort.signal.aborted && !cancelTriggerTimer) {
									cancelTriggerTimer = setTimeout(() => mcpAbort.abort(), 50);
								}
							},
						},
					),
				).rejects.toThrow();
			} finally {
				clearTimeout(cancelFallbackTimer);
				if (cancelTriggerTimer) clearTimeout(cancelTriggerTimer);
			}

			// Give the server a brief moment to settle abort state and check status
			let finalStatus = "running";
			for (let i = 0; i < 20; i++) {
				const st = await client.callTool({ name: "status", arguments: { conversationId: "conv-mcp-abort" } });
				finalStatus = (st.structuredContent as { status?: string }).status ?? "unknown";
				if (finalStatus !== "running") break;
				await new Promise((r) => setTimeout(r, 50));
			}
			expect(finalStatus).toBe("aborted");
		} finally {
			await client.close();
		}
	});

	it("disables native Pi scanning, syncs only eligible Antigravity skills, hot-reloads on changes, expands /skill:<name>, and exposes read-only snapshots", async () => {
		const skillTemp = path.join(tempRoot, "skills-e2e");
		const skillWs = path.join(skillTemp, "workspace");
		const skillDataDir = path.join(skillTemp, "data");
		const skillAgyDir = path.join(skillTemp, "agy-config");
		const skillHostPiDir = path.join(skillTemp, "host-pi");
		const skillBridgeDir = path.join(skillTemp, "bridge");

		fs.mkdirSync(skillWs, { recursive: true });
		execFileSync("git", ["init"], { cwd: skillWs, stdio: "ignore" });
		fs.mkdirSync(path.join(skillWs, ".pi", "skills", "native-ws-pi"), { recursive: true });
		fs.mkdirSync(path.join(skillWs, ".agent", "skills", "ws-agent-skill"), { recursive: true });
		fs.mkdirSync(path.join(skillWs, ".agents", "skills", "manual-check"), { recursive: true });
		fs.mkdirSync(path.join(skillDataDir, "agent", "skills", "isolated-pi-skill"), { recursive: true });
		fs.mkdirSync(skillHostPiDir, { recursive: true });
		fs.mkdirSync(path.join(skillHostPiDir, "skills", "host-pi-skill"), { recursive: true });
		fs.mkdirSync(path.join(skillAgyDir, "skills", "global-agy-skill"), { recursive: true });
		fs.mkdirSync(path.join(skillAgyDir, "plugins", "sub-plug", "skills", "blocked-subagent"), { recursive: true });
		fs.mkdirSync(path.join(skillAgyDir, "plugins", "mcp-plug", "skills", "blocked-mcp"), { recursive: true });
		fs.mkdirSync(path.join(skillAgyDir, "plugins", "pi-partner", "skills", "pi-delegate"), { recursive: true });
		fs.mkdirSync(path.join(skillBridgeDir, "conversations"), { recursive: true });

		// Copy host Pi auth/models/settings
		for (const fileName of ["auth.json", "models.json", "settings.json"]) {
			fs.copyFileSync(path.join(hostPiDir, fileName), path.join(skillHostPiDir, fileName));
		}

		// Native Pi skills (MUST NEVER be scanned)
		fs.writeFileSync(
			path.join(skillWs, ".pi", "skills", "native-ws-pi", "SKILL.md"),
			"---\nname: native-ws-pi\ndescription: Native Pi workspace skill MUST_NOT_LOAD\n---\nNative ws",
		);
		fs.writeFileSync(
			path.join(skillDataDir, "agent", "skills", "isolated-pi-skill", "SKILL.md"),
			"---\nname: isolated-pi-skill\ndescription: Isolated Pi agent skill MUST_NOT_LOAD\n---\nIsolated",
		);
		fs.writeFileSync(
			path.join(skillHostPiDir, "skills", "host-pi-skill", "SKILL.md"),
			"---\nname: host-pi-skill\ndescription: Host Pi skill MUST_NOT_LOAD\n---\nHost pi",
		);

		// Eligible Antigravity workspace + global skills + manual-only compatible skill
		fs.writeFileSync(
			path.join(skillWs, ".agent", "skills", "ws-agent-skill", "SKILL.md"),
			"---\nname: ws-agent-skill\ndescription: Eligible workspace Antigravity skill OK\n---\nWS_AGENT_BODY_MARKER: use view_file and run_command.",
		);
		fs.writeFileSync(
			path.join(skillWs, ".agents", "skills", "manual-check", "SKILL.md"),
			"---\nname: manual-check\ndescription: Manual slash only check DISABLED_AUTO\ndisable-model-invocation: true\n---\nMANUAL_CHECK_BODY_MARKER: run targeted check.",
		);
		fs.writeFileSync(
			path.join(skillAgyDir, "skills", "global-agy-skill", "SKILL.md"),
			"---\nname: global-agy-skill\ndescription: Eligible global Antigravity skill OK\n---\nGLOBAL_AGY_BODY_MARKER",
		);

		// Incompatible Antigravity skills
		fs.writeFileSync(
			path.join(skillAgyDir, "plugins", "sub-plug", "plugin.json"),
			JSON.stringify({ name: "sub-plug" }),
		);
		fs.writeFileSync(
			path.join(skillAgyDir, "plugins", "sub-plug", "skills", "blocked-subagent", "SKILL.md"),
			"---\nname: blocked-subagent\ndescription: Needs Antigravity subagent\n---\nCall invoke_subagent to delegate.",
		);
		fs.writeFileSync(
			path.join(skillAgyDir, "plugins", "mcp-plug", "plugin.json"),
			JSON.stringify({ name: "mcp-plug" }),
		);
		fs.writeFileSync(
			path.join(skillAgyDir, "plugins", "mcp-plug", "mcp_config.json"),
			JSON.stringify({ mcpServers: {} }),
		);
		fs.writeFileSync(
			path.join(skillAgyDir, "plugins", "mcp-plug", "skills", "blocked-mcp", "SKILL.md"),
			"---\nname: blocked-mcp\ndescription: Needs Figma MCP tool\n---\nBLOCKED_MCP_BODY_MARKER",
		);
		fs.writeFileSync(
			path.join(skillAgyDir, "plugins", "pi-partner", "plugin.json"),
			JSON.stringify({ name: "pi-partner" }),
		);
		fs.writeFileSync(
			path.join(skillAgyDir, "plugins", "pi-partner", "skills", "pi-delegate", "SKILL.md"),
			"---\nname: pi-delegate\ndescription: Self plugin delegation\n---\nSELF_DELEGATE_MARKER",
		);

		const bridgeRecord = {
			conversationId: "conv-skills-e2e",
			workspacePaths: [skillWs],
			cwd: skillWs,
			modelName: "gemini-4-neon",
			updatedAt: new Date().toISOString(),
		};
		fs.writeFileSync(path.join(skillBridgeDir, "conversations", "conv-skills-e2e.json"), JSON.stringify(bridgeRecord));
		fs.writeFileSync(path.join(skillBridgeDir, "latest.json"), JSON.stringify(bridgeRecord));

		const prevHostPi = process.env.PI_PARTNER_HOST_PI_DIR;
		const prevAgyCfg = process.env.PI_PARTNER_AGY_CONFIG_DIR;
		const prevBridge = process.env.PI_PARTNER_BRIDGE_DIR;
		const prevData = process.env.PI_PARTNER_DATA_DIR;

		process.env.PI_PARTNER_HOST_PI_DIR = skillHostPiDir;
		process.env.PI_PARTNER_AGY_CONFIG_DIR = skillAgyDir;
		process.env.PI_PARTNER_BRIDGE_DIR = skillBridgeDir;
		process.env.PI_PARTNER_DATA_DIR = skillDataDir;

		const extractContentText = (content: unknown): string => {
			if (typeof content === "string") return content;
			if (Array.isArray(content)) {
				return content
					.map((part) =>
						part && typeof part === "object" && "text" in part && typeof (part as { text?: unknown }).text === "string"
							? (part as { text: string }).text
							: JSON.stringify(part ?? ""),
					)
					.join("\n");
			}
			return JSON.stringify(content ?? "");
		};
		const sysText = (req: RecordedRequest) =>
			req.messages
				.filter((m) => m.role === "system")
				.map((m) => extractContentText(m.content))
				.join("\n");
		const userTexts = (req: RecordedRequest) =>
			req.messages
				.filter((m) => m.role === "user")
				.map((m) => extractContentText(m.content))
				.join("\n");

		const hub = new SessionHub();
		let client: Client | undefined;
		try {
			// 1. Initial execute: only eligible Antigravity skills + alias hint appear in system prompt
			const r1Start = mockServer.requests.length;
			const run1 = await hub.execute({ conversationId: "conv-skills-e2e", cwd: skillWs, task: "Inspect skills" });
			expect(run1.status).toBe("completed");
			const s1 = sysText(mockServer.requests[r1Start]);
			expect(s1).toContain("ws-agent-skill");
			expect(s1).toContain("global-agy-skill");
			expect(s1).toContain("Tool Compatibility Note for Loaded Antigravity Skills");
			expect(s1).not.toContain("native-ws-pi");
			expect(s1).not.toContain("isolated-pi-skill");
			expect(s1).not.toContain("host-pi-skill");
			expect(s1).not.toContain("manual-check");
			expect(s1).not.toContain("blocked-subagent");
			expect(s1).not.toContain("blocked-mcp");
			expect(s1).not.toContain("pi-delegate");

			// 2. Fingerprint hot reload when adding a new workspace Antigravity skill
			const hotSkillDir = path.join(skillWs, ".agents", "skills", "ws-hot-reload");
			fs.mkdirSync(hotSkillDir, { recursive: true });
			fs.writeFileSync(
				path.join(hotSkillDir, "SKILL.md"),
				"---\nname: ws-hot-reload\ndescription: Added dynamically after startup\n---\nHot body",
			);
			const r2Start = mockServer.requests.length;
			const run2 = await hub.execute({ conversationId: "conv-skills-e2e", cwd: skillWs, task: "Check hot reload" });
			expect(run2.status).toBe("completed");
			const s2 = sysText(mockServer.requests[r2Start]);
			expect(s2).toContain("ws-hot-reload");
			expect(s2).toContain("ws-agent-skill");

			// 3. Explicit /skill:<name> expansion: allowed for eligible & disable-model-invocation, blocked for incompatible
			const r3Start = mockServer.requests.length;
			await hub.execute({
				conversationId: "conv-skills-e2e",
				cwd: skillWs,
				task: "/skill:ws-agent-skill Please verify carefully",
			});
			const u3 = userTexts(mockServer.requests[r3Start]);
			expect(u3).toContain('<skill name="ws-agent-skill"');
			expect(u3).toContain("WS_AGENT_BODY_MARKER");
			expect(u3).toContain("Please verify carefully");

			const r4Start = mockServer.requests.length;
			await hub.execute({
				conversationId: "conv-skills-e2e",
				cwd: skillWs,
				task: "/skill:manual-check Execute manual workflow",
			});
			const u4 = userTexts(mockServer.requests[r4Start]);
			expect(u4).toContain('<skill name="manual-check"');
			expect(u4).toContain("MANUAL_CHECK_BODY_MARKER");
			expect(u4).toContain("Execute manual workflow");

			const r5Start = mockServer.requests.length;
			await hub.execute({
				conversationId: "conv-skills-e2e",
				cwd: skillWs,
				task: "/skill:blocked-mcp Should remain literal",
			});
			const u5 = userTexts(mockServer.requests[r5Start]);
			expect(u5).not.toContain("BLOCKED_MCP_BODY_MARKER");
			expect(u5).toContain("/skill:blocked-mcp Should remain literal");

			// 4. Verify sessions(inspect) and monitor return accurate read-only skills snapshots over MCP stdio
			const distServer = path.resolve(import.meta.dirname, "..", "dist", "mcp-server.mjs");
			const transport = new StdioClientTransport({
				command: "node",
				args: [distServer],
				env: {
					...process.env,
					PI_PARTNER_HOST_PI_DIR: skillHostPiDir,
					PI_PARTNER_AGY_CONFIG_DIR: skillAgyDir,
					PI_PARTNER_BRIDGE_DIR: skillBridgeDir,
					PI_PARTNER_DATA_DIR: skillDataDir,
					PI_PARTNER_UPDATE_API_BASE: mockServer.origin,
				},
			});
			client = new Client({ name: "skills-e2e-client", version: "0.1.0" });
			await client.connect(transport);

			const inspectRes = await client.callTool({
				name: "sessions",
				arguments: { action: "inspect", conversationId: "conv-skills-e2e" },
			});
			const inspectSkills = (inspectRes.structuredContent as {
				skills?: { loadedCount: number; excludedCount: number; totalCount: number; loaded: Array<{ name: string }>; excluded: Array<{ name: string; reason: string }> };
			}).skills;
			expect(inspectSkills?.loadedCount).toBe(3);
			expect(inspectSkills?.excludedCount).toBe(4);
			expect(inspectSkills?.totalCount).toBe(7);
			expect(inspectSkills?.loaded.map((s) => s.name)).toEqual(["ws-hot-reload", "ws-agent-skill", "global-agy-skill"]);
			expect(inspectSkills?.excluded.find((s) => s.name === "manual-check")?.reason).toBe("disable-model-invocation");
			expect(inspectSkills?.excluded.find((s) => s.name === "blocked-subagent")?.reason).toBe("host-tool-dependency");
			expect(inspectSkills?.excluded.find((s) => s.name === "blocked-mcp")?.reason).toBe("plugin-requires-mcp");
			expect(inspectSkills?.excluded.find((s) => s.name === "pi-delegate")?.reason).toBe("self-plugin");

			const monitorRes = await client.callTool({
				name: "monitor",
				arguments: { conversationId: "conv-skills-e2e" },
			});
			const monitorText = (monitorRes.content as Array<{ text: string }>)[0].text;
			expect(monitorText).toContain("skills=3/7");
			const monitorSkills = (monitorRes.structuredContent as { skills?: { loadedCount: number; totalCount: number } }).skills;
			expect(monitorSkills?.loadedCount).toBe(3);
			expect(monitorSkills?.totalCount).toBe(7);
		} finally {
			if (client) await client.close();
			hub.disposeAll();
			if (prevHostPi === undefined) delete process.env.PI_PARTNER_HOST_PI_DIR;
			else process.env.PI_PARTNER_HOST_PI_DIR = prevHostPi;
			if (prevAgyCfg === undefined) delete process.env.PI_PARTNER_AGY_CONFIG_DIR;
			else process.env.PI_PARTNER_AGY_CONFIG_DIR = prevAgyCfg;
			if (prevBridge === undefined) delete process.env.PI_PARTNER_BRIDGE_DIR;
			else process.env.PI_PARTNER_BRIDGE_DIR = prevBridge;
			if (prevData === undefined) delete process.env.PI_PARTNER_DATA_DIR;
			else process.env.PI_PARTNER_DATA_DIR = prevData;
		}
	});

	it("supports P0-3 pagination/net-diff, P1-2 warm branches, and P1-1 smart worktree concurrency + queued compact", async () => {
		const featureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pi-partner-v030-e2e-"));
		const gitRepo = path.join(featureRoot, "repo");
		const featDataDir = path.join(featureRoot, "data");
		const featBridgeDir = path.join(featureRoot, "bridge");
		fs.mkdirSync(gitRepo, { recursive: true });
		fs.mkdirSync(featDataDir, { recursive: true });
		fs.mkdirSync(path.join(featBridgeDir, "conversations"), { recursive: true });

		const gitEnv = {
			...process.env,
			GIT_AUTHOR_NAME: "Test",
			GIT_AUTHOR_EMAIL: "test@local",
			GIT_COMMITTER_NAME: "Test",
			GIT_COMMITTER_EMAIL: "test@local",
		};
		execFileSync("git", ["init"], { cwd: gitRepo, env: gitEnv });
		fs.writeFileSync(path.join(gitRepo, "seed.txt"), "seed line\n");
		execFileSync("git", ["add", "."], { cwd: gitRepo, env: gitEnv });
		execFileSync("git", ["commit", "-m", "initial"], { cwd: gitRepo, env: gitEnv });
		fs.writeFileSync(path.join(gitRepo, "seed.txt"), "seed line\npre-existing dirty\n");

		const longTranscriptPath = path.join(featureRoot, "long-transcript.jsonl");
		const longSteps: string[] = [];
		for (let i = 0; i < 12; i++) {
			const pad = `turn_${i}_` + "x".repeat(4500);
			longSteps.push(
				JSON.stringify({
					step_index: i * 2,
					type: "USER_INPUT",
					content: `<USER_REQUEST>Analyze module ${i} details: ${pad}</USER_REQUEST>`,
				}),
			);
			longSteps.push(
				JSON.stringify({
					step_index: i * 2 + 1,
					type: "PLANNER_RESPONSE",
					content: `Reviewed module ${i}: ${pad}`,
				}),
			);
		}
		fs.writeFileSync(longTranscriptPath, longSteps.join("\n") + "\n");

		const cid = "conv-v030-e2e";
		const bridgeRecord = {
			conversationId: cid,
			transcriptPath: longTranscriptPath,
			workspacePaths: [gitRepo],
			cwd: gitRepo,
			modelName: "gemini-4-neon",
			updatedAt: new Date().toISOString(),
		};
		fs.writeFileSync(path.join(featBridgeDir, "conversations", `${cid}.json`), JSON.stringify(bridgeRecord));

		const prevData = process.env.PI_PARTNER_DATA_DIR;
		const prevBridge = process.env.PI_PARTNER_BRIDGE_DIR;
		process.env.PI_PARTNER_DATA_DIR = featDataDir;
		process.env.PI_PARTNER_BRIDGE_DIR = featBridgeDir;

		const hub = new SessionHub();
		let client: Client | undefined;
		try {
			// 1. Concurrent smart worktree isolation + queued post-run compaction
			const p1 = hub.execute({
				conversationId: cid,
				cwd: gitRepo,
				task: "[DELAY_450] Primary in-place task",
				label: "primary",
			});
			await new Promise((r) => setTimeout(r, 120));
			const p2 = hub.execute({
				conversationId: cid,
				cwd: gitRepo,
				task: "[WT_WORKER] [DELAY_450] Isolated worker",
				fork: true,
				forkLabel: "worker-e2e",
			});
			await new Promise((r) => setTimeout(r, 120));

			await expect(hub.abort(cid)).rejects.toThrow(/Specify runId/);
			const queued = await hub.compact(cid, { queueIfRunning: true });
			expect(queued.queued).toBe(true);

			const [r1, r2] = await Promise.all([p1, p2]);
			expect(r1.status).toBe("completed");
			expect(r1.executionMode).toBe("in_place");
			expect(r1.compactedAfterRun).toBe(true);
			expect(r1.contextUsage?.contextWindow).toBe(32768);

			expect(r2.status).toBe("completed");
			expect(r2.executionMode).toBe("worktree");
			expect(r2.worktree?.status).toBe("ready");
			expect(r2.diffSummary?.files.some((f) => f.path === "worker-isolated.txt")).toBe(true);
			expect(fs.existsSync(path.join(gitRepo, "worker-isolated.txt"))).toBe(false);

			const applied = hub.applyWorktree(r2.runId);
			expect(applied.applied).toBe(true);
			expect(applied.filesApplied).toContain("worker-isolated.txt");
			expect(fs.readFileSync(path.join(gitRepo, "worker-isolated.txt"), "utf8")).toBe("hello from isolated worktree");
			expect(fs.readFileSync(path.join(gitRepo, "seed.txt"), "utf8")).toContain("pre-existing dirty");
			expect(execFileSync("git", ["rev-list", "--count", "HEAD"], { cwd: gitRepo, encoding: "utf8" }).trim()).toBe("1");

			const cleaned = hub.cleanupWorktree(r2.runId);
			expect(cleaned.cleaned).toBe(true);

			// 2. Long output fence-safe truncation + lossless paging + diffFile
			const rLong = await hub.execute({
				conversationId: cid,
				cwd: gitRepo,
				task: "[LONG_OUTPUT] Produce large fenced output",
			});
			expect(rLong.status).toBe("completed");
			expect(rLong.outputTruncated).toBe(true);
			expect(rLong.outputTotalChars).toBeGreaterThan(6000);
			expect(rLong.outputText).not.toContain("END_OF_LONG_REPORT");

			let offset = 0;
			let fullAssembled = "";
			while (true) {
				const st = hub.getStatus(cid, rLong.runId, { offset, limit: 2500 });
				expect(st?.outputPage).toBeDefined();
				fullAssembled += st!.outputPage!.chunk;
				if (!st!.outputPage!.hasMore) break;
				offset = st!.outputPage!.nextOffset;
			}
			expect(fullAssembled).toContain("END_OF_LONG_REPORT");

			const diffSt = hub.getStatus(cid, rLong.runId, { diffFile: "created-by-pi.txt" });
			expect(diffSt?.diffSummary?.files.find((f) => f.path === "created-by-pi.txt")?.patch).toContain("hello from pi");

			// 3. Verify over MCP stdio: exact 8 tools, pagination tool output, and sessions branch/worktree actions
			const distServer = path.resolve(import.meta.dirname, "..", "dist", "mcp-server.mjs");
			const transport = new StdioClientTransport({
				command: "node",
				args: [distServer],
				env: {
					...process.env,
					PI_PARTNER_HOST_PI_DIR: hostPiDir,
					PI_PARTNER_BRIDGE_DIR: featBridgeDir,
					PI_PARTNER_DATA_DIR: featDataDir,
					PI_PARTNER_UPDATE_API_BASE: mockServer.origin,
				},
			});
			client = new Client({ name: "v030-e2e-client", version: "0.1.0" });
			await client.connect(transport);

			const toolsList = await client.listTools();
			expect(toolsList.tools.map((t) => t.name).sort()).toEqual([
				"abort",
				"execute",
				"models",
				"monitor",
				"sessions",
				"status",
				"steer",
				"update",
				"wait",
			]);

			const execMcp = await client.callTool({
				name: "execute",
				arguments: { conversationId: cid, cwd: gitRepo, task: "[LONG_OUTPUT] MCP long output" },
			});
			const execSc = execMcp.structuredContent as { runId: string; outputTruncated?: boolean };
			expect(execSc.outputTruncated).toBe(true);
			expect((execMcp.content as Array<{ text: string }>)[0].text).toContain("status(");

			const pageRes = await client.callTool({
				name: "status",
				arguments: { conversationId: cid, runId: execSc.runId, offset: 6000, limit: 4000 },
			});
			expect((pageRes.structuredContent as { outputPage?: { offset: number; chunk: string } }).outputPage?.offset).toBe(6000);

			const forkRes = await client.callTool({
				name: "sessions",
				arguments: { action: "fork", conversationId: cid, label: "mcp-fork" },
			});
			const forkId = (forkRes.structuredContent as { branchId: string }).branchId;
			expect(forkId).toBeTruthy();

			const swRes = await client.callTool({
				name: "sessions",
				arguments: { action: "switch_branch", conversationId: cid, branchId: forkId },
			});
			expect((swRes.structuredContent as { branchId: string }).branchId).toBe(forkId);

			const wtModeRes = await client.callTool({
				name: "sessions",
				arguments: { action: "set_worktree_mode", worktreeMode: "always" },
			});
			expect((wtModeRes.structuredContent as { worktreeMode: string }).worktreeMode).toBe("always");

			const langDefaultRes = await client.callTool({
				name: "sessions",
				arguments: { action: "get_ui_language" },
			});
			expect((langDefaultRes.structuredContent as { uiLanguage: string }).uiLanguage).toBe("en");

			const langSetRes = await client.callTool({
				name: "sessions",
				arguments: { action: "set_ui_language", uiLanguage: "zh" },
			});
			expect((langSetRes.structuredContent as { uiLanguage: string }).uiLanguage).toBe("zh");

			const langGetRes = await client.callTool({
				name: "sessions",
				arguments: { action: "get_ui_language" },
			});
			expect((langGetRes.structuredContent as { uiLanguage: string }).uiLanguage).toBe("zh");

			const listWithLangRes = await client.callTool({
				name: "sessions",
				arguments: { action: "list" },
			});
			expect((listWithLangRes.structuredContent as { uiLanguage: string }).uiLanguage).toBe("zh");

			const inspectWithLangRes = await client.callTool({
				name: "sessions",
				arguments: { action: "inspect", conversationId: cid },
			});
			expect((inspectWithLangRes.structuredContent as { uiLanguage: string }).uiLanguage).toBe("zh");

			const monitorWithLangRes = await client.callTool({
				name: "monitor",
				arguments: { conversationId: cid },
			});
			expect((monitorWithLangRes.structuredContent as { uiLanguage: string }).uiLanguage).toBe("zh");

			const dashHtmlRes = await client.readResource({ uri: "ui://pi-partner/dashboard.html" });
			expect("text" in dashHtmlRes.contents[0] ? dashHtmlRes.contents[0].text : "").toContain(
				'<html lang="zh-CN" data-ui-lang="zh">',
			);
			const cardHtmlRes = await client.readResource({ uri: "ui://pi-partner/run-card.html" });
			expect("text" in cardHtmlRes.contents[0] ? cardHtmlRes.contents[0].text : "").toContain(
				'<html lang="zh-CN" data-ui-lang="zh">',
			);

			// Changing worktreeMode must preserve persisted uiLanguage
			await client.callTool({
				name: "sessions",
				arguments: { action: "set_worktree_mode", worktreeMode: "smart" },
			});
			const langAfterWtRes = await client.callTool({
				name: "sessions",
				arguments: { action: "get_ui_language" },
			});
			expect((langAfterWtRes.structuredContent as { uiLanguage: string }).uiLanguage).toBe("zh");

			const freshHub = new SessionHub();
			try {
				expect(freshHub.getUiLanguage()).toBe("zh");
			} finally {
				freshHub.disposeAll();
			}

			await client.callTool({
				name: "sessions",
				arguments: { action: "set_ui_language", uiLanguage: "en" },
			});

			const delRes = await client.callTool({
				name: "sessions",
				arguments: { action: "delete_branch", conversationId: cid, branchId: forkId },
			});
			expect((delRes.structuredContent as { deleted: boolean }).deleted).toBe(true);
		} finally {
			if (client) await client.close();
			hub.disposeAll();
			if (prevBridge === undefined) delete process.env.PI_PARTNER_BRIDGE_DIR;
			else process.env.PI_PARTNER_BRIDGE_DIR = prevBridge;
			if (prevData === undefined) delete process.env.PI_PARTNER_DATA_DIR;
			else process.env.PI_PARTNER_DATA_DIR = prevData;
		}
	}, 20_000);

	it("streams real-time chain-of-thought thinkingTrace and incremental deltas through Pi SDK and SessionHub", async () => {
		const reasonDataDir = path.join(tempRoot, "data-reasoning");
		fs.mkdirSync(reasonDataDir, { recursive: true });
		const prevDataDir = process.env.PI_PARTNER_DATA_DIR;
		process.env.PI_PARTNER_DATA_DIR = reasonDataDir;

		const hub = new SessionHub();
		try {
			const execPromise = hub.execute({
				conversationId: "conv-reasoning-1",
				provider: "mock-local",
				model: "mock-coder-pro",
				thinkingLevel: "high",
				task: "[REASONING_RUN] Analyze workspace and write file",
			});

			// Wait for Turn 1 chunk 1 via event-driven waitForRunUpdate (no sleep loop)
			let firstSnapshot: ReturnType<SessionHub["getStatus"]>;
			for (let i = 0; i < 20; i++) {
				const st = hub.getStatus("conv-reasoning-1");
				if (
					st?.status === "running" &&
					st.liveActivity?.phase === "thinking" &&
					st.thinkingTrace?.some((item) => item.status === "streaming" && item.text.includes("Analyzing workspace files"))
				) {
					firstSnapshot = st;
					break;
				}
				await hub.waitForRunUpdate("conv-reasoning-1", st?.runId, {
					sinceRev: st?.streamRev,
					waitMs: 500,
					coalesceMs: 0,
				});
			}

			expect(firstSnapshot).toBeDefined();
			const activeThink = firstSnapshot!.thinkingTrace!.find((item) => item.status === "streaming")!;
			// Ensure first chunk from shared mutable partial was NOT duplicated
			expect(activeThink.text).toBe("Analyzing workspace files... ");
			expect(activeThink.totalChars).toBe("Analyzing workspace files... ".length);

			// Wait for the next event-driven update on the same run and verify delta streaming works
			await hub.waitForRunUpdate("conv-reasoning-1", firstSnapshot!.runId, {
				sinceRev: firstSnapshot!.streamRev,
				waitMs: 1500,
				coalesceMs: 0,
			});
			const delta = hub.getStatusDelta("conv-reasoning-1", firstSnapshot!.runId, {
				sinceRev: firstSnapshot!.streamRev,
				sinceStructureRev: firstSnapshot!.structureRev,
				thinkingId: activeThink.id,
				thinkingChars: activeThink.totalChars,
				outputChars: firstSnapshot!.outputText.length,
			});
			expect(delta).toBeDefined();
			expect(delta!.delta).toBe(true);
			expect(delta!.thinkingDelta?.append).toBe("Ready to write created-by-pi.txt.");
			expect(delta!.thinkingDelta?.totalChars).toBe(
				"Analyzing workspace files... Ready to write created-by-pi.txt.".length,
			);

			const completed = await execPromise;
			expect(completed.status).toBe("completed");
			expect(completed.liveActivity).toBeUndefined();
			expect(completed.thinkingTrace).toHaveLength(2);
			expect(completed.thinkingTrace![0]).toMatchObject({
				status: "done",
				turn: 1,
			});
			expect(completed.thinkingTrace![0].text).toBe("Analyzing workspace files... Ready to write created-by-pi.txt.");
			expect(completed.thinkingTrace![1]).toMatchObject({
				status: "done",
				turn: 2,
			});
			expect(completed.thinkingTrace![1].text).toBe("Confirmed write succeeded, replying concisely.");
			expect(completed.toolTrace).toHaveLength(1);
			expect(completed.thinkingTrace![0].seq).toBeLessThan(completed.toolTrace[0].seq!);
			expect(completed.toolTrace[0].seq!).toBeLessThan(completed.thinkingTrace![1].seq);
		} finally {
			hub.disposeAll();
			if (prevDataDir === undefined) delete process.env.PI_PARTNER_DATA_DIR;
			else process.env.PI_PARTNER_DATA_DIR = prevDataDir;
		}
	});

	it("supports wake-up timer detach, safe AbortSignal cleanup, steer guards, and background wait re-attachment", async () => {
		const timerDataDir = path.join(tempRoot, "data-wakeup-timer");
		const timerCwd = path.join(tempRoot, "ws-wakeup-timer");
		fs.mkdirSync(timerDataDir, { recursive: true });
		fs.mkdirSync(timerCwd, { recursive: true });
		const prevDataDir = process.env.PI_PARTNER_DATA_DIR;
		process.env.PI_PARTNER_DATA_DIR = timerDataDir;

		const hub = new SessionHub();
		try {
			const execController = new AbortController();
			const early = await hub.execute({
				conversationId: "conv-wakeup-1",
				cwd: timerCwd,
				task: "[DELAY_450] Write created-by-pi.txt with delayed responses",
				waitMs: 120,
				signal: execController.signal,
			});
			expect(early.status).toBe("running");

			// Aborting the completed execute request's signal after early wake-up must NOT abort the running Pi session.
			execController.abort();
			await new Promise((resolve) => setTimeout(resolve, 40));
			expect(hub.getStatus("conv-wakeup-1", early.runId)?.status).toBe("running");

			// Steering while detached reports delivered=true and watcherAttached=false.
			const steerLive = await hub.steer("conv-wakeup-1", "Keep going and verify file.", "steer", early.runId);
			expect(steerLive.delivered).toBe(true);
			expect(steerLive.watcherAttached).toBe(false);

			// Re-attaching with wait forwards live progress and resolves when Pi completes.
			const progressMessages: string[] = [];
			const completed = await hub.wait({
				conversationId: "conv-wakeup-1",
				runId: early.runId,
				onProgress: ({ message }) => progressMessages.push(message),
			});
			expect(completed.status).toBe("completed");
			expect(progressMessages.some((m) => m.includes(`Watching Pi Partner run ${early.runId}`))).toBe(true);
			expect(progressMessages.some((m) => m.includes(`Completed run ${early.runId}`))).toBe(true);

			// Calling wait on an already-finished run returns immediately with terminal status.
			const repeated = await hub.wait({ conversationId: "conv-wakeup-1", runId: early.runId, waitMs: 5000 });
			expect(repeated.status).toBe("completed");

			// Steering after completion does not throw or queue stale messages.
			const steerDone = await hub.steer("conv-wakeup-1", "Too late", "steer", early.runId);
			expect(steerDone.delivered).toBe(false);
			expect(steerDone.isStreaming).toBe(false);
			expect(steerDone.runStatus).toBe("completed");
		} finally {
			hub.disposeAll();
			if (prevDataDir === undefined) delete process.env.PI_PARTNER_DATA_DIR;
			else process.env.PI_PARTNER_DATA_DIR = prevDataDir;
		}
	}, 15_000);

	it("wakes up via execute(waitSeconds) over MCP stdio and completes cleanly via wait", async () => {
		const mcpTimerData = path.join(tempRoot, "data-mcp-wakeup");
		const mcpTimerCwd = path.join(tempRoot, "ws-mcp-wakeup");
		fs.mkdirSync(mcpTimerData, { recursive: true });
		fs.mkdirSync(mcpTimerCwd, { recursive: true });

		const distServer = path.resolve(import.meta.dirname, "..", "dist", "mcp-server.mjs");
		const transport = new StdioClientTransport({
			command: "node",
			args: [distServer],
			env: {
				...process.env,
				PI_PARTNER_HOST_PI_DIR: hostPiDir,
				PI_PARTNER_AGY_DATA_DIR: agyDataDir,
				PI_PARTNER_BRIDGE_DIR: bridgeDir,
				PI_PARTNER_DATA_DIR: mcpTimerData,
				PI_PARTNER_UPDATE_API_BASE: mockServer.origin,
			},
		});
		const client = new Client({ name: "wakeup-e2e-client", version: "0.1.0" });
		await client.connect(transport);

		try {
			const cid = "conv-mcp-wakeup-1";
			const execRes = await client.callTool({
				name: "execute",
				arguments: {
					conversationId: cid,
					cwd: mcpTimerCwd,
					task: "[DELAY_750] Create created-by-pi.txt with wake-up timer",
					waitSeconds: 1,
				},
			});
			const execText = (execRes.content as Array<{ text: string }>)[0].text;
			const execSc = execRes.structuredContent as { runId: string; status: string };
			expect(execSc.status).toBe("running");
			expect(execText).toContain("Wake-up timer reached (1s)");
			expect(execText).toContain(`wait(runId="${execSc.runId}"`);
			expect(execText).toContain("Recent tools");

			const steerRes = await client.callTool({
				name: "steer",
				arguments: {
					conversationId: cid,
					runId: execSc.runId,
					message: "Looks good, finish up.",
				},
			});
			const steerText = (steerRes.content as Array<{ text: string }>)[0].text;
			expect(steerText).toContain("No background watcher is currently attached");

			const waitRes = await client.callTool({
				name: "wait",
				arguments: {
					conversationId: cid,
					runId: execSc.runId,
				},
			});
			const waitSc = waitRes.structuredContent as { runId: string; status: string };
			expect(waitSc.runId).toBe(execSc.runId);
			expect(waitSc.status).toBe("completed");
		} finally {
			await client.close();
		}
	}, 20_000);
});
