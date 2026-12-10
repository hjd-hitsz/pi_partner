import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ReadOnlyHostCredentialStore } from "../src/runtime.js";
import { SessionHub } from "../src/session-hub.js";

interface RecordedRequest {
	model?: string;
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
			const holdUntilAbort = userText.includes("[HOLD_UNTIL_ABORT]");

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

			const finishResponse = () => {
				if (res.writableEnded) return;
				if (lastRole === "user") {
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
											function: { arguments: JSON.stringify({ path: "created-by-pi.txt", content: "hello from pi" }) },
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
					sendChunk({
						id: "chatcmpl-2",
						object: "chat.completion.chunk",
						model: reqModel,
						choices: [{ index: 0, delta: { role: "assistant", content: "Done writing created-by-pi.txt." }, finish_reason: null }],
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

			if (isSlow) {
				const delayTimer = setTimeout(finishResponse, 120);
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
	let bridgeDir: string;
	let dataDir: string;
	let transcriptPath: string;
	let originalHostSettings: string;
	const savedEnv = { ...process.env };

	beforeAll(async () => {
		mockServer = await startMockOpenAIServer();
		tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pi-partner-e2e-"));
		workspace = path.join(tempRoot, "workspace");
		hostPiDir = path.join(tempRoot, "host-pi");
		bridgeDir = path.join(tempRoot, "bridge");
		dataDir = path.join(tempRoot, "data");
		fs.mkdirSync(workspace, { recursive: true });
		fs.mkdirSync(hostPiDir, { recursive: true });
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

		const bridgeRecord = {
			conversationId: "conv-e2e-1",
			transcriptPath,
			workspacePaths: [workspace],
			cwd: workspace,
			modelName: "gemini-4-neon",
			updatedAt: new Date().toISOString(),
		};
		fs.writeFileSync(path.join(bridgeDir, "conversations", "conv-e2e-1.json"), JSON.stringify(bridgeRecord));
		fs.writeFileSync(path.join(bridgeDir, "latest.json"), JSON.stringify(bridgeRecord));

		process.env.PI_PARTNER_HOST_PI_DIR = hostPiDir;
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
			expect(names).toEqual(["abort", "execute", "models", "monitor", "sessions", "status", "steer", "update"]);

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
});
