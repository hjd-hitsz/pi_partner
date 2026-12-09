#!/usr/bin/env node

// src/server.ts
import fs6 from "node:fs";
import path6 from "node:path";
import { RESOURCE_MIME_TYPE, registerAppResource, registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

// src/session-hub.ts
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs4 from "node:fs";
import path4 from "node:path";
import {
  createAgentSession,
  SessionManager
} from "@earendil-works/pi-coding-agent";

// src/bridge.ts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
function getBridgeDir() {
  return process.env.PI_PARTNER_BRIDGE_DIR || path.join(os.homedir(), ".pi-partner", "bridge");
}
function getDataDir() {
  return process.env.PI_PARTNER_DATA_DIR || process.env.PLUGIN_DATA || path.join(os.homedir(), ".pi-partner", "data");
}
function getHostPiAgentDir() {
  return process.env.PI_PARTNER_HOST_PI_DIR || path.join(os.homedir(), ".pi", "agent");
}
function readBridgeContext(conversationId) {
  const dir = getBridgeDir();
  const file = conversationId ? path.join(dir, "conversations", `${conversationId}.json`) : path.join(dir, "latest.json");
  if (!fs.existsSync(file)) return void 0;
  return JSON.parse(fs.readFileSync(file, "utf8"));
}
function listBridgeContexts() {
  const convDir = path.join(getBridgeDir(), "conversations");
  if (!fs.existsSync(convDir)) return [];
  return fs.readdirSync(convDir).filter((name) => name.endsWith(".json")).map((name) => JSON.parse(fs.readFileSync(path.join(convDir, name), "utf8"))).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

// src/runtime.ts
import fs2 from "node:fs";
import path2 from "node:path";
import { DefaultResourceLoader, ModelRuntime, SettingsManager } from "@earendil-works/pi-coding-agent";
function readJsonRecord(filePath) {
  if (!fs2.existsSync(filePath)) return {};
  return JSON.parse(fs2.readFileSync(filePath, "utf8"));
}
var ReadOnlyHostCredentialStore = class {
  constructor(hostAuthPath, overlayAuthPath) {
    this.hostAuthPath = hostAuthPath;
    this.overlayAuthPath = overlayAuthPath;
  }
  chains = /* @__PURE__ */ new Map();
  enqueue(providerId, fn) {
    const prev = this.chains.get(providerId) ?? Promise.resolve();
    const next = prev.catch(() => void 0).then(fn);
    this.chains.set(providerId, next.catch(() => void 0));
    return next;
  }
  readMerged() {
    const host = readJsonRecord(this.hostAuthPath);
    const overlay = readJsonRecord(this.overlayAuthPath);
    return { ...host, ...overlay };
  }
  async read(providerId, options) {
    options?.signal?.throwIfAborted();
    return this.readMerged()[providerId] ?? void 0;
  }
  async list(options) {
    options?.signal?.throwIfAborted();
    return Object.entries(this.readMerged()).filter((entry) => entry[1] !== null).map(([providerId, cred]) => ({ providerId, type: cred.type }));
  }
  modify(providerId, fn, options) {
    return this.enqueue(providerId, async () => {
      options?.signal?.throwIfAborted();
      const current = this.readMerged()[providerId] ?? void 0;
      const next = await fn(current);
      if (next !== void 0) {
        const overlay = readJsonRecord(this.overlayAuthPath);
        overlay[providerId] = next;
        fs2.mkdirSync(path2.dirname(this.overlayAuthPath), { recursive: true, mode: 448 });
        fs2.writeFileSync(this.overlayAuthPath, JSON.stringify(overlay, null, 2), { mode: 384 });
      }
      return next ?? current;
    });
  }
  delete(providerId, options) {
    return this.enqueue(providerId, async () => {
      options?.signal?.throwIfAborted();
      const overlay = readJsonRecord(this.overlayAuthPath);
      overlay[providerId] = null;
      fs2.mkdirSync(path2.dirname(this.overlayAuthPath), { recursive: true, mode: 448 });
      fs2.writeFileSync(this.overlayAuthPath, JSON.stringify(overlay, null, 2), { mode: 384 });
    });
  }
};
function resolveModelsPath(agentDir, hostDir) {
  const hostModels = path2.join(hostDir, "models.json");
  const localModels = path2.join(agentDir, "models.json");
  if (fs2.existsSync(hostModels) && fs2.existsSync(localModels)) {
    const hostCfg = JSON.parse(fs2.readFileSync(hostModels, "utf8"));
    const localCfg = JSON.parse(fs2.readFileSync(localModels, "utf8"));
    const merged = { ...hostCfg, ...localCfg, providers: { ...hostCfg.providers, ...localCfg.providers } };
    const mergedPath = path2.join(agentDir, "models.merged.json");
    fs2.writeFileSync(mergedPath, JSON.stringify(merged, null, 2));
    return mergedPath;
  }
  return fs2.existsSync(localModels) ? localModels : hostModels;
}
function collectAntigravityRules(cwd) {
  const out = [];
  const geminiMd = path2.join(cwd, "GEMINI.md");
  if (fs2.existsSync(geminiMd)) {
    out.push({ path: geminiMd, content: fs2.readFileSync(geminiMd, "utf8") });
  }
  const rulesDir = path2.join(cwd, ".agents", "rules");
  if (fs2.existsSync(rulesDir)) {
    for (const file of fs2.readdirSync(rulesDir).sort()) {
      if (!file.endsWith(".md")) continue;
      const full = path2.join(rulesDir, file);
      const content = fs2.readFileSync(full, "utf8");
      const fm = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
      if (!fm || /^trigger:\s*always_on\s*$/m.test(fm[1])) {
        out.push({ path: full, content });
      }
    }
  }
  return out;
}
function getIsolatedPaths() {
  const dataDir = getDataDir();
  const agentDir = path2.join(dataDir, "agent");
  const sessionsDir = path2.join(dataDir, "sessions");
  const logsDir = path2.join(dataDir, "logs");
  for (const d of [agentDir, sessionsDir, logsDir]) {
    fs2.mkdirSync(d, { recursive: true });
  }
  return { dataDir, agentDir, sessionsDir, logsDir, hostDir: getHostPiAgentDir() };
}
function createIsolatedSettingsManager(cwd, paths) {
  const localSettings = path2.join(paths.agentDir, "settings.json");
  const hostSettings = path2.join(paths.hostDir, "settings.json");
  if (!fs2.existsSync(localSettings) && fs2.existsSync(hostSettings)) {
    const raw = JSON.parse(fs2.readFileSync(hostSettings, "utf8"));
    const seeded = {};
    for (const key of ["defaultProvider", "defaultModel", "defaultThinkingLevel"]) {
      if (raw[key] !== void 0) seeded[key] = raw[key];
    }
    fs2.writeFileSync(localSettings, JSON.stringify(seeded, null, 2));
  }
  return SettingsManager.create(cwd, paths.agentDir);
}
async function createIsolatedModelRuntime(paths = getIsolatedPaths()) {
  const credentials = new ReadOnlyHostCredentialStore(
    path2.join(paths.hostDir, "auth.json"),
    path2.join(paths.agentDir, "auth-overlay.json")
  );
  return ModelRuntime.create({
    credentials,
    modelsPath: resolveModelsPath(paths.agentDir, paths.hostDir),
    modelsStorePath: path2.join(paths.agentDir, "models-store.json")
  });
}
async function createIsolatedResourceLoader(cwd, agentDir) {
  const extraRules = collectAntigravityRules(cwd);
  const loader = new DefaultResourceLoader({
    cwd,
    agentDir,
    noExtensions: true,
    agentsFilesOverride: (current) => ({
      agentsFiles: [...current.agentsFiles, ...extraRules]
    })
  });
  await loader.reload();
  return loader;
}

// src/translator.ts
import fs3 from "node:fs";
import path3 from "node:path";
var BOOKKEEPING_TYPES = /* @__PURE__ */ new Set(["CONVERSATION_HISTORY", "CHECKPOINT", "SYSTEM_MESSAGE", "GENERIC"]);
var ZERO_USAGE = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
};
function clipOutput(text, maxChars = 12e3) {
  if (text.length <= maxChars) return text;
  const half = Math.floor(maxChars / 2) - 40;
  return `${text.slice(0, half)}
... [truncated ${text.length - half * 2} chars] ...
${text.slice(-half)}`;
}
function parseJsonl(filePath) {
  if (!fs3.existsSync(filePath)) return [];
  const steps = [];
  const lines = fs3.readFileSync(filePath, "utf8").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    if (i === lines.length - 1 && !line.endsWith("}")) continue;
    try {
      const obj = JSON.parse(line);
      if (typeof obj.step_index === "number") steps.push(obj);
    } catch {
      if (i < lines.length - 1) throw new SyntaxError(`Invalid JSONL at line ${i + 1} in ${filePath}`);
    }
  }
  return steps;
}
function stripUserEnvelope(raw) {
  const match = raw.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/);
  if (match) return match[1].trim();
  return raw.replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/g, "").replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/g, "").trim();
}
function isEchoCall(name, args) {
  if (name.startsWith("mcp_pi-partner_")) return true;
  return name === "call_mcp_tool" && String(args.ServerName ?? "").startsWith("pi-partner_");
}
function cleanObj(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== void 0) out[k] = v;
  }
  return out;
}
function mapToolCall(name, args) {
  const str = (v) => typeof v === "string" ? v : "";
  const optStr = (v) => typeof v === "string" && v ? v : void 0;
  const optNum = (v) => typeof v === "number" ? v : void 0;
  switch (name) {
    case "read_file":
    case "view_file": {
      const start = optNum(args.StartLine);
      const end = optNum(args.EndLine);
      return {
        name: "read",
        arguments: cleanObj({
          path: str(args.Path ?? args.AbsolutePath),
          offset: start,
          limit: start !== void 0 && end !== void 0 ? Math.max(1, end - start + 1) : void 0
        })
      };
    }
    case "write_file":
    case "write_to_file":
      return {
        name: "write",
        arguments: {
          path: str(args.Path ?? args.TargetFile),
          content: str(args.Content ?? args.CodeContent)
        }
      };
    case "edit_file":
    case "replace_file_content":
      return {
        name: "edit",
        arguments: {
          path: str(args.Path ?? args.TargetFile),
          edits: [
            {
              oldText: str(args.Target ?? args.TargetContent),
              newText: str(args.Replacement ?? args.ReplacementContent)
            }
          ]
        }
      };
    case "multi_replace_file_content": {
      const chunks = Array.isArray(args.ReplacementChunks) ? args.ReplacementChunks : [];
      return {
        name: "edit",
        arguments: {
          path: str(args.TargetFile),
          edits: chunks.map((c) => ({
            oldText: str(c.TargetContent),
            newText: str(c.ReplacementContent)
          }))
        }
      };
    }
    case "run_command":
      return { name: "bash", arguments: { command: str(args.CommandLine) } };
    case "grep_search":
    case "search_directory": {
      const inc = Array.isArray(args.Includes) ? optStr(args.Includes[0]) : optStr(args.Includes);
      return {
        name: "grep",
        arguments: cleanObj({
          pattern: str(args.Query),
          path: optStr(args.SearchPath),
          glob: inc,
          ignoreCase: typeof args.CaseInsensitive === "boolean" ? args.CaseInsensitive : void 0
        })
      };
    }
    case "find_by_name":
    case "find_file":
      return {
        name: "find",
        arguments: cleanObj({ pattern: str(args.Pattern), path: optStr(args.SearchDirectory) })
      };
    case "list_dir":
    case "list_directory":
      return {
        name: "ls",
        arguments: cleanObj({ path: optStr(args.DirectoryPath) })
      };
    default:
      return void 0;
  }
}
function translateTranscriptDelta(options) {
  const { transcriptPath, artifactDirectoryPath, afterStepIndex, fallbackModel } = options;
  const artifactHashes = { ...options.prevArtifactHashes ?? {} };
  const messages = [];
  const stats = { syncedSteps: 0, mappedToolCalls: 0, skippedEchoCalls: 0, externalNotes: 0, syncedArtifacts: 0 };
  let lastStepIndex = afterStepIndex;
  if (transcriptPath && fs3.existsSync(transcriptPath)) {
    const steps = parseJsonl(transcriptPath).filter((s) => s.step_index > afterStepIndex).sort((a, b) => a.step_index - b.step_index);
    const needFull = steps.some((s) => s.truncated_fields?.includes("content"));
    const fullPath = path3.join(path3.dirname(transcriptPath), "transcript_full.jsonl");
    const fullByIdx = /* @__PURE__ */ new Map();
    if (needFull && fs3.existsSync(fullPath)) {
      for (const s of parseJsonl(fullPath)) {
        if (typeof s.content === "string") fullByIdx.set(s.step_index, s.content);
      }
    }
    const contentOf = (s) => fullByIdx.get(s.step_index) ?? s.content ?? "";
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      lastStepIndex = Math.max(lastStepIndex, step.step_index);
      stats.syncedSteps++;
      if (step.type === "USER_INPUT") {
        const text = stripUserEnvelope(contentOf(step));
        if (text) {
          const userMsg = {
            role: "user",
            content: text,
            timestamp: step.created_at ? Date.parse(step.created_at) : Date.now()
          };
          messages.push(userMsg);
        }
        continue;
      }
      if (step.type !== "PLANNER_RESPONSE") continue;
      const toolSteps = [];
      while (i + 1 < steps.length && steps[i + 1].type !== "USER_INPUT" && steps[i + 1].type !== "PLANNER_RESPONSE") {
        i++;
        const next = steps[i];
        lastStepIndex = Math.max(lastStepIndex, next.step_index);
        stats.syncedSteps++;
        if (!BOOKKEEPING_TYPES.has(next.type ?? "")) toolSteps.push(next);
      }
      const ts = step.created_at ? Date.parse(step.created_at) : Date.now();
      const assistantTextParts = [];
      const mainText = contentOf(step).trim();
      if (mainText) assistantTextParts.push(mainText);
      const toolCalls = [];
      const toolResults = [];
      const calls = step.tool_calls ?? [];
      for (let j = 0; j < calls.length; j++) {
        const tc = calls[j];
        const args = tc.args ?? tc.arguments ?? {};
        const resStep = toolSteps[j];
        const resText = resStep ? contentOf(resStep) : "";
        if (isEchoCall(tc.name, args)) {
          stats.skippedEchoCalls++;
          continue;
        }
        const mapped = mapToolCall(tc.name, args);
        if (mapped) {
          const id = `ag_${step.step_index}_${j}`;
          toolCalls.push({ type: "toolCall", id, name: mapped.name, arguments: mapped.arguments });
          toolResults.push({
            role: "toolResult",
            toolCallId: id,
            toolName: mapped.name,
            content: [{ type: "text", text: clipOutput(resText || "(no output)") }],
            isError: Boolean(resStep?.error),
            timestamp: resStep?.created_at ? Date.parse(resStep.created_at) : ts + 1
          });
          stats.mappedToolCalls++;
        } else {
          const brief = Object.entries(args).slice(0, 3).map(([k, v]) => `${k}=${JSON.stringify(v).slice(0, 80)}`).join(", ");
          assistantTextParts.push(`[External tool ${tc.name}(${brief}) => ${clipOutput(resText, 1200)}]`);
          stats.externalNotes++;
        }
      }
      if (assistantTextParts.length === 0 && toolCalls.length === 0) continue;
      const assistantContent = [];
      if (assistantTextParts.length > 0) {
        assistantContent.push({ type: "text", text: assistantTextParts.join("\n\n") });
      }
      assistantContent.push(...toolCalls);
      const assistantMsg = {
        role: "assistant",
        content: assistantContent,
        api: "google-generative-ai",
        provider: "antigravity",
        model: fallbackModel || "gemini",
        usage: ZERO_USAGE,
        stopReason: toolCalls.length > 0 ? "toolUse" : "stop",
        timestamp: ts
      };
      messages.push(assistantMsg, ...toolResults);
    }
  }
  if (artifactDirectoryPath && fs3.existsSync(artifactDirectoryPath)) {
    const artifactUpdates = [];
    for (const file of fs3.readdirSync(artifactDirectoryPath)) {
      if (!file.endsWith(".md")) continue;
      const full = path3.join(artifactDirectoryPath, file);
      const stat = fs3.statSync(full);
      if (!stat.isFile()) continue;
      const sig = `${stat.size}:${Math.trunc(stat.mtimeMs)}`;
      if (artifactHashes[file] === sig) continue;
      artifactHashes[file] = sig;
      artifactUpdates.push(`### ${file}
${clipOutput(fs3.readFileSync(full, "utf8"), 6e3)}`);
      stats.syncedArtifacts++;
    }
    if (artifactUpdates.length > 0) {
      messages.push({
        role: "user",
        content: `[Synced Antigravity plan/artifacts]

${artifactUpdates.join("\n\n")}`,
        timestamp: Date.now()
      });
    }
  }
  return { messages, lastStepIndex, artifactHashes, stats };
}

// src/session-hub.ts
var DEFAULT_TOOLS = ["read", "bash", "edit", "write", "grep", "find", "ls"];
function safeId(id) {
  return id.replace(/[^a-zA-Z0-9._-]/g, "_");
}
function summarize(value, max = 240) {
  const str = typeof value === "string" ? value : JSON.stringify(value ?? "");
  return str.length <= max ? str : `${str.slice(0, max)}...`;
}
function summarizeMessage(m) {
  if ("content" in m) return summarize(m.content, 300);
  if ("summary" in m) return summarize(m.summary, 300);
  return summarize(m, 300);
}
function readSyncCursor(sm) {
  let cursor = { lastSyncedStepIndex: -1, artifactHashes: {} };
  for (const entry of sm.getBranch()) {
    if (entry.type === "custom" && entry.customType === "pi-partner-sync" && entry.data) {
      cursor = entry.data;
    }
  }
  return cursor;
}
function collectModifiedFiles(cwd, touchedByPi) {
  const files = new Set(touchedByPi);
  if (fs4.existsSync(path4.join(cwd, ".git"))) {
    const out = execFileSync("git", ["status", "--short"], { cwd, encoding: "utf8" });
    for (const line of out.split("\n")) {
      const trimmed = line.trim();
      if (trimmed) files.add(trimmed);
    }
  }
  return [...files];
}
var SessionHub = class {
  paths = getIsolatedPaths();
  runtimePromise;
  managed = /* @__PURE__ */ new Map();
  runs = /* @__PURE__ */ new Map();
  latestRunByConv = /* @__PURE__ */ new Map();
  getModelRuntime() {
    this.runtimePromise ??= createIsolatedModelRuntime(this.paths);
    return this.runtimePromise;
  }
  resolveConversationId(conversationId) {
    if (conversationId) return conversationId;
    return readBridgeContext()?.conversationId ?? "default";
  }
  sessionFileFor(cid) {
    return path4.join(this.paths.sessionsDir, `${safeId(cid)}.jsonl`);
  }
  async resolveModel(provider, modelId) {
    if (!provider && !modelId) return void 0;
    const mr = await this.getModelRuntime();
    if (provider && modelId) {
      const m = mr.getModel(provider, modelId);
      if (!m) throw new Error(`Model not found: ${provider}/${modelId}`);
      return m;
    }
    const target = modelId;
    const available = await mr.getAvailable();
    const found = available.find((m) => m.id === target || `${m.provider}/${m.id}` === target);
    if (!found) throw new Error(`Available model not found matching: ${target}`);
    return found;
  }
  async syncAndOpen(opts) {
    const cid = this.resolveConversationId(opts.conversationId);
    const bridge = readBridgeContext(cid === "default" ? void 0 : cid) ?? readBridgeContext();
    const cwd = opts.cwd || bridge?.cwd || process.cwd();
    const tools = opts.tools ?? DEFAULT_TOOLS;
    const toolsKey = tools.join(",");
    const existing = this.managed.get(cid);
    if (existing?.session.isStreaming) {
      throw new Error(`Pi Partner already has an active run for conversation ${cid}. Use steer, status, or abort.`);
    }
    const sm = existing ? existing.session.sessionManager : SessionManager.open(this.sessionFileFor(cid), this.paths.sessionsDir, cwd);
    const cursor = readSyncCursor(sm);
    const delta = translateTranscriptDelta({
      transcriptPath: bridge?.transcriptPath,
      artifactDirectoryPath: bridge?.artifactDirectoryPath,
      afterStepIndex: cursor.lastSyncedStepIndex,
      prevArtifactHashes: cursor.artifactHashes,
      fallbackModel: bridge?.modelName
    });
    if (delta.messages.length > 0 || delta.lastStepIndex > cursor.lastSyncedStepIndex) {
      if (existing) {
        existing.session.dispose();
        this.managed.delete(cid);
      }
      for (const msg of delta.messages) {
        sm.appendMessage(msg);
      }
      sm.appendCustomEntry("pi-partner-sync", {
        lastSyncedStepIndex: delta.lastStepIndex,
        artifactHashes: delta.artifactHashes
      });
    }
    const requestedModel = await this.resolveModel(opts.provider, opts.model);
    const current = this.managed.get(cid);
    if (current && current.cwd === cwd && current.toolsKey === toolsKey) {
      if (requestedModel) await current.session.setModel(requestedModel);
      if (opts.thinkingLevel) current.session.setThinkingLevel(opts.thinkingLevel);
      return { cid, cwd, session: current.session, delta };
    }
    if (current) {
      current.session.dispose();
      this.managed.delete(cid);
    }
    const modelRuntime = await this.getModelRuntime();
    const settingsManager = createIsolatedSettingsManager(cwd, this.paths);
    const resourceLoader = await createIsolatedResourceLoader(cwd, this.paths.agentDir);
    const { session } = await createAgentSession({
      cwd,
      agentDir: this.paths.agentDir,
      modelRuntime,
      model: requestedModel,
      thinkingLevel: opts.thinkingLevel,
      tools,
      resourceLoader,
      sessionManager: sm,
      settingsManager
    });
    if (!session.model) {
      session.dispose();
      throw new Error("No authenticated Pi model available. Configure a model/key in ~/.pi/agent/models.json or auth.json.");
    }
    this.managed.set(cid, { session, cwd, toolsKey });
    return { cid, cwd, session, delta };
  }
  async execute(params) {
    const { cid, cwd, session, delta } = await this.syncAndOpen(params);
    const runId = randomUUID().slice(0, 8);
    const logPath = path4.join(this.paths.logsDir, `${runId}.log`);
    const touchedByPi = /* @__PURE__ */ new Set();
    const run = {
      runId,
      conversationId: cid,
      status: "running",
      task: params.task,
      model: session.model ? `${session.model.provider}/${session.model.id}` : void 0,
      thinkingLevel: session.thinkingLevel,
      startedAt: (/* @__PURE__ */ new Date()).toISOString(),
      syncedSteps: delta.stats.syncedSteps,
      translatedMessages: delta.messages.length,
      toolTrace: [],
      outputText: "",
      modifiedFiles: [],
      logPath
    };
    this.runs.set(runId, run);
    this.latestRunByConv.set(cid, run);
    const logStream = fs4.createWriteStream(logPath, { flags: "a" });
    const log = (line) => logStream.write(`[${(/* @__PURE__ */ new Date()).toISOString()}] ${line}
`);
    log(`RUN ${runId} cid=${cid} cwd=${cwd} model=${run.model} syncedSteps=${run.syncedSteps}`);
    let assistantAborted = false;
    const unsub = session.subscribe((event) => {
      if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
        run.outputText += event.assistantMessageEvent.delta;
      } else if (event.type === "tool_execution_start") {
        const args = event.args ?? {};
        if ((event.toolName === "edit" || event.toolName === "write") && typeof args.path === "string") {
          touchedByPi.add(args.path);
        }
        const preview = summarize(args);
        run.toolTrace.push({
          id: event.toolCallId,
          name: event.toolName,
          argsPreview: preview,
          status: "running",
          startedAt: (/* @__PURE__ */ new Date()).toISOString()
        });
        log(`TOOL_START ${event.toolName} ${preview}`);
      } else if (event.type === "tool_execution_end") {
        const item = run.toolTrace.find((t) => t.id === event.toolCallId);
        const resPreview = summarize(event.result, 400);
        if (item) {
          item.status = event.isError ? "error" : "done";
          item.resultPreview = resPreview;
          item.endedAt = (/* @__PURE__ */ new Date()).toISOString();
        }
        log(`TOOL_END ${event.toolName} error=${event.isError} ${resPreview}`);
      } else if (event.type === "message_end" && event.message.role === "assistant") {
        const msg = event.message;
        run.usage = {
          input: (run.usage?.input ?? 0) + msg.usage.input,
          output: (run.usage?.output ?? 0) + msg.usage.output,
          cacheRead: (run.usage?.cacheRead ?? 0) + msg.usage.cacheRead,
          cacheWrite: (run.usage?.cacheWrite ?? 0) + msg.usage.cacheWrite,
          totalTokens: (run.usage?.totalTokens ?? 0) + msg.usage.totalTokens
        };
        if (msg.stopReason === "aborted") assistantAborted = true;
        if (msg.stopReason === "error" && msg.errorMessage) run.error = msg.errorMessage;
      }
    });
    const runPromise = (async () => {
      try {
        await session.prompt(params.task, { expandPromptTemplates: false });
        run.outputText = session.getLastAssistantText() || run.outputText;
        run.modifiedFiles = collectModifiedFiles(cwd, touchedByPi);
        if (run.status === "running") {
          run.status = assistantAborted ? "aborted" : run.error ? "failed" : "completed";
        }
        log(`DONE status=${run.status}
${run.outputText}`);
      } catch (err) {
        run.status = run.status === "aborted" ? "aborted" : "failed";
        run.error = err instanceof Error ? err.message : String(err);
        log(`ERROR ${run.error}`);
      } finally {
        run.endedAt = (/* @__PURE__ */ new Date()).toISOString();
        unsub();
        logStream.end();
      }
    })();
    if (params.mode === "async") return structuredClone(run);
    const waitMs = Math.max(1, params.waitSeconds ?? 240) * 1e3;
    await Promise.race([runPromise, new Promise((resolve) => setTimeout(resolve, waitMs))]);
    return structuredClone(run);
  }
  getStatus(conversationId, runId) {
    if (runId) {
      const r2 = this.runs.get(runId);
      return r2 ? structuredClone(r2) : void 0;
    }
    const cid = this.resolveConversationId(conversationId);
    const r = this.latestRunByConv.get(cid);
    return r ? structuredClone(r) : void 0;
  }
  async steer(conversationId, message, delivery) {
    const cid = this.resolveConversationId(conversationId);
    const entry = this.managed.get(cid);
    if (!entry) throw new Error(`No active Pi session for conversation ${cid}`);
    if (delivery === "followUp") {
      await entry.session.followUp(message);
    } else {
      await entry.session.steer(message);
    }
    return { conversationId: cid, delivery, isStreaming: entry.session.isStreaming };
  }
  async abort(conversationId) {
    const cid = this.resolveConversationId(conversationId);
    const active = this.latestRunByConv.get(cid);
    if (active && active.status === "running") active.status = "aborted";
    const entry = this.managed.get(cid);
    if (!entry) return { conversationId: cid, aborted: false };
    await entry.session.abort();
    return { conversationId: cid, aborted: true };
  }
  listSessions() {
    const bridgeMap = new Map(listBridgeContexts().map((b) => [b.conversationId, b]));
    const ids = /* @__PURE__ */ new Set([...bridgeMap.keys(), ...this.managed.keys()]);
    if (fs4.existsSync(this.paths.sessionsDir)) {
      for (const f of fs4.readdirSync(this.paths.sessionsDir)) {
        if (f.endsWith(".jsonl")) ids.add(f.slice(0, -6));
      }
    }
    const out = [];
    for (const cid of ids) {
      const file = this.sessionFileFor(cid);
      const active = this.managed.get(cid);
      const bridge = bridgeMap.get(cid);
      let lastSyncedStepIndex = -1;
      let model = active?.session.model ? `${active.session.model.provider}/${active.session.model.id}` : void 0;
      let thinkingLevel = active?.session.thinkingLevel;
      if (fs4.existsSync(file)) {
        const sm = active?.session.sessionManager ?? SessionManager.open(file, this.paths.sessionsDir, bridge?.cwd || process.cwd());
        lastSyncedStepIndex = readSyncCursor(sm).lastSyncedStepIndex;
        const ctx = sm.buildSessionContext();
        if (!model && ctx.model) model = `${ctx.model.provider}/${ctx.model.modelId}`;
        thinkingLevel ??= ctx.thinkingLevel;
      }
      out.push({
        conversationId: cid,
        cwd: active?.cwd || bridge?.cwd || process.cwd(),
        sessionFile: file,
        model,
        thinkingLevel,
        lastSyncedStepIndex,
        lastRunStatus: this.latestRunByConv.get(cid)?.status,
        updatedAt: bridge?.updatedAt || (/* @__PURE__ */ new Date()).toISOString()
      });
    }
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  inspectSync(conversationId) {
    const cid = this.resolveConversationId(conversationId);
    const bridge = readBridgeContext(cid === "default" ? void 0 : cid) ?? readBridgeContext();
    const file = this.sessionFileFor(cid);
    const active = this.managed.get(cid);
    const sm = active ? active.session.sessionManager : fs4.existsSync(file) ? SessionManager.open(file, this.paths.sessionsDir, bridge?.cwd || process.cwd()) : void 0;
    const cursor = sm ? readSyncCursor(sm) : { lastSyncedStepIndex: -1, artifactHashes: {} };
    const pendingDelta = translateTranscriptDelta({
      transcriptPath: bridge?.transcriptPath,
      artifactDirectoryPath: bridge?.artifactDirectoryPath,
      afterStepIndex: cursor.lastSyncedStepIndex,
      prevArtifactHashes: cursor.artifactHashes,
      fallbackModel: bridge?.modelName
    });
    const persistedMessages = sm ? sm.buildSessionContext().messages : [];
    return {
      conversationId: cid,
      bridge,
      cursor,
      persistedMessageCount: persistedMessages.length,
      persistedPreview: persistedMessages.slice(-8).map((m) => ({
        role: m.role,
        summary: summarizeMessage(m)
      })),
      pendingDeltaStats: pendingDelta.stats,
      pendingPreview: pendingDelta.messages.map((m) => ({
        role: m.role,
        summary: summarizeMessage(m)
      }))
    };
  }
  async compact(conversationId) {
    const { cid, session } = await this.syncAndOpen({ conversationId });
    const result = await session.compact();
    return { conversationId: cid, tokensBefore: result.tokensBefore, summary: result.summary };
  }
  reset(conversationId) {
    const cid = this.resolveConversationId(conversationId);
    const active = this.managed.get(cid);
    if (active) {
      active.session.dispose();
      this.managed.delete(cid);
    }
    const file = this.sessionFileFor(cid);
    if (fs4.existsSync(file)) fs4.unlinkSync(file);
    this.latestRunByConv.delete(cid);
    return { conversationId: cid, reset: true };
  }
  async listModels() {
    const mr = await this.getModelRuntime();
    const avail = await mr.getAvailable();
    return avail.map((m) => ({
      provider: m.provider,
      id: m.id,
      name: m.name,
      reasoning: m.reasoning,
      contextWindow: m.contextWindow
    }));
  }
  async setModel(conversationId, provider, modelId, thinkingLevel) {
    const { cid, session } = await this.syncAndOpen({ conversationId, provider, model: modelId, thinkingLevel });
    return {
      conversationId: cid,
      model: session.model ? `${session.model.provider}/${session.model.id}` : void 0,
      thinkingLevel: session.thinkingLevel
    };
  }
  hasActiveRuns() {
    for (const run of this.runs.values()) {
      if (run.status === "running") return true;
    }
    for (const entry of this.managed.values()) {
      if (entry.session.isStreaming) return true;
    }
    return false;
  }
  disposeAll() {
    for (const entry of this.managed.values()) {
      entry.session.dispose();
    }
    this.managed.clear();
  }
};

// src/updater.ts
import { execFileSync as execFileSync2 } from "node:child_process";
import crypto from "node:crypto";
import fs5 from "node:fs";
import path5 from "node:path";
var DEFAULT_REPO = "hjd-hitsz/pi_partner";
var DEFAULT_API_BASE = "https://api.github.com";
var CACHE_TTL_MS = 5 * 60 * 1e3;
var FETCH_TIMEOUT_MS = 15e3;
var DOWNLOAD_TIMEOUT_MS = 6e4;
var MAX_ARCHIVE_BYTES = 200 * 1024 * 1024;
var MAX_SHA256_BYTES = 1024 * 1024;
var MAX_REDIRECTS = 5;
var REQUIRED_PLUGIN_FILES = [
  "plugin.json",
  "mcp_config.json",
  "hooks.json",
  "dist/mcp-server.mjs",
  "dist/ui/dashboard.html",
  "dist/ui/run-card.html",
  "scripts/hook-bridge.mjs"
];
var cachedEntry;
var installInProgress = false;
function getPluginRoot() {
  return path5.resolve(
    process.env.PI_PARTNER_PLUGIN_ROOT || process.env.PLUGIN_ROOT || path5.resolve(import.meta.dirname, "..")
  );
}
function readPluginManifest(pluginRoot = getPluginRoot()) {
  const manifestPath = path5.join(pluginRoot, "plugin.json");
  try {
    const raw = JSON.parse(fs5.readFileSync(manifestPath, "utf8"));
    const repo = typeof raw.repository === "string" ? raw.repository : raw.repository && typeof raw.repository === "object" && "url" in raw.repository && typeof raw.repository.url === "string" ? raw.repository.url : void 0;
    return {
      name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : "pi-partner",
      version: typeof raw.version === "string" && raw.version.trim() ? raw.version.trim() : "0.0.0",
      repository: repo
    };
  } catch {
    return { name: "pi-partner", version: "0.0.0" };
  }
}
var RUNNING_VERSION = readPluginManifest().version;
function getRunningVersion() {
  return RUNNING_VERSION;
}
function parseGitHubRepo(repository) {
  const override = process.env.PI_PARTNER_UPDATE_REPO?.trim();
  if (override) {
    const normalized = override.replace(/^https?:\/\/github\.com\//i, "").replace(/\.git$/i, "").replace(/\/+$/, "");
    if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(normalized)) {
      return normalized;
    }
  }
  if (repository) {
    const cleaned = repository.trim().replace(/^git\+/i, "").replace(/\.git$/i, "").replace(/\/+$/, "");
    const urlMatch = cleaned.match(/^https?:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)(?:\/.*)?$/i);
    if (urlMatch) return urlMatch[1];
    if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(cleaned)) return cleaned;
  }
  return DEFAULT_REPO;
}
function parseSemver(raw) {
  const cleaned = raw.trim().replace(/^v/i, "").split("+")[0] ?? "";
  const dashIdx = cleaned.indexOf("-");
  const coreStr = dashIdx === -1 ? cleaned : cleaned.slice(0, dashIdx);
  const preStr = dashIdx === -1 ? "" : cleaned.slice(dashIdx + 1);
  const parts = coreStr.split(".").map((p) => {
    const n = Number.parseInt(p, 10);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  });
  return {
    major: parts[0] ?? 0,
    minor: parts[1] ?? 0,
    patch: parts[2] ?? 0,
    prerelease: preStr ? preStr.split(".") : []
  };
}
function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  for (const key of ["major", "minor", "patch"]) {
    if (pa[key] !== pb[key]) return pa[key] > pb[key] ? 1 : -1;
  }
  if (pa.prerelease.length === 0 && pb.prerelease.length === 0) return 0;
  if (pa.prerelease.length === 0) return 1;
  if (pb.prerelease.length === 0) return -1;
  const len = Math.max(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < len; i++) {
    const ia = pa.prerelease[i];
    const ib = pb.prerelease[i];
    if (ia === void 0) return -1;
    if (ib === void 0) return 1;
    if (ia === ib) continue;
    const numA = /^\d+$/.test(ia);
    const numB = /^\d+$/.test(ib);
    if (numA && numB) {
      const na = Number.parseInt(ia, 10);
      const nb = Number.parseInt(ib, 10);
      if (na !== nb) return na > nb ? 1 : -1;
    } else if (numA !== numB) {
      return numA ? -1 : 1;
    } else {
      return ia > ib ? 1 : -1;
    }
  }
  return 0;
}
function getAgyBin() {
  return process.env.PI_PARTNER_AGY_BIN || "agy";
}
function hasAgyCli() {
  if (process.env.PI_PARTNER_DISABLE_AGY_CLI === "1") return false;
  try {
    execFileSync2(getAgyBin(), ["--version"], { stdio: "ignore", timeout: 5e3 });
    return true;
  } catch {
    return false;
  }
}
function detectInstallEligibility(pluginRoot) {
  if (fs5.existsSync(path5.join(pluginRoot, ".git"))) {
    return {
      installKind: "dev-repo",
      canAutoInstall: false,
      cannotInstallReason: "Running from a Git repository checkout (.git detected). Update via git pull && npm run build && agy plugin install ."
    };
  }
  const normalized = path5.resolve(pluginRoot).replace(/\\/g, "/");
  const inStandardPluginsDir = normalized.includes("/.gemini/config/plugins/") || normalized.includes("/.agents/plugins/") || normalized.includes("/.agent/plugins/") || normalized.includes("/_agents/plugins/") || normalized.includes("/_agent/plugins/");
  if (Boolean(process.env.PLUGIN_ROOT || process.env.PI_PARTNER_PLUGIN_ROOT) || inStandardPluginsDir) {
    return { installKind: "installed-plugin", canAutoInstall: true };
  }
  if (hasAgyCli()) {
    return { installKind: "unknown", canAutoInstall: true };
  }
  return {
    installKind: "unknown",
    canAutoInstall: false,
    cannotInstallReason: "Not running from an Antigravity plugins directory and agy CLI was not found on PATH."
  };
}
function assertAllowedDownloadUrl(rawUrl, repo, stage = "initial") {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid download URL: ${rawUrl}`);
  }
  const customApiBase = process.env.PI_PARTNER_UPDATE_API_BASE?.trim();
  if (customApiBase) {
    const apiOrigin = new URL(customApiBase).origin;
    if (parsed.origin === apiOrigin) return parsed;
    throw new Error(`Refusing download from untrusted origin: ${parsed.origin}`);
  }
  if (parsed.protocol !== "https:") {
    throw new Error(`Refusing non-HTTPS download URL: ${parsed.toString()}`);
  }
  if (stage === "initial") {
    if (parsed.hostname !== "github.com" || !parsed.pathname.startsWith(`/${repo}/releases/download/`)) {
      throw new Error(`Refusing untrusted release asset URL: ${parsed.toString()}`);
    }
    return parsed;
  }
  const allowedRedirectHosts = /* @__PURE__ */ new Set([
    "github.com",
    "objects.githubusercontent.com",
    "release-assets.githubusercontent.com"
  ]);
  if (!allowedRedirectHosts.has(parsed.hostname)) {
    throw new Error(`Refusing redirected download from untrusted host: ${parsed.hostname}`);
  }
  return parsed;
}
function parseSha256Sums(content, assetName) {
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const match = trimmed.match(/^([0-9a-fA-F]{64})\s+[* ]?(.+)$/);
    if (!match) continue;
    const digest = match[1].toLowerCase();
    const target = match[2].trim().replace(/\\/g, "/");
    if (path5.posix.basename(target) === assetName) {
      return digest;
    }
  }
  return void 0;
}
function selectReleaseAssets(assets = []) {
  const strictArchive = assets.find((a) => /^pi-partner-v?[\d.]+(?:-[\w.-]+)?\.tar\.gz$/.test(a.name));
  const fallbackArchive = strictArchive ?? assets.find((a) => /^pi-partner.*\.tar\.gz$/i.test(a.name));
  const sha256 = assets.find((a) => a.name.toLowerCase() === "sha256sums.txt");
  return { archive: fallbackArchive, sha256 };
}
function getApiBase() {
  return (process.env.PI_PARTNER_UPDATE_API_BASE || DEFAULT_API_BASE).replace(/\/+$/, "");
}
async function fetchWithAllowedRedirects(initialUrl, repo, userAgent, maxBytes) {
  let currentUrl = assertAllowedDownloadUrl(initialUrl, repo, "initial").toString();
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await fetch(currentUrl, {
      redirect: "manual",
      headers: { "User-Agent": userAgent },
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)
    });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      if (!location) throw new Error(`Redirect response (${res.status}) missing Location header.`);
      const nextUrl = new URL(location, currentUrl).toString();
      currentUrl = assertAllowedDownloadUrl(nextUrl, repo, "redirect").toString();
      continue;
    }
    if (!res.ok) {
      throw new Error(`Download failed with HTTP ${res.status} (${res.statusText || "error"})`);
    }
    if (res.url) {
      assertAllowedDownloadUrl(res.url, repo, hop === 0 ? "initial" : "redirect");
    }
    const clHeader = res.headers.get("content-length");
    if (clHeader) {
      const declared = Number.parseInt(clHeader, 10);
      if (Number.isFinite(declared) && declared > maxBytes) {
        throw new Error(`Download exceeds maximum allowed size (${declared} > ${maxBytes} bytes).`);
      }
    }
    if (!res.body) {
      return Buffer.alloc(0);
    }
    const chunks = [];
    let total = 0;
    const reader = res.body.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel();
          throw new Error(`Download exceeded maximum allowed size (${maxBytes} bytes).`);
        }
        chunks.push(Buffer.from(value));
      }
    } finally {
      reader.releaseLock();
    }
    return Buffer.concat(chunks);
  }
  throw new Error(`Exceeded maximum redirects (${MAX_REDIRECTS}) while downloading release asset.`);
}
async function checkForUpdate(opts) {
  const pluginRoot = getPluginRoot();
  const manifest = readPluginManifest(pluginRoot);
  const runningVersion = opts?.runningVersion ?? RUNNING_VERSION;
  const onDiskVersion = manifest.version;
  const pendingRestartVersion = compareSemver(onDiskVersion, runningVersion) > 0 ? onDiskVersion : void 0;
  const effectiveCurrent = pendingRestartVersion ?? runningVersion;
  const repo = parseGitHubRepo(manifest.repository);
  const apiBase = getApiBase();
  const eligibility = detectInstallEligibility(pluginRoot);
  const cacheKey = `${pluginRoot}|${repo}|${apiBase}`;
  if (!opts?.force && cachedEntry && cachedEntry.key === cacheKey && cachedEntry.expiresAt > Date.now()) {
    const d = cachedEntry.data;
    const hasUpdate = Boolean(d.latestVersion && compareSemver(d.latestVersion, effectiveCurrent) > 0);
    return {
      currentVersion: runningVersion,
      onDiskVersion,
      pendingRestartVersion,
      latestVersion: d.latestVersion,
      hasUpdate,
      repo,
      pluginRoot,
      ...eligibility,
      releaseTag: d.releaseTag,
      releaseName: d.releaseName,
      releaseNotes: d.releaseNotes,
      releaseUrl: d.releaseUrl,
      publishedAt: d.publishedAt,
      assetName: d.assetName,
      assetUrl: d.assetUrl,
      assetSize: d.assetSize,
      sha256Url: d.sha256Url,
      checkedAt: d.checkedAt,
      cached: true
    };
  }
  const checkedAt = (/* @__PURE__ */ new Date()).toISOString();
  const endpoint = `${apiBase}/repos/${repo}/releases/latest`;
  try {
    const res = await fetch(endpoint, {
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": `pi-partner/${runningVersion}`
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
    });
    if (res.status === 404) {
      cachedEntry = {
        key: cacheKey,
        expiresAt: Date.now() + CACHE_TTL_MS,
        data: { checkedAt }
      };
      return {
        currentVersion: runningVersion,
        onDiskVersion,
        pendingRestartVersion,
        hasUpdate: false,
        repo,
        pluginRoot,
        ...eligibility,
        checkedAt,
        cached: false
      };
    }
    if (!res.ok) {
      const rateHint = res.status === 403 && res.headers.get("x-ratelimit-remaining") === "0" ? "GitHub API rate limit exceeded. Try again later." : `GitHub API returned HTTP ${res.status}.`;
      return {
        currentVersion: runningVersion,
        onDiskVersion,
        pendingRestartVersion,
        hasUpdate: false,
        repo,
        pluginRoot,
        ...eligibility,
        checkedAt,
        cached: false,
        error: rateHint
      };
    }
    const payload = await res.json();
    const releaseTag = typeof payload.tag_name === "string" ? payload.tag_name.trim() : void 0;
    const latestVersion = releaseTag ? releaseTag.replace(/^v/i, "") : void 0;
    const { archive, sha256 } = selectReleaseAssets(payload.assets);
    const hasUpdate = Boolean(latestVersion && compareSemver(latestVersion, effectiveCurrent) > 0);
    const releaseNotes = typeof payload.body === "string" && payload.body.trim() ? payload.body.trim() : void 0;
    cachedEntry = {
      key: cacheKey,
      expiresAt: Date.now() + CACHE_TTL_MS,
      data: {
        latestVersion,
        releaseTag,
        releaseName: typeof payload.name === "string" ? payload.name : void 0,
        releaseNotes,
        releaseUrl: typeof payload.html_url === "string" ? payload.html_url : void 0,
        publishedAt: typeof payload.published_at === "string" ? payload.published_at : void 0,
        assetName: archive?.name,
        assetUrl: archive?.browser_download_url,
        assetSize: archive?.size,
        sha256Url: sha256?.browser_download_url,
        checkedAt
      }
    };
    return {
      currentVersion: runningVersion,
      onDiskVersion,
      pendingRestartVersion,
      latestVersion,
      hasUpdate,
      repo,
      pluginRoot,
      ...eligibility,
      releaseTag,
      releaseName: cachedEntry.data.releaseName,
      releaseNotes,
      releaseUrl: cachedEntry.data.releaseUrl,
      publishedAt: cachedEntry.data.publishedAt,
      assetName: archive?.name,
      assetUrl: archive?.browser_download_url,
      assetSize: archive?.size,
      sha256Url: sha256?.browser_download_url,
      checkedAt,
      cached: false
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      currentVersion: runningVersion,
      onDiskVersion,
      pendingRestartVersion,
      hasUpdate: false,
      repo,
      pluginRoot,
      ...eligibility,
      checkedAt,
      cached: false,
      error: `Update check failed: ${msg}`
    };
  }
}
function assertNoUnsafeFiles(dir) {
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop();
    for (const entry of fs5.readdirSync(current)) {
      const full = path5.join(current, entry);
      const stat = fs5.lstatSync(full);
      if (stat.isSymbolicLink()) {
        throw new Error(`Refusing archive containing symbolic link: ${path5.relative(dir, full)}`);
      }
      if (stat.isFIFO() || stat.isCharacterDevice() || stat.isBlockDevice() || stat.isSocket()) {
        throw new Error(`Refusing archive containing special file: ${path5.relative(dir, full)}`);
      }
      if (stat.isDirectory()) {
        stack.push(full);
      }
    }
  }
}
function resolveExtractedPluginDir(extractDir) {
  if (fs5.existsSync(path5.join(extractDir, "plugin.json"))) {
    return extractDir;
  }
  const entries = fs5.readdirSync(extractDir).filter((name) => !name.startsWith("._"));
  if (entries.length === 1) {
    const candidate = path5.join(extractDir, entries[0]);
    if (fs5.lstatSync(candidate).isDirectory() && fs5.existsSync(path5.join(candidate, "plugin.json"))) {
      return candidate;
    }
  }
  throw new Error("Invalid release archive: missing top-level plugin directory with plugin.json.");
}
function validateExtractedBundle(pluginDir) {
  assertNoUnsafeFiles(pluginDir);
  const manifest = readPluginManifest(pluginDir);
  if (manifest.name !== "pi-partner" || !manifest.version || manifest.version === "0.0.0") {
    throw new Error(`Invalid extracted plugin.json manifest (name=${manifest.name}, version=${manifest.version}).`);
  }
  for (const rel of REQUIRED_PLUGIN_FILES) {
    const full = path5.join(pluginDir, rel);
    if (!fs5.existsSync(full) || !fs5.lstatSync(full).isFile()) {
      throw new Error(`Invalid release archive: missing required file ${rel}`);
    }
  }
  if (process.platform !== "win32") {
    fs5.chmodSync(path5.join(pluginDir, "dist", "mcp-server.mjs"), 493);
    fs5.chmodSync(path5.join(pluginDir, "scripts", "hook-bridge.mjs"), 493);
  }
  return manifest;
}
function assertSafeTarListing(archivePath) {
  const listing = execFileSync2("tar", ["-tzf", archivePath], {
    encoding: "utf8",
    timeout: 3e4,
    maxBuffer: 50 * 1024 * 1024
  });
  for (const line of listing.split(/\r?\n/)) {
    const entry = line.trim();
    if (!entry) continue;
    const norm = entry.replace(/\\/g, "/");
    if (norm.startsWith("/")) {
      throw new Error(`Refusing archive with absolute path entry: ${entry}`);
    }
    if (norm.split("/").includes("..")) {
      throw new Error(`Refusing archive with path traversal entry: ${entry}`);
    }
    if (/^[A-Za-z]:/.test(norm)) {
      throw new Error(`Refusing archive with drive-prefixed path entry: ${entry}`);
    }
  }
}
async function installUpdate(opts) {
  if (installInProgress) {
    throw new Error("An upgrade is already in progress.");
  }
  installInProgress = true;
  try {
    if (opts?.hasActiveRuns?.()) {
      throw new Error("Cannot upgrade while a Pi Partner task is running. Wait for it to finish or abort it first.");
    }
    const check = await checkForUpdate({ force: true, runningVersion: opts?.runningVersion });
    if (check.error) {
      throw new Error(check.error);
    }
    if (!check.canAutoInstall) {
      throw new Error(check.cannotInstallReason || "Automatic upgrade is not available for this installation.");
    }
    if (!check.hasUpdate && !opts?.force) {
      throw new Error(`Pi Partner is already up to date (v${check.onDiskVersion}).`);
    }
    if (!check.assetUrl || !check.assetName) {
      throw new Error("Latest release does not provide a Pi Partner .tar.gz archive asset.");
    }
    if (!check.sha256Url) {
      throw new Error("Latest release is missing SHA256SUMS.txt; refusing unverified upgrade.");
    }
    const userAgent = `pi-partner/${check.currentVersion}`;
    const stagingDir = path5.join(
      getDataDir(),
      "updates",
      "staging",
      `${Date.now()}-${process.pid}-${crypto.randomUUID().slice(0, 8)}`
    );
    fs5.mkdirSync(stagingDir, { recursive: true });
    try {
      const sumsBuf = await fetchWithAllowedRedirects(check.sha256Url, check.repo, userAgent, MAX_SHA256_BYTES);
      const expectedSha256 = parseSha256Sums(sumsBuf.toString("utf8"), check.assetName);
      if (!expectedSha256) {
        throw new Error(`SHA256SUMS.txt does not contain an entry for ${check.assetName}.`);
      }
      const archiveBuf = await fetchWithAllowedRedirects(check.assetUrl, check.repo, userAgent, MAX_ARCHIVE_BYTES);
      const actualSha256 = crypto.createHash("sha256").update(archiveBuf).digest("hex");
      if (!crypto.timingSafeEqual(Buffer.from(actualSha256, "hex"), Buffer.from(expectedSha256, "hex"))) {
        throw new Error(`SHA-256 checksum mismatch for ${check.assetName}.`);
      }
      const archivePath = path5.join(stagingDir, path5.basename(check.assetName));
      fs5.writeFileSync(archivePath, archiveBuf);
      assertSafeTarListing(archivePath);
      const extractDir = path5.join(stagingDir, "extracted");
      fs5.mkdirSync(extractDir, { recursive: true });
      execFileSync2("tar", ["-xzf", archivePath, "-C", extractDir], {
        timeout: 6e4,
        maxBuffer: 20 * 1024 * 1024
      });
      const extractedPluginDir = resolveExtractedPluginDir(extractDir);
      const installedManifest = validateExtractedBundle(extractedPluginDir);
      let method;
      if (hasAgyCli()) {
        execFileSync2(getAgyBin(), ["plugin", "install", extractedPluginDir], {
          encoding: "utf8",
          timeout: 6e4,
          maxBuffer: 20 * 1024 * 1024
        });
        method = "agy-cli";
      } else if (check.installKind === "installed-plugin") {
        if (fs5.existsSync(path5.join(check.pluginRoot, ".git"))) {
          throw new Error("Refusing direct-swap upgrade on a Git repository checkout.");
        }
        const parentDir = path5.dirname(check.pluginRoot);
        fs5.mkdirSync(parentDir, { recursive: true });
        const suffix = `${Date.now()}-${process.pid}-${crypto.randomUUID().slice(0, 6)}`;
        const siblingNew = path5.join(parentDir, `.pi-partner-new-${suffix}`);
        const siblingBackup = path5.join(parentDir, `.pi-partner-backup-${suffix}`);
        fs5.cpSync(extractedPluginDir, siblingNew, { recursive: true, preserveTimestamps: true });
        if (process.platform !== "win32") {
          fs5.chmodSync(path5.join(siblingNew, "dist", "mcp-server.mjs"), 493);
          fs5.chmodSync(path5.join(siblingNew, "scripts", "hook-bridge.mjs"), 493);
        }
        const hadExisting = fs5.existsSync(check.pluginRoot);
        try {
          if (hadExisting) {
            fs5.renameSync(check.pluginRoot, siblingBackup);
          }
          try {
            fs5.renameSync(siblingNew, check.pluginRoot);
          } catch (swapErr) {
            if (hadExisting && fs5.existsSync(siblingBackup) && !fs5.existsSync(check.pluginRoot)) {
              try {
                fs5.renameSync(siblingBackup, check.pluginRoot);
              } catch {
              }
            }
            throw swapErr;
          }
        } catch (err) {
          fs5.rmSync(siblingNew, { recursive: true, force: true });
          const code = err?.code;
          if (code === "EBUSY" || code === "EPERM") {
            throw new Error(
              `Failed to replace ${check.pluginRoot} because files are locked (${code}). Close Antigravity or stop running MCP processes and retry, or install agy CLI.`
            );
          }
          throw err;
        }
        if (hadExisting) {
          fs5.rmSync(siblingBackup, { recursive: true, force: true });
        }
        method = "direct-swap";
      } else {
        throw new Error("Cannot install update automatically: agy CLI is unavailable and plugin is not in an Antigravity plugins directory.");
      }
      cachedEntry = void 0;
      return {
        upgraded: true,
        previousVersion: check.currentVersion,
        installedVersion: installedManifest.version,
        method,
        pluginRoot: check.pluginRoot,
        releaseTag: check.releaseTag ?? `v${installedManifest.version}`,
        releaseUrl: check.releaseUrl,
        restartRequired: true,
        restartHint: "Restart the MCP server via Customizations > Installed > Pi Partner > MCP > \u22EE > Restart (or restart Antigravity App if skills, rules, or hooks changed)."
      };
    } finally {
      fs5.rmSync(stagingDir, { recursive: true, force: true });
    }
  } finally {
    installInProgress = false;
  }
}

// src/server.ts
var uiDir = path6.resolve(import.meta.dirname, "ui");
var hub = new SessionHub();
var server = new McpServer({
  name: "pi-partner",
  version: getRunningVersion()
});
function formatRunText(run) {
  const lines = [
    `Run ${run.runId} [${run.status}] (${run.model ?? "unknown"}, thinking=${run.thinkingLevel ?? "off"})`,
    `Synced steps: ${run.syncedSteps} (${run.translatedMessages} messages), tools run: ${run.toolTrace.length}`
  ];
  if (run.modifiedFiles.length > 0) lines.push(`Modified files: ${run.modifiedFiles.join(", ")}`);
  if (run.usage) lines.push(`Tokens: in=${run.usage.input} out=${run.usage.output} total=${run.usage.totalTokens}`);
  if (run.error) lines.push(`Error: ${run.error}`);
  lines.push(`Log: ${run.logPath}`);
  if (run.outputText) lines.push("", run.outputText);
  return lines.join("\n");
}
function registerHtmlUi(name, uri, file) {
  registerAppResource(server, name, uri, { mimeType: RESOURCE_MIME_TYPE }, async () => ({
    contents: [
      {
        uri,
        mimeType: RESOURCE_MIME_TYPE,
        text: fs6.readFileSync(path6.join(uiDir, file), "utf8")
      }
    ]
  }));
}
registerHtmlUi("Pi Partner Run Card", "ui://pi-partner/run-card.html", "run-card.html");
registerHtmlUi("Pi Partner Dashboard", "ui://pi-partner/dashboard.html", "dashboard.html");
var thinkingEnum = z.enum(["off", "minimal", "low", "medium", "high", "xhigh"]);
registerAppTool(
  server,
  "execute",
  {
    title: "Execute in Pi Partner",
    description: "Sync active Antigravity context into Pi SessionManager and execute a coding task with the user's configured Pi model.",
    inputSchema: {
      task: z.string().min(1).describe("Scoped implementation or verification prompt for Pi"),
      conversationId: z.string().optional().describe("Antigravity conversation UUID (auto-injected by hook)"),
      cwd: z.string().optional().describe("Workspace directory override"),
      mode: z.enum(["sync", "async"]).optional().describe("sync waits up to waitSeconds; async returns immediately with runId"),
      waitSeconds: z.number().int().min(1).max(540).optional().describe("Sync wait timeout before detaching to running state (default 240)"),
      provider: z.string().optional().describe("Optional Pi provider override"),
      model: z.string().optional().describe("Optional Pi model ID override"),
      thinkingLevel: thinkingEnum.optional().describe("Optional thinking level override"),
      tools: z.array(z.string()).optional().describe("Optional Pi built-in tool allowlist override")
    },
    _meta: {
      ui: { resourceUri: "ui://pi-partner/run-card.html" }
    }
  },
  async (args) => {
    const run = await hub.execute(args);
    return {
      content: [{ type: "text", text: formatRunText(run) }],
      structuredContent: run
    };
  }
);
server.registerTool(
  "status",
  {
    title: "Pi Partner Run Status",
    description: "Check live or latest Pi Partner run status, tool trace, streamed output, modified files, and token usage.",
    inputSchema: {
      conversationId: z.string().optional(),
      runId: z.string().optional()
    }
  },
  async ({ conversationId, runId }) => {
    const run = hub.getStatus(conversationId, runId);
    if (!run) {
      return {
        content: [{ type: "text", text: "No Pi Partner runs recorded for this conversation." }],
        structuredContent: { found: false }
      };
    }
    return {
      content: [{ type: "text", text: formatRunText(run) }],
      structuredContent: run
    };
  }
);
server.registerTool(
  "steer",
  {
    title: "Steer Pi Partner",
    description: "Send mid-run steering guidance or a follow-up prompt to the active Pi session.",
    inputSchema: {
      message: z.string().min(1),
      delivery: z.enum(["steer", "followUp"]).optional().describe("steer interrupts after current tool; followUp queues after run"),
      conversationId: z.string().optional()
    }
  },
  async ({ conversationId, message, delivery }) => {
    const res = await hub.steer(conversationId, message, delivery ?? "steer");
    return {
      content: [{ type: "text", text: `Sent ${res.delivery} message to conversation ${res.conversationId}.` }],
      structuredContent: res
    };
  }
);
server.registerTool(
  "abort",
  {
    title: "Abort Pi Partner Run",
    description: "Abort the currently running Pi Partner execution cleanly.",
    inputSchema: {
      conversationId: z.string().optional()
    }
  },
  async ({ conversationId }) => {
    const res = await hub.abort(conversationId);
    return {
      content: [{ type: "text", text: res.aborted ? `Aborted run for ${res.conversationId}.` : `No active run for ${res.conversationId}.` }],
      structuredContent: res
    };
  }
);
registerAppTool(
  server,
  "monitor",
  {
    title: "Pi Partner Dashboard",
    description: "Open the interactive Pi Partner Side Panel / Full-Page monitoring dashboard.",
    inputSchema: {
      conversationId: z.string().optional()
    },
    _meta: {
      ui: { resourceUri: "ui://pi-partner/dashboard.html" },
      "com.google.antigravity/ui": {
        entrypoints: [
          { type: "aux_pane", title: "Pi Partner" },
          { type: "global", title: "Pi Partner" }
        ]
      }
    }
  },
  async ({ conversationId }) => {
    const sessions = hub.listSessions();
    const active = hub.getStatus(conversationId);
    const version = getRunningVersion();
    return {
      content: [
        {
          type: "text",
          text: `Pi Partner Dashboard v${version} (${sessions.length} session(s)).${active ? `
${formatRunText(active)}` : ""}`
        }
      ],
      structuredContent: { version, sessions, active }
    };
  }
);
server.registerTool(
  "sessions",
  {
    title: "Manage Pi Partner Sessions",
    description: "List mapped sessions, inspect synced Antigravity-to-Pi context, compact history, or reset a session.",
    inputSchema: {
      action: z.enum(["list", "inspect", "compact", "reset"]),
      conversationId: z.string().optional()
    }
  },
  async ({ action, conversationId }) => {
    if (action === "list") {
      const sessions = hub.listSessions();
      return {
        content: [{ type: "text", text: JSON.stringify(sessions, null, 2) }],
        structuredContent: { sessions }
      };
    }
    if (action === "inspect") {
      const info = hub.inspectSync(conversationId);
      return {
        content: [{ type: "text", text: JSON.stringify(info, null, 2) }],
        structuredContent: info
      };
    }
    if (action === "compact") {
      const res2 = await hub.compact(conversationId);
      return {
        content: [{ type: "text", text: `Compacted ${res2.conversationId} (${res2.tokensBefore} tokens).` }],
        structuredContent: res2
      };
    }
    const res = hub.reset(conversationId);
    return {
      content: [{ type: "text", text: `Reset Pi Partner session for ${res.conversationId}.` }],
      structuredContent: res
    };
  }
);
server.registerTool(
  "models",
  {
    title: "Manage Pi Partner Models",
    description: "List available models from ~/.pi/agent/ or switch the active model and thinking level for a conversation.",
    inputSchema: {
      action: z.enum(["list", "set"]),
      conversationId: z.string().optional(),
      provider: z.string().optional(),
      model: z.string().optional(),
      thinkingLevel: thinkingEnum.optional()
    }
  },
  async ({ action, conversationId, provider, model, thinkingLevel }) => {
    if (action === "list") {
      const models = await hub.listModels();
      return {
        content: [{ type: "text", text: models.map((m) => `${m.provider}/${m.id}`).join("\n") || "No configured models found." }],
        structuredContent: { models }
      };
    }
    if (!provider || !model) {
      throw new Error("Both provider and model are required for models action='set'.");
    }
    const res = await hub.setModel(conversationId, provider, model, thinkingLevel);
    return {
      content: [{ type: "text", text: `Switched ${res.conversationId} to ${res.model} (thinking=${res.thinkingLevel}).` }],
      structuredContent: res
    };
  }
);
function formatUpdateCheckText(res) {
  if (res.error) return `Update check error: ${res.error}`;
  if (res.pendingRestartVersion && !res.hasUpdate) {
    return `Pi Partner v${res.pendingRestartVersion} is already installed on disk (running v${res.currentVersion}). Restart the MCP server to activate.`;
  }
  if (res.hasUpdate) {
    const lines = [`Update available: v${res.currentVersion} -> v${res.latestVersion} (${res.releaseTag ?? ""}).`];
    if (!res.canAutoInstall && res.cannotInstallReason) lines.push(res.cannotInstallReason);
    if (res.releaseUrl) lines.push(`Release: ${res.releaseUrl}`);
    return lines.join("\n");
  }
  if (res.latestVersion) {
    return `Pi Partner v${res.currentVersion} is up to date (latest: v${res.latestVersion}).`;
  }
  return `Pi Partner v${res.currentVersion} \u2014 no GitHub releases published yet for ${res.repo}.`;
}
server.registerTool(
  "update",
  {
    title: "Check or Install Pi Partner Updates",
    description: "Check GitHub Releases for a newer Pi Partner version or download, verify, and install an upgrade.",
    inputSchema: {
      action: z.enum(["check", "install"]),
      force: z.boolean().optional().describe("Bypass cache on check or force reinstall of the latest release")
    },
    _meta: {
      ui: { visibility: ["app"] }
    }
  },
  async ({ action, force }) => {
    if (action === "check") {
      const res2 = await checkForUpdate({ force });
      return {
        content: [{ type: "text", text: formatUpdateCheckText(res2) }],
        structuredContent: res2
      };
    }
    const res = await installUpdate({ force, hasActiveRuns: () => hub.hasActiveRuns() });
    return {
      content: [
        {
          type: "text",
          text: `Upgraded Pi Partner from v${res.previousVersion} to v${res.installedVersion} via ${res.method}. ${res.restartHint}`
        }
      ],
      structuredContent: res
    };
  }
);
process.on("SIGINT", () => {
  hub.disposeAll();
  process.exit(0);
});
process.on("SIGTERM", () => {
  hub.disposeAll();
  process.exit(0);
});
var transport = new StdioServerTransport();
await server.connect(transport);
