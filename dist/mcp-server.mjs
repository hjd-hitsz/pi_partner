#!/usr/bin/env node

// src/server.ts
import fs17 from "node:fs";
import path14 from "node:path";
import { RESOURCE_MIME_TYPE, registerAppResource } from "@modelcontextprotocol/ext-apps/server";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

// src/mcp/execution-tools.ts
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { z as z2 } from "zod";

// src/updater.ts
import { execFile, execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs2 from "node:fs";
import path2 from "node:path";
import { promisify } from "node:util";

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
function getAntigravityConfigDir() {
  return process.env.PI_PARTNER_AGY_CONFIG_DIR || path.join(os.homedir(), ".gemini", "config");
}
function getAntigravityDataDirs() {
  const raw = process.env.PI_PARTNER_AGY_DATA_DIR;
  if (raw !== void 0) {
    const seen = /* @__PURE__ */ new Set();
    const dirs = [];
    for (const part of raw.split(path.delimiter)) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const resolved = path.resolve(trimmed);
      if (!seen.has(resolved)) {
        seen.add(resolved);
        dirs.push(resolved);
      }
    }
    return dirs;
  }
  const geminiDir = path.join(os.homedir(), ".gemini");
  return [
    path.join(geminiDir, "antigravity"),
    path.join(geminiDir, "antigravity-cli"),
    path.join(geminiDir, "antigravity-ide")
  ];
}
function getPluginRootDir() {
  return path.resolve(
    process.env.PI_PARTNER_PLUGIN_ROOT || process.env.PLUGIN_ROOT || path.resolve(import.meta.dirname, "..")
  );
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

// src/updater-http.ts
import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
function stripIpBrackets(host) {
  return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
}
function getDefaultPort(protocol) {
  if (protocol === "https:") return "443";
  if (protocol === "http:") return "80";
  return "";
}
function parseNoProxyEntry(rawEntry) {
  const entry = rawEntry.trim().toLowerCase();
  if (!entry) return null;
  if (entry === "*") {
    return { wildcard: true, host: "*" };
  }
  if (entry.startsWith("[")) {
    const closeIdx = entry.indexOf("]");
    if (closeIdx === -1) return null;
    const host = entry.slice(1, closeIdx);
    const rest = entry.slice(closeIdx + 1);
    if (!host) return null;
    if (!rest) return { wildcard: false, host };
    if (rest.startsWith(":") && /^\d+$/.test(rest.slice(1))) {
      return { wildcard: false, host, port: rest.slice(1) };
    }
    return null;
  }
  const firstColon = entry.indexOf(":");
  const lastColon = entry.lastIndexOf(":");
  if (firstColon !== -1 && firstColon !== lastColon) {
    return { wildcard: false, host: entry };
  }
  if (firstColon !== -1) {
    const host = entry.slice(0, firstColon);
    const port = entry.slice(firstColon + 1);
    if (!host) return null;
    if (!port) return { wildcard: host === "*", host };
    if (!/^\d+$/.test(port)) return null;
    return { wildcard: host === "*", host, port };
  }
  return { wildcard: false, host: entry };
}
function shouldBypassProxy(targetUrl, noProxyRaw) {
  if (!noProxyRaw || !noProxyRaw.trim()) return false;
  const targetHost = stripIpBrackets(targetUrl.hostname).toLowerCase().replace(/\.+$/, "");
  const targetPort = targetUrl.port || getDefaultPort(targetUrl.protocol);
  const targetIsIp = net.isIP(targetHost) !== 0;
  for (const part of noProxyRaw.split(",")) {
    const parsed = parseNoProxyEntry(part);
    if (!parsed) continue;
    if (parsed.port !== void 0 && parsed.port !== targetPort) {
      continue;
    }
    if (parsed.wildcard) {
      return true;
    }
    const patternHost = parsed.host.replace(/\.+$/, "");
    if (!patternHost) continue;
    if (targetIsIp) {
      if (targetHost === patternHost) return true;
      continue;
    }
    const wildcardSubdomainOnly = patternHost.startsWith("*.");
    const domain = wildcardSubdomainOnly ? patternHost.slice(2) : patternHost.startsWith(".") ? patternHost.slice(1) : patternHost;
    if (!domain) continue;
    if (!wildcardSubdomainOnly && targetHost === domain) {
      return true;
    }
    if (targetHost.endsWith(`.${domain}`)) {
      return true;
    }
  }
  return false;
}
function parseProxyCandidate(rawCandidate) {
  const trimmed = rawCandidate.trim();
  if (!trimmed) return void 0;
  const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed);
  const normalized = hasScheme ? trimmed : `http://${trimmed}`;
  try {
    const parsed = new URL(normalized);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return void 0;
    }
    if (!parsed.hostname) return void 0;
    return parsed;
  } catch {
    return void 0;
  }
}
function resolveProxyForUrl(targetUrl, env = process.env) {
  const noProxy = env.no_proxy ?? env.NO_PROXY;
  if (shouldBypassProxy(targetUrl, noProxy)) {
    return void 0;
  }
  let candidates;
  if (targetUrl.protocol === "https:") {
    candidates = [env.https_proxy, env.HTTPS_PROXY, env.http_proxy, env.HTTP_PROXY, env.all_proxy, env.ALL_PROXY];
  } else if (targetUrl.protocol === "http:") {
    candidates = [env.http_proxy, env.HTTP_PROXY, env.all_proxy, env.ALL_PROXY];
  } else {
    return void 0;
  }
  for (const candidate of candidates) {
    if (!candidate) continue;
    const parsed = parseProxyCandidate(candidate);
    if (parsed) return parsed;
  }
  return void 0;
}
function buildProxyAuthorization(proxyUrl) {
  if (!proxyUrl.username && !proxyUrl.password) return void 0;
  const user = decodeURIComponent(proxyUrl.username);
  const pass = decodeURIComponent(proxyUrl.password);
  return `Basic ${Buffer.from(`${user}:${pass}`, "utf8").toString("base64")}`;
}
function normalizeHeaders(raw) {
  const out = {};
  for (const [key, value] of Object.entries(raw)) {
    const lower = key.toLowerCase();
    if (Array.isArray(value)) {
      out[lower] = value.join(", ");
    } else {
      out[lower] = value;
    }
  }
  return out;
}
function toAbortError(signal) {
  const reason = signal?.reason;
  if (reason instanceof Error) return reason;
  if (typeof reason === "string" && reason) return new Error(reason);
  return new Error("Request aborted");
}
async function httpGet(rawUrl, opts) {
  opts.signal?.throwIfAborted();
  const targetUrl = typeof rawUrl === "string" ? new URL(rawUrl) : rawUrl;
  if (targetUrl.protocol !== "http:" && targetUrl.protocol !== "https:") {
    throw new Error(`Unsupported URL protocol: ${targetUrl.protocol}`);
  }
  if (!Number.isFinite(opts.timeoutMs) || opts.timeoutMs <= 0) {
    throw new Error(`Request timed out after ${Math.max(0, Math.round(opts.timeoutMs))}ms`);
  }
  const proxyUrl = resolveProxyForUrl(targetUrl, opts.env ?? process.env);
  const reqHeaders = {
    Connection: "close",
    ...opts.headers ?? {}
  };
  return new Promise((resolve, reject) => {
    let settled = false;
    let totalTimer;
    let idleTimer;
    let activeReq;
    let activeTunnelReq;
    let activeSocket;
    let activeTunnelSocket;
    let activeRes;
    const cleanup = () => {
      if (totalTimer) {
        clearTimeout(totalTimer);
        totalTimer = void 0;
      }
      if (idleTimer) {
        clearTimeout(idleTimer);
        idleTimer = void 0;
      }
      if (opts.signal) {
        opts.signal.removeEventListener("abort", onAbort);
      }
    };
    const destroyActive = () => {
      try {
        activeRes?.destroy();
      } catch {
      }
      try {
        activeReq?.destroy();
      } catch {
      }
      try {
        activeTunnelReq?.destroy();
      } catch {
      }
      try {
        activeSocket?.destroy();
      } catch {
      }
      try {
        activeTunnelSocket?.destroy();
      } catch {
      }
    };
    const fail = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      destroyActive();
      reject(err);
    };
    const succeed = (res, forceDestroy = false) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (forceDestroy) {
        destroyActive();
      } else {
        try {
          activeSocket?.end();
        } catch {
        }
        try {
          activeTunnelSocket?.end();
        } catch {
        }
      }
      resolve(res);
    };
    const resetIdle = () => {
      if (settled || !opts.idleTimeoutMs || opts.idleTimeoutMs <= 0) return;
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        fail(new Error(`Download stalled after ${opts.idleTimeoutMs}ms without data.`));
      }, opts.idleTimeoutMs);
    };
    const onAbort = () => {
      fail(toAbortError(opts.signal));
    };
    if (opts.signal) {
      if (opts.signal.aborted) {
        fail(toAbortError(opts.signal));
        return;
      }
      opts.signal.addEventListener("abort", onAbort, { once: true });
    }
    totalTimer = setTimeout(() => {
      fail(new Error(`Request timed out after ${opts.timeoutMs}ms`));
    }, opts.timeoutMs);
    resetIdle();
    const handleResponse = (res) => {
      if (settled) {
        res.resume();
        return;
      }
      activeRes = res;
      resetIdle();
      const status = res.statusCode ?? 0;
      const statusText = res.statusMessage ?? "";
      const headers = normalizeHeaders(res.headers);
      if (status >= 300 && status < 400) {
        res.resume();
        succeed(
          {
            status,
            statusText,
            headers,
            body: Buffer.alloc(0)
          },
          true
        );
        return;
      }
      const clRaw = headers["content-length"];
      let declaredTotal;
      if (clRaw !== void 0) {
        const parsedCl = Number.parseInt(clRaw, 10);
        if (Number.isFinite(parsedCl) && parsedCl >= 0) {
          declaredTotal = parsedCl;
          if (parsedCl > opts.maxBytes) {
            fail(new Error(`Download exceeds maximum allowed size (${parsedCl} > ${opts.maxBytes} bytes).`));
            return;
          }
        }
      }
      const chunks = [];
      let loaded = 0;
      res.on("data", (chunk) => {
        if (settled) return;
        resetIdle();
        const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
        loaded += buf.byteLength;
        if (loaded > opts.maxBytes) {
          fail(new Error(`Download exceeded maximum allowed size (${opts.maxBytes} bytes).`));
          return;
        }
        chunks.push(buf);
        opts.onProgress?.({ loaded, total: declaredTotal });
      });
      res.on("end", () => {
        if (settled) return;
        succeed({
          status,
          statusText,
          headers,
          body: Buffer.concat(chunks)
        });
      });
      res.on("error", (err) => {
        fail(err instanceof Error ? err : new Error(String(err)));
      });
      res.on("close", () => {
        if (!settled && !res.complete) {
          fail(new Error("Connection closed prematurely while receiving response."));
        }
      });
    };
    const attachRequestListeners = (req, isTls) => {
      activeReq = req;
      req.on("response", handleResponse);
      req.on("socket", (sock) => {
        activeSocket = sock;
        sock.once(isTls ? "secureConnect" : "connect", resetIdle);
      });
      req.on("error", (err) => {
        fail(err instanceof Error ? err : new Error(String(err)));
      });
    };
    try {
      if (!proxyUrl) {
        if (targetUrl.protocol === "https:") {
          const req2 = https.request(targetUrl, {
            method: "GET",
            headers: reqHeaders,
            agent: false,
            rejectUnauthorized: true,
            ...opts.tlsCa ? { ca: opts.tlsCa } : {}
          });
          attachRequestListeners(req2, true);
          req2.end();
          return;
        }
        const req = http.request(targetUrl, {
          method: "GET",
          headers: reqHeaders,
          agent: false
        });
        attachRequestListeners(req, false);
        req.end();
        return;
      }
      const proxyHost = stripIpBrackets(proxyUrl.hostname);
      const proxyPort = Number(proxyUrl.port) || (proxyUrl.protocol === "https:" ? 443 : 80);
      const proxyAuth = buildProxyAuthorization(proxyUrl);
      if (targetUrl.protocol === "http:") {
        const absTarget = targetUrl.href.split("#")[0] ?? targetUrl.href;
        const forwardHeaders = {
          ...reqHeaders,
          Host: targetUrl.host
        };
        if (proxyAuth) {
          forwardHeaders["Proxy-Authorization"] = proxyAuth;
        }
        const req = proxyUrl.protocol === "https:" ? https.request({
          host: proxyHost,
          port: proxyPort,
          path: absTarget,
          method: "GET",
          headers: forwardHeaders,
          agent: false,
          rejectUnauthorized: true,
          ...opts.proxyTlsCa ? { ca: opts.proxyTlsCa } : {}
        }) : http.request({
          host: proxyHost,
          port: proxyPort,
          path: absTarget,
          method: "GET",
          headers: forwardHeaders,
          agent: false
        });
        attachRequestListeners(req, proxyUrl.protocol === "https:");
        req.end();
        return;
      }
      const targetPort = targetUrl.port || "443";
      const targetHost = stripIpBrackets(targetUrl.hostname);
      const authority = `${targetUrl.hostname}:${targetPort}`;
      const connectHeaders = {
        Host: authority
      };
      if (proxyAuth) {
        connectHeaders["Proxy-Authorization"] = proxyAuth;
      }
      const connectReq = proxyUrl.protocol === "https:" ? https.request({
        host: proxyHost,
        port: proxyPort,
        method: "CONNECT",
        path: authority,
        headers: connectHeaders,
        agent: false,
        rejectUnauthorized: true,
        ...opts.proxyTlsCa ? { ca: opts.proxyTlsCa } : {}
      }) : http.request({
        host: proxyHost,
        port: proxyPort,
        method: "CONNECT",
        path: authority,
        headers: connectHeaders,
        agent: false
      });
      activeTunnelReq = connectReq;
      connectReq.on("socket", (sock) => {
        activeSocket = sock;
        sock.once(proxyUrl.protocol === "https:" ? "secureConnect" : "connect", resetIdle);
      });
      connectReq.on("connect", (connectRes, socket, head) => {
        activeTunnelReq = void 0;
        activeTunnelSocket = socket;
        activeSocket = socket;
        if (settled) {
          socket.destroy();
          return;
        }
        if (connectRes.statusCode !== 200) {
          socket.destroy();
          fail(
            new Error(
              `Proxy CONNECT failed with HTTP ${connectRes.statusCode ?? "unknown"} (${connectRes.statusMessage || "error"})`
            )
          );
          return;
        }
        if (socket.destroyed) {
          fail(new Error("Proxy tunnel socket closed unexpectedly."));
          return;
        }
        try {
          if (head && head.length > 0) {
            socket.unshift(head);
          }
          resetIdle();
          const tunneledHeaders = {
            ...reqHeaders,
            Host: targetUrl.host
          };
          const tunneledReq = https.request(targetUrl, {
            method: "GET",
            defaultPort: 443,
            port: Number(targetPort),
            headers: tunneledHeaders,
            createConnection: () => tls.connect({
              socket,
              servername: net.isIP(targetHost) !== 0 ? void 0 : targetHost,
              rejectUnauthorized: true,
              ...opts.tlsCa ? { ca: opts.tlsCa } : {},
              checkServerIdentity: (_host, cert) => tls.checkServerIdentity(targetHost, cert)
            })
          });
          attachRequestListeners(tunneledReq, true);
          tunneledReq.end();
        } catch (err) {
          socket.destroy();
          fail(err instanceof Error ? err : new Error(String(err)));
        }
      });
      connectReq.on("response", (res) => {
        res.resume();
        fail(new Error(`Proxy CONNECT failed with HTTP ${res.statusCode ?? "unknown"} (${res.statusMessage || "error"})`));
      });
      connectReq.on("error", (err) => {
        fail(err instanceof Error ? err : new Error(String(err)));
      });
      connectReq.end();
    } catch (err) {
      fail(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

// src/updater.ts
var execFileAsync = promisify(execFile);
var DEFAULT_REPO = "hjd-hitsz/pi_partner";
var DEFAULT_API_BASE = "https://api.github.com";
var CACHE_TTL_MS = 5 * 60 * 1e3;
var FETCH_TIMEOUT_MS = 3e4;
var DOWNLOAD_TIMEOUT_MS = 5 * 60 * 1e3;
var DOWNLOAD_IDLE_TIMEOUT_MS = 45e3;
var TAR_LIST_TIMEOUT_MS = 6e4;
var TAR_EXTRACT_TIMEOUT_MS = 12e4;
var AGY_INSTALL_TIMEOUT_MS = 12e4;
var MAX_RELEASE_JSON_BYTES = 5 * 1024 * 1024;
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
  return path2.resolve(
    process.env.PI_PARTNER_PLUGIN_ROOT || process.env.PLUGIN_ROOT || path2.resolve(import.meta.dirname, "..")
  );
}
function readPluginManifest(pluginRoot = getPluginRoot()) {
  const manifestPath = path2.join(pluginRoot, "plugin.json");
  try {
    const raw = JSON.parse(fs2.readFileSync(manifestPath, "utf8"));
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
    execFileSync(getAgyBin(), ["--version"], { stdio: "ignore", timeout: 5e3 });
    return true;
  } catch {
    return false;
  }
}
function detectInstallEligibility(pluginRoot) {
  if (fs2.existsSync(path2.join(pluginRoot, ".git"))) {
    return {
      installKind: "dev-repo",
      canAutoInstall: false,
      cannotInstallReason: "Running from a Git repository checkout (.git detected). Update via git pull && npm run build && agy plugin install ."
    };
  }
  const normalized = path2.resolve(pluginRoot).replace(/\\/g, "/");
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
    if (path2.posix.basename(target) === assetName) {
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
async function fetchReleaseJsonWithRedirects(endpoint, userAgent, signal) {
  const customApiBase = process.env.PI_PARTNER_UPDATE_API_BASE?.trim();
  const allowedOrigin = customApiBase ? new URL(customApiBase).origin : "https://api.github.com";
  let currentUrl = new URL(endpoint);
  if (currentUrl.origin !== allowedOrigin || !customApiBase && currentUrl.protocol !== "https:") {
    throw new Error(`Refusing API check against untrusted origin: ${currentUrl.origin}`);
  }
  const deadline = Date.now() + FETCH_TIMEOUT_MS;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    signal?.throwIfAborted();
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      throw new Error(`Request timed out after ${FETCH_TIMEOUT_MS}ms`);
    }
    const res = await httpGet(currentUrl, {
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": userAgent
      },
      timeoutMs: remainingMs,
      idleTimeoutMs: remainingMs,
      maxBytes: MAX_RELEASE_JSON_BYTES,
      signal
    });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers["location"];
      if (!location) {
        throw new Error(`Redirect response (${res.status}) missing Location header.`);
      }
      const nextUrl = new URL(location, currentUrl);
      if (nextUrl.origin !== allowedOrigin || !customApiBase && nextUrl.protocol !== "https:") {
        throw new Error(`Refusing redirected API check to untrusted origin: ${nextUrl.origin}`);
      }
      currentUrl = nextUrl;
      continue;
    }
    return res;
  }
  throw new Error(`Exceeded maximum redirects (${MAX_REDIRECTS}) while checking for updates.`);
}
async function fetchWithAllowedRedirects(initialUrl, repo, userAgent, maxBytes, opts) {
  let currentUrl = assertAllowedDownloadUrl(initialUrl, repo, "initial").toString();
  const totalTimeoutMs = opts?.timeoutMs ?? DOWNLOAD_TIMEOUT_MS;
  const idleTimeoutMs = opts?.idleTimeoutMs ?? DOWNLOAD_IDLE_TIMEOUT_MS;
  const deadline = Date.now() + totalTimeoutMs;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    opts?.signal?.throwIfAborted();
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      throw new Error(`Download timed out after ${totalTimeoutMs}ms`);
    }
    const res = await httpGet(currentUrl, {
      headers: { "User-Agent": userAgent },
      timeoutMs: remainingMs,
      idleTimeoutMs: Math.min(idleTimeoutMs, remainingMs),
      maxBytes,
      signal: opts?.signal,
      onProgress: opts?.onProgress
    });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers["location"];
      if (!location) throw new Error(`Redirect response (${res.status}) missing Location header.`);
      const nextUrl = new URL(location, currentUrl).toString();
      currentUrl = assertAllowedDownloadUrl(nextUrl, repo, "redirect").toString();
      continue;
    }
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`Download failed with HTTP ${res.status} (${res.statusText || "error"})`);
    }
    assertAllowedDownloadUrl(currentUrl, repo, hop === 0 ? "initial" : "redirect");
    return res.body;
  }
  throw new Error(`Exceeded maximum redirects (${MAX_REDIRECTS}) while downloading release asset.`);
}
async function checkForUpdate(opts) {
  opts?.signal?.throwIfAborted();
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
    const res = await fetchReleaseJsonWithRedirects(endpoint, `pi-partner/${runningVersion}`, opts?.signal);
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
    if (res.status < 200 || res.status >= 300) {
      const rateHint = res.status === 403 && res.headers["x-ratelimit-remaining"] === "0" ? "GitHub API rate limit exceeded. Try again later." : `GitHub API returned HTTP ${res.status}.`;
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
    const payload = JSON.parse(res.body.toString("utf8"));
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
    if (opts?.signal?.aborted) {
      throw err;
    }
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
    for (const entry of fs2.readdirSync(current)) {
      const full = path2.join(current, entry);
      const stat = fs2.lstatSync(full);
      if (stat.isSymbolicLink()) {
        throw new Error(`Refusing archive containing symbolic link: ${path2.relative(dir, full)}`);
      }
      if (stat.isFIFO() || stat.isCharacterDevice() || stat.isBlockDevice() || stat.isSocket()) {
        throw new Error(`Refusing archive containing special file: ${path2.relative(dir, full)}`);
      }
      if (stat.isDirectory()) {
        stack.push(full);
      }
    }
  }
}
function resolveExtractedPluginDir(extractDir) {
  if (fs2.existsSync(path2.join(extractDir, "plugin.json"))) {
    return extractDir;
  }
  const entries = fs2.readdirSync(extractDir).filter((name) => !name.startsWith("._"));
  if (entries.length === 1) {
    const candidate = path2.join(extractDir, entries[0]);
    if (fs2.lstatSync(candidate).isDirectory() && fs2.existsSync(path2.join(candidate, "plugin.json"))) {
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
    const full = path2.join(pluginDir, rel);
    if (!fs2.existsSync(full) || !fs2.lstatSync(full).isFile()) {
      throw new Error(`Invalid release archive: missing required file ${rel}`);
    }
  }
  if (process.platform !== "win32") {
    fs2.chmodSync(path2.join(pluginDir, "dist", "mcp-server.mjs"), 493);
    fs2.chmodSync(path2.join(pluginDir, "scripts", "hook-bridge.mjs"), 493);
  }
  return manifest;
}
async function assertSafeTarListing(archivePath, signal) {
  const { stdout: listing } = await execFileAsync("tar", ["-tzf", archivePath], {
    encoding: "utf8",
    timeout: TAR_LIST_TIMEOUT_MS,
    maxBuffer: 50 * 1024 * 1024,
    signal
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
  const reportProgress = (progress, message) => {
    opts?.onProgress?.({ progress, total: 100, message });
  };
  try {
    opts?.signal?.throwIfAborted();
    if (opts?.hasActiveRuns?.()) {
      throw new Error("Cannot upgrade while a Pi Partner task is running. Wait for it to finish or abort it first.");
    }
    reportProgress(5, "Checking latest release metadata...");
    const check = await checkForUpdate({
      force: true,
      runningVersion: opts?.runningVersion,
      signal: opts?.signal
    });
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
    opts?.signal?.throwIfAborted();
    const userAgent = `pi-partner/${check.currentVersion}`;
    const stagingDir = path2.join(
      getDataDir(),
      "updates",
      "staging",
      `${Date.now()}-${process.pid}-${crypto.randomUUID().slice(0, 8)}`
    );
    fs2.mkdirSync(stagingDir, { recursive: true });
    try {
      reportProgress(10, "Downloading SHA256SUMS.txt...");
      const sumsBuf = await fetchWithAllowedRedirects(check.sha256Url, check.repo, userAgent, MAX_SHA256_BYTES, {
        timeoutMs: FETCH_TIMEOUT_MS,
        idleTimeoutMs: FETCH_TIMEOUT_MS,
        signal: opts?.signal
      });
      const expectedSha256 = parseSha256Sums(sumsBuf.toString("utf8"), check.assetName);
      if (!expectedSha256) {
        throw new Error(`SHA256SUMS.txt does not contain an entry for ${check.assetName}.`);
      }
      reportProgress(15, `Downloading ${check.assetName}...`);
      let lastProgressAt = 0;
      let lastPct = -1;
      const archiveBuf = await fetchWithAllowedRedirects(check.assetUrl, check.repo, userAgent, MAX_ARCHIVE_BYTES, {
        timeoutMs: opts?.downloadTimeoutMs ?? DOWNLOAD_TIMEOUT_MS,
        idleTimeoutMs: opts?.downloadIdleTimeoutMs ?? DOWNLOAD_IDLE_TIMEOUT_MS,
        signal: opts?.signal,
        onProgress: ({ loaded, total }) => {
          const effectiveTotal = total && total > 0 ? total : check.assetSize && check.assetSize > 0 ? check.assetSize : void 0;
          const now = Date.now();
          const ratio = effectiveTotal ? Math.min(1, loaded / effectiveTotal) : 0;
          const pct = effectiveTotal ? Math.min(75, Math.max(15, Math.round(15 + ratio * 60))) : 20;
          if (now - lastProgressAt < 400 && pct === lastPct) return;
          lastProgressAt = now;
          lastPct = pct;
          const loadedMb = (loaded / (1024 * 1024)).toFixed(1);
          const msg = effectiveTotal ? `Downloading ${check.assetName} (${loadedMb} / ${(effectiveTotal / (1024 * 1024)).toFixed(1)} MB, ${Math.round(ratio * 100)}%)...` : `Downloading ${check.assetName} (${loadedMb} MB)...`;
          reportProgress(pct, msg);
        }
      });
      opts?.signal?.throwIfAborted();
      reportProgress(78, `Verifying SHA-256 checksum for ${check.assetName}...`);
      const actualSha256 = crypto.createHash("sha256").update(archiveBuf).digest("hex");
      if (!crypto.timingSafeEqual(Buffer.from(actualSha256, "hex"), Buffer.from(expectedSha256, "hex"))) {
        throw new Error(`SHA-256 checksum mismatch for ${check.assetName}.`);
      }
      opts?.signal?.throwIfAborted();
      reportProgress(84, "Validating and extracting release archive...");
      const archivePath = path2.join(stagingDir, path2.basename(check.assetName));
      fs2.writeFileSync(archivePath, archiveBuf);
      await assertSafeTarListing(archivePath, opts?.signal);
      opts?.signal?.throwIfAborted();
      const extractDir = path2.join(stagingDir, "extracted");
      fs2.mkdirSync(extractDir, { recursive: true });
      await execFileAsync("tar", ["-xzf", archivePath, "-C", extractDir], {
        timeout: TAR_EXTRACT_TIMEOUT_MS,
        maxBuffer: 20 * 1024 * 1024,
        signal: opts?.signal
      });
      const extractedPluginDir = resolveExtractedPluginDir(extractDir);
      const installedManifest = validateExtractedBundle(extractedPluginDir);
      opts?.signal?.throwIfAborted();
      reportProgress(92, `Installing Pi Partner v${installedManifest.version}...`);
      let method;
      if (hasAgyCli()) {
        await execFileAsync(getAgyBin(), ["plugin", "install", extractedPluginDir], {
          encoding: "utf8",
          timeout: AGY_INSTALL_TIMEOUT_MS,
          maxBuffer: 20 * 1024 * 1024
        });
        method = "agy-cli";
      } else if (check.installKind === "installed-plugin") {
        if (fs2.existsSync(path2.join(check.pluginRoot, ".git"))) {
          throw new Error("Refusing direct-swap upgrade on a Git repository checkout.");
        }
        const parentDir = path2.dirname(check.pluginRoot);
        fs2.mkdirSync(parentDir, { recursive: true });
        const suffix = `${Date.now()}-${process.pid}-${crypto.randomUUID().slice(0, 6)}`;
        const siblingNew = path2.join(parentDir, `.pi-partner-new-${suffix}`);
        const siblingBackup = path2.join(parentDir, `.pi-partner-backup-${suffix}`);
        fs2.cpSync(extractedPluginDir, siblingNew, { recursive: true, preserveTimestamps: true });
        if (process.platform !== "win32") {
          fs2.chmodSync(path2.join(siblingNew, "dist", "mcp-server.mjs"), 493);
          fs2.chmodSync(path2.join(siblingNew, "scripts", "hook-bridge.mjs"), 493);
        }
        const hadExisting = fs2.existsSync(check.pluginRoot);
        try {
          if (hadExisting) {
            fs2.renameSync(check.pluginRoot, siblingBackup);
          }
          try {
            fs2.renameSync(siblingNew, check.pluginRoot);
          } catch (swapErr) {
            if (hadExisting && fs2.existsSync(siblingBackup) && !fs2.existsSync(check.pluginRoot)) {
              try {
                fs2.renameSync(siblingBackup, check.pluginRoot);
              } catch {
              }
            }
            throw swapErr;
          }
        } catch (err) {
          fs2.rmSync(siblingNew, { recursive: true, force: true });
          const code = err?.code;
          if (code === "EBUSY" || code === "EPERM") {
            throw new Error(
              `Failed to replace ${check.pluginRoot} because files are locked (${code}). Close Antigravity or stop running MCP processes and retry, or install agy CLI.`
            );
          }
          throw err;
        }
        if (hadExisting) {
          fs2.rmSync(siblingBackup, { recursive: true, force: true });
        }
        method = "direct-swap";
      } else {
        throw new Error("Cannot install update automatically: agy CLI is unavailable and plugin is not in an Antigravity plugins directory.");
      }
      cachedEntry = void 0;
      reportProgress(100, `Updated Pi Partner to v${installedManifest.version}.`);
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
      fs2.rmSync(stagingDir, { recursive: true, force: true });
    }
  } finally {
    installInProgress = false;
  }
}

// src/mcp/formatters.ts
import { z } from "zod";

// src/hub/output-paging.ts
import fs3 from "node:fs";
import path3 from "node:path";
var DEFAULT_MAX_OUTPUT_CHARS = 6e3;
function updateFenceState(line, current) {
  const match = line.match(/^[ ]{0,3}(`{3,}|~{3,})(.*)$/);
  if (!match) return current;
  const marker = match[1];
  const info = match[2] ?? "";
  const char = marker[0];
  const length = marker.length;
  if (!current) {
    if (char === "`" && info.includes("`")) {
      return current;
    }
    return { char, length };
  }
  if (char === current.char && length >= current.length && info.trim() === "") {
    return null;
  }
  return current;
}
function truncateMarkdownBlockSafe(text, maxChars = DEFAULT_MAX_OUTPUT_CHARS) {
  const limit = Math.max(200, Math.trunc(maxChars));
  if (text.length <= limit) {
    return {
      preview: text,
      truncated: false,
      totalChars: text.length,
      nextOffset: text.length
    };
  }
  let openFence = null;
  let lastSafeCut = 0;
  let fenceAtLastSafeCut = null;
  let lastParagraphCut = 0;
  let lineStart = 0;
  while (lineStart < text.length) {
    const nlIdx = text.indexOf("\n", lineStart);
    const lineEnd = nlIdx === -1 ? text.length : nlIdx;
    const rawEnd = nlIdx === -1 ? text.length : nlIdx + 1;
    const line = text.slice(lineStart, lineEnd).replace(/\r$/, "");
    const nextFence = updateFenceState(line, openFence);
    if (rawEnd <= limit) {
      lastSafeCut = rawEnd;
      fenceAtLastSafeCut = nextFence ? { ...nextFence } : null;
      if (line.trim() === "" && nextFence === null) {
        lastParagraphCut = rawEnd;
      }
      openFence = nextFence;
      lineStart = rawEnd;
    } else {
      break;
    }
  }
  let cutOffset = limit;
  let fenceAtCut = null;
  if (lastParagraphCut > 0 && lastParagraphCut >= Math.floor(limit * 0.65)) {
    cutOffset = lastParagraphCut;
    fenceAtCut = null;
  } else if (lastSafeCut > 0) {
    cutOffset = lastSafeCut;
    fenceAtCut = fenceAtLastSafeCut;
  }
  let preview = text.slice(0, cutOffset).replace(/[ \t\r\n]+$/, "");
  if (fenceAtCut) {
    preview += `
${fenceAtCut.char.repeat(fenceAtCut.length)}`;
  }
  return {
    preview,
    truncated: true,
    totalChars: text.length,
    nextOffset: cutOffset
  };
}
function sliceOutputPage(text, offset = 0, limit = DEFAULT_MAX_OUTPUT_CHARS) {
  const safeOffset = Math.max(0, Math.min(text.length, Math.trunc(offset)));
  const safeLimit = Math.max(200, Math.min(5e4, Math.trunc(limit)));
  const end = Math.min(text.length, safeOffset + safeLimit);
  return {
    chunk: text.slice(safeOffset, end),
    offset: safeOffset,
    limit: safeLimit,
    totalChars: text.length,
    hasMore: end < text.length,
    nextOffset: end
  };
}
function outputFilePath(logsDir, runId) {
  return path3.join(logsDir, `${runId}.output.md`);
}
function saveFullOutput(logsDir, runId, text) {
  const target = outputFilePath(logsDir, runId);
  fs3.mkdirSync(path3.dirname(target), { recursive: true });
  const tmp = `${target}.${process.pid}.tmp`;
  fs3.writeFileSync(tmp, text, "utf8");
  fs3.renameSync(tmp, target);
}
function readFullOutput(logsDir, runId) {
  const target = outputFilePath(logsDir, runId);
  if (!fs3.existsSync(target)) return void 0;
  try {
    return fs3.readFileSync(target, "utf8");
  } catch {
    return void 0;
  }
}

// src/mcp/formatters.ts
var THINKING_LEVEL_ENUM = z.enum(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
var WORKTREE_MODE_ENUM = z.enum(["smart", "in_place", "always"]);
var UI_LANGUAGE_ENUM = z.enum(["en", "zh"]);
function formatRunText(run, opts) {
  const labelPart = run.label ? ` "${run.label}"` : "";
  const isTimerWakeup = run.status === "running" && opts?.wakeAfterSeconds !== void 0;
  const lines = [];
  if (isTimerWakeup) {
    lines.push(
      `Wake-up timer reached (${opts.wakeAfterSeconds}s) \u2014 Run ${run.runId}${labelPart} is still running in the background.`
    );
  }
  lines.push(
    `Run ${run.runId}${labelPart} [${run.status}] (${run.model ?? "unknown"}, thinking=${run.thinkingLevel ?? "off"})`,
    `Branch: ${run.branchId ?? "main"} | Mode: ${run.executionMode ?? "in_place"} | Synced steps: ${run.syncedSteps} (${run.translatedMessages} messages), tools run: ${run.toolTrace.length}`
  );
  if (run.status === "running" && run.liveActivity) {
    const detailPart = run.liveActivity.detail ? ` (${run.liveActivity.detail})` : "";
    const turnPart = run.liveActivity.turn > 0 ? ` [turn ${run.liveActivity.turn}]` : "";
    lines.push(`Activity: ${run.liveActivity.phase}${detailPart}${turnPart}`);
  }
  if (run.worktree) {
    lines.push(`Worktree: ${run.worktree.worktreeCwd} (status=${run.worktree.status})`);
    if (run.worktree.status === "ready") {
      lines.push(
        `Next: Review changes and call sessions(action="apply_worktree", runId="${run.runId}") or sessions(action="cleanup_worktree", runId="${run.runId}").`
      );
    }
  }
  if (run.diffSummary?.isGitRepo && run.diffSummary.filesCount > 0) {
    lines.push(
      `Net diff: ${run.diffSummary.filesCount} file(s), +${run.diffSummary.totalAdditions} / -${run.diffSummary.totalDeletions}`
    );
  }
  if (run.modifiedFiles.length > 0) lines.push(`Modified files: ${run.modifiedFiles.join(", ")}`);
  if (run.usage) lines.push(`Tokens: in=${run.usage.input} out=${run.usage.output} total=${run.usage.totalTokens}`);
  if (run.contextUsage && run.contextUsage.percent !== null) {
    const queuedTag = run.contextUsage.pendingCompact ? " [compact queued]" : "";
    lines.push(
      `Context: ${run.contextUsage.percent}% (${run.contextUsage.tokens ?? "?"}/${run.contextUsage.contextWindow ?? "?"})${queuedTag}`
    );
  }
  if (run.compactedAfterRun) lines.push("Post-run compaction: completed");
  if (run.error) lines.push(`Error: ${run.error}`);
  lines.push(`Log: ${run.logPath}`);
  if (run.status === "running" && run.toolTrace.length > 0) {
    const recent = run.toolTrace.slice(-5);
    lines.push(`Recent tools (last ${recent.length} of ${run.toolTrace.length}):`);
    for (const item of recent) {
      const turnTag = item.turn ? `[turn ${item.turn}] ` : "";
      const argsPart = item.argsPreview ? ` ${item.argsPreview.slice(0, 120)}` : "";
      const resPart = item.status === "error" && item.resultPreview ? ` \u2014 ${item.resultPreview.slice(0, 160)}` : "";
      lines.push(`- ${turnTag}${item.name}${argsPart} -> ${item.status}${resPart}`);
    }
  }
  if (isTimerWakeup) {
    lines.push(
      `Next: Inspect progress if needed, call steer(runId="${run.runId}", message="...") to guide or abort(runId="${run.runId}") to stop, and call wait(runId="${run.runId}", waitSeconds=...) before ending your turn to keep watching in the background.`
    );
  }
  if (run.outputText) {
    if (run.outputTruncated && run.outputTotalChars !== void 0) {
      const nextOff = run.outputNextOffset ?? run.outputText.length;
      lines.push("", run.outputText);
      lines.push(
        "",
        `[Output truncated: showing ${run.outputText.length} of ${run.outputTotalChars} chars. Call status(runId="${run.runId}", offset=${nextOff}, limit=${DEFAULT_MAX_OUTPUT_CHARS}) to read more.]`
      );
    } else {
      const maxChars = opts?.maxOutputChars ?? DEFAULT_MAX_OUTPUT_CHARS;
      const safe = truncateMarkdownBlockSafe(run.outputText, maxChars);
      lines.push("", safe.preview);
      if (safe.truncated) {
        lines.push(
          "",
          `[Output truncated: showing ${safe.preview.length} of ${safe.totalChars} chars. Call status(runId="${run.runId}", offset=${safe.nextOffset}, limit=${maxChars}) to read more.]`
        );
      }
    }
  }
  return lines.join("\n");
}
function formatOutputPageText(run, page) {
  const header = `Run ${run.runId} output [${page.offset}..${page.offset + page.chunk.length} of ${page.totalChars} chars]`;
  const lines = [header, "", page.chunk];
  if (page.hasMore) {
    lines.push(
      "",
      `[More output available. Call status(runId="${run.runId}", offset=${page.nextOffset}, limit=${page.limit}) to continue.]`
    );
  }
  return lines.join("\n");
}
function formatBranchesText(cid, activeBranchId, branches) {
  const lines = [`Branches for ${cid} (active=${activeBranchId}):`];
  for (const b of branches) {
    const flags = [];
    if (b.isActive) flags.push("active");
    if (b.isRunning) flags.push("running");
    if (b.parentBranchId) flags.push(`from:${b.parentBranchId}`);
    if (b.lastRunStatus) flags.push(`last:${b.lastRunStatus}`);
    const suffix = flags.length ? ` [${flags.join(", ")}]` : "";
    lines.push(`- ${b.branchId} ("${b.label}", msgs=${b.messageCount ?? 0})${suffix}`);
  }
  return lines.join("\n");
}
function formatWorktreesText(worktrees) {
  if (worktrees.length === 0) return "No worktrees recorded.";
  return worktrees.map(
    (w) => `- ${w.runId} [${w.status}] branch=${w.branchId} path=${w.worktreeCwd}${w.conflictFiles?.length ? ` conflicts=[${w.conflictFiles.join(", ")}]` : ""}`
  ).join("\n");
}
function formatModelsListText(snapshot, includeDisabled) {
  const lines = [];
  const defLabel = snapshot.defaultModel ? `${snapshot.defaultModel} (${snapshot.defaultSource}, thinking=${snapshot.defaultThinkingLevel})` : "none";
  lines.push(`Default: ${defLabel}`);
  lines.push(`Enabled: ${snapshot.enabledCount}/${snapshot.totalCount}`);
  if (snapshot.models.length === 0) {
    lines.push(
      snapshot.totalCount > 0 ? "No enabled models. Pass includeDisabled=true or enable models with action='set_enabled'." : "No configured models found."
    );
    return lines.join("\n");
  }
  for (const m of snapshot.models) {
    const tags = [];
    if (m.isDefault) tags.push("default");
    if (includeDisabled) tags.push(m.enabled ? "enabled" : "disabled");
    const suffix = tags.length > 0 ? ` [${tags.join(", ")}]` : "";
    lines.push(`${m.key}${suffix}`);
  }
  const hiddenDisabled = snapshot.totalCount - snapshot.enabledCount;
  if (!includeDisabled && hiddenDisabled > 0) {
    lines.push(`(${hiddenDisabled} disabled model(s) hidden; pass includeDisabled=true to show all)`);
  }
  return lines.join("\n");
}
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

// src/mcp/execution-tools.ts
function stripHeavyPatches(run) {
  if (!run.diffSummary?.files.length) return run;
  return {
    ...run,
    diffSummary: {
      ...run.diffSummary,
      files: run.diffSummary.files.map((f) => ({ ...f, patch: "" }))
    }
  };
}
function stripRunForList(run) {
  const base = stripHeavyPatches(run);
  if (!base.thinkingTrace?.length) return base;
  return {
    ...base,
    thinkingTrace: void 0
  };
}
function compactStatusPayload(run, keepPatches) {
  const base = keepPatches ? run : stripHeavyPatches(run);
  if (!base.runs?.length) return base;
  return {
    ...base,
    runs: base.runs.map(stripRunForList)
  };
}
function createProgressForwarder(extra) {
  const progressToken = extra._meta?.progressToken;
  if (progressToken === void 0) return void 0;
  return ({ progress, message }) => {
    void extra.sendNotification({
      method: "notifications/progress",
      params: {
        progressToken,
        progress,
        message
      }
    }).catch(() => void 0);
  };
}
function registerExecutionTools(server2, hub2) {
  registerAppTool(
    server2,
    "execute",
    {
      title: "Execute in Pi Partner",
      description: "Sync active Antigravity context into Pi SessionManager and execute a substantial coding, refactoring, or build/test verification task with the user's configured Pi model (avoid delegating trivial single-file writes whose exact content is already known). Supports warm context forking (`fork`, `branchId`), isolated Git Worktree concurrency (`worktree`), and an optional wake-up timer (`waitSeconds`). Runs automatically as a native background task\u2014call `monitor` once in the same turn to open the right-hand live dashboard and yield the turn to wait for automatic wakeup. If `waitSeconds` expires while Pi is still running, you wake up with live progress while Pi keeps running; inspect/steer/abort or call `wait` to keep watching.",
      inputSchema: {
        task: z2.string().min(1).describe(
          "Contract prompt for Pi specifying functional goal, target files/boundaries, constraints, and verification commands (avoid pasting full verbatim file contents for trivial writes)"
        ),
        conversationId: z2.string().optional().describe("Antigravity conversation UUID (auto-injected by hook)"),
        cwd: z2.string().optional().describe("Workspace directory override"),
        mode: z2.enum(["sync", "async"]).optional().describe(
          "Omit by default (runs to completion inside Antigravity's native background task). Only pass 'async' on non-Antigravity hosts lacking background MCP support."
        ),
        waitSeconds: z2.number().int().min(1).max(3600).optional().describe(
          "Optional wake-up timer in seconds (e.g. expected completion time such as 120-300). If Pi finishes earlier, wakes immediately; if still running when time is up, wakes you up while Pi keeps running so you can inspect, steer, abort, or call `wait`. Omit to wait until full completion."
        ),
        provider: z2.string().optional().describe("Optional Pi provider override"),
        model: z2.string().optional().describe("Optional Pi model ID override"),
        thinkingLevel: THINKING_LEVEL_ENUM.optional().describe("Optional thinking level override"),
        tools: z2.array(z2.string()).optional().describe("Optional Pi built-in tool allowlist override"),
        label: z2.string().optional().describe("Optional short label shown in the multi-run dashboard switcher"),
        branchId: z2.string().optional().describe("Optional target branch ID (defaults to active conversation branch)"),
        fork: z2.boolean().optional().describe("Fork a warm child branch from the current synced leaf before executing (preserves prompt cache)"),
        forkLabel: z2.string().optional().describe("Optional label for the newly forked branch"),
        worktree: z2.union([z2.boolean(), z2.literal("auto")]).optional().describe("Isolation override: true forces Git worktree, false forces in-place, omit/'auto' follows global policy (default 'smart')"),
        maxOutputChars: z2.number().int().min(500).max(5e4).optional().describe("Optional block-safe output truncation budget in chars (default 6000); read remainder via status(offset, limit)")
      },
      _meta: {
        ui: { resourceUri: "ui://pi-partner/run-card.html" }
      }
    },
    async (args, extra) => {
      const onProgress = createProgressForwarder(extra);
      const run = await hub2.execute({
        ...args,
        signal: extra.signal,
        onProgress
      });
      const compactRun = stripHeavyPatches(run);
      return {
        content: [
          {
            type: "text",
            text: formatRunText(run, {
              maxOutputChars: args.maxOutputChars,
              wakeAfterSeconds: args.waitSeconds
            })
          }
        ],
        structuredContent: compactRun
      };
    }
  );
  server2.registerTool(
    "wait",
    {
      title: "Wait for Pi Partner Run",
      description: "Re-attach to an active Pi Partner run in the background until it finishes or an optional wake-up timer (`waitSeconds`) expires. Use after waking up from a `waitSeconds` timer on `execute`/`wait` (optionally after `steer`) so Antigravity wakes you automatically when Pi completes or at the next wake-up time. Returns immediately if the run has already ended.",
      inputSchema: {
        conversationId: z2.string().optional(),
        runId: z2.string().optional().describe("Target run ID (required if multiple concurrent runs are active)"),
        waitSeconds: z2.number().int().min(1).max(3600).optional().describe("Optional next wake-up timer in seconds; omit to wait until full completion."),
        maxOutputChars: z2.number().int().min(500).max(5e4).optional().describe("Optional block-safe output truncation budget in chars (default 6000)")
      }
    },
    async (args, extra) => {
      const onProgress = createProgressForwarder(extra);
      const run = await hub2.wait({
        conversationId: args.conversationId,
        runId: args.runId,
        waitSeconds: args.waitSeconds,
        signal: extra.signal,
        onProgress
      });
      const compactRun = stripHeavyPatches(run);
      return {
        content: [
          {
            type: "text",
            text: formatRunText(run, {
              maxOutputChars: args.maxOutputChars,
              wakeAfterSeconds: args.waitSeconds
            })
          }
        ],
        structuredContent: compactRun
      };
    }
  );
  server2.registerTool(
    "status",
    {
      title: "Pi Partner Run Status",
      description: "Check live or latest Pi Partner run status, tool trace, net-delta diff, context usage, or paginated full output (`offset`, `limit`). Use for on-demand inspection only\u2014never poll in a timer loop while execute runs in the background.",
      inputSchema: {
        conversationId: z2.string().optional(),
        runId: z2.string().optional(),
        offset: z2.number().int().min(0).optional().describe("Character offset for paginated full output"),
        limit: z2.number().int().min(200).max(5e4).optional().describe("Page size in chars (default 6000)"),
        includeDiff: z2.boolean().optional().describe("Include live net-delta patch content"),
        diffFile: z2.string().optional().describe("Fetch detailed patch for a single relative file path"),
        includeRuns: z2.boolean().optional().describe("Include recent runs list for the conversation"),
        sinceRev: z2.number().int().min(0).optional().describe("Internal UI stream revision cursor"),
        sinceStructureRev: z2.number().int().min(0).optional().describe("Internal UI structural revision cursor"),
        waitMs: z2.number().int().min(0).max(5e3).optional().describe("Internal UI long-poll wait budget in milliseconds"),
        deltaOnly: z2.boolean().optional().describe("Internal UI mode returning incremental thinking/output deltas when structure is unchanged"),
        thinkingId: z2.string().optional().describe("Internal UI active streaming thinking block ID"),
        thinkingChars: z2.number().int().min(0).optional().describe("Internal UI received char count for active thinking block"),
        outputChars: z2.number().int().min(0).optional().describe("Internal UI received char count for live outputText")
      }
    },
    async ({
      conversationId,
      runId,
      offset,
      limit,
      includeDiff,
      diffFile,
      includeRuns,
      sinceRev,
      sinceStructureRev,
      waitMs,
      deltaOnly,
      thinkingId,
      thinkingChars,
      outputChars
    }, extra) => {
      if (waitMs && waitMs > 0) {
        await hub2.waitForRunUpdate(conversationId, runId, {
          sinceRev,
          waitMs,
          signal: extra.signal
        });
      }
      if (deltaOnly && !includeDiff && !diffFile && offset === void 0 && limit === void 0) {
        const delta = hub2.getStatusDelta(conversationId, runId, {
          sinceRev,
          sinceStructureRev,
          thinkingId,
          thinkingChars,
          outputChars
        });
        if (delta) {
          return {
            content: [{ type: "text", text: "" }],
            structuredContent: delta
          };
        }
      }
      const run = hub2.getStatus(conversationId, runId, {
        offset,
        limit,
        includeDiff,
        diffFile,
        includeRuns
      });
      if (!run) {
        return {
          content: [{ type: "text", text: "No Pi Partner runs recorded for this conversation." }],
          structuredContent: { found: false }
        };
      }
      const payload = compactStatusPayload(run, Boolean(includeDiff || diffFile));
      const text = run.outputPage ? formatOutputPageText(run, run.outputPage) : formatRunText(run);
      return {
        content: [{ type: "text", text }],
        structuredContent: payload
      };
    }
  );
  server2.registerTool(
    "steer",
    {
      title: "Steer Pi Partner",
      description: "Send mid-run steering guidance or a follow-up prompt to an active Pi session.",
      inputSchema: {
        message: z2.string().min(1),
        delivery: z2.enum(["steer", "followUp"]).optional().describe("steer interrupts after current tool; followUp queues after run"),
        conversationId: z2.string().optional(),
        runId: z2.string().optional().describe("Target run ID when multiple concurrent runs are active")
      }
    },
    async ({ conversationId, message, delivery, runId }) => {
      const res = await hub2.steer(conversationId, message, delivery ?? "steer", runId);
      let text;
      if (!res.delivered) {
        text = `Run ${res.runId ?? ""} for conversation ${res.conversationId} is no longer running (${res.runStatus ?? "idle"}); ${res.delivery} message was not sent. Call status or wait to inspect the final result.`.replace("  ", " ");
      } else if (!res.watcherAttached) {
        const runArg = res.runId ? `runId="${res.runId}"` : "";
        text = `Sent ${res.delivery} message to conversation ${res.conversationId}${res.runId ? ` (run ${res.runId})` : ""}. No background watcher is currently attached\u2014call wait(${runArg}) before ending your turn so you wake up on completion.`;
      } else {
        text = `Sent ${res.delivery} message to conversation ${res.conversationId}${res.runId ? ` (run ${res.runId})` : ""}.`;
      }
      return {
        content: [{ type: "text", text }],
        structuredContent: res
      };
    }
  );
  server2.registerTool(
    "abort",
    {
      title: "Abort Pi Partner Run",
      description: "Abort a currently running Pi Partner execution cleanly.",
      inputSchema: {
        conversationId: z2.string().optional(),
        runId: z2.string().optional().describe("Target run ID when multiple concurrent runs are active")
      }
    },
    async ({ conversationId, runId }) => {
      const res = await hub2.abort(conversationId, runId);
      return {
        content: [
          {
            type: "text",
            text: res.aborted ? `Aborted run ${res.runId ?? ""} for ${res.conversationId}.`.replace("  ", " ") : `No active run for ${res.conversationId}.`
          }
        ],
        structuredContent: res
      };
    }
  );
  registerAppTool(
    server2,
    "monitor",
    {
      title: "Pi Partner Dashboard",
      description: "Open or refresh the interactive Pi Partner Side Panel (aux_pane) / Full-Page dashboard. Call once immediately after starting background `execute` to keep live progress docked on the right.",
      inputSchema: {
        conversationId: z2.string().optional()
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
      const [sessions, modelsSnapshot] = await Promise.all([
        hub2.listSessions(),
        hub2.getModelsSnapshot({ includeDisabled: true })
      ]);
      const skillsSnapshot = hub2.getSkillsSnapshot({ conversationId });
      const activeRaw = hub2.getStatus(conversationId, void 0, { includeRuns: true });
      const active = activeRaw ? compactStatusPayload(activeRaw, false) : void 0;
      const runs = hub2.getConversationRuns(conversationId).map(stripRunForList);
      const branchesSnapshot = hub2.listBranches(conversationId);
      const worktreeMode = hub2.getWorktreeMode();
      const uiLanguage = hub2.getUiLanguage();
      const worktrees = hub2.listWorktrees(conversationId);
      const inspect = hub2.inspectSync(conversationId);
      const version = getRunningVersion();
      return {
        content: [
          {
            type: "text",
            text: `Pi Partner Dashboard v${version} (${sessions.length} session(s), branch=${branchesSnapshot.activeBranchId}, worktreeMode=${worktreeMode}, default=${modelsSnapshot.defaultModel ?? "none"}, enabled=${modelsSnapshot.enabledCount}/${modelsSnapshot.totalCount}, skills=${skillsSnapshot.loadedCount}/${skillsSnapshot.totalCount}).${active ? `
${formatRunText(active)}` : ""}`
          }
        ],
        structuredContent: {
          version,
          sessions,
          active,
          runs,
          branches: branchesSnapshot.branches,
          activeBranchId: branchesSnapshot.activeBranchId,
          worktreeMode,
          uiLanguage,
          worktrees,
          contextUsage: inspect.contextUsage,
          skills: skillsSnapshot,
          models: modelsSnapshot.models,
          defaultModel: modelsSnapshot.defaultModel,
          defaultSource: modelsSnapshot.defaultSource,
          defaultThinkingLevel: modelsSnapshot.defaultThinkingLevel,
          enabledCount: modelsSnapshot.enabledCount,
          totalCount: modelsSnapshot.totalCount
        }
      };
    }
  );
}

// src/mcp/management-tools.ts
import { z as z3 } from "zod";
function registerManagementTools(server2, hub2) {
  server2.registerTool(
    "sessions",
    {
      title: "Manage Pi Partner Sessions",
      description: "List mapped sessions, inspect synced context/branches/worktrees, compact or queue compaction, reset, fork/switch/delete warm branches, and manage or apply Git worktrees.",
      inputSchema: {
        action: z3.enum([
          "list",
          "inspect",
          "compact",
          "cancel_compact",
          "reset",
          "branches",
          "fork",
          "switch_branch",
          "delete_branch",
          "set_worktree_mode",
          "get_ui_language",
          "set_ui_language",
          "worktrees",
          "apply_worktree",
          "cleanup_worktree"
        ]),
        conversationId: z3.string().optional(),
        branchId: z3.string().optional().describe("Target branch ID for compact, reset, switch_branch, delete_branch"),
        fromBranchId: z3.string().optional().describe("Source branch ID to fork from (defaults to active branch)"),
        label: z3.string().optional().describe("Human-readable label for a newly forked branch"),
        queueIfRunning: z3.boolean().optional().describe("For action='compact': queue compaction after active run finishes"),
        worktreeMode: WORKTREE_MODE_ENUM.optional().describe("Global worktree policy for action='set_worktree_mode'"),
        uiLanguage: UI_LANGUAGE_ENUM.optional().describe("Global UI language ('en' or 'zh') for action='set_ui_language'"),
        runId: z3.string().optional().describe("Worktree run ID for action='apply_worktree' or 'cleanup_worktree'"),
        cleanupAfter: z3.boolean().optional().describe("For action='apply_worktree': remove worktree immediately after clean apply"),
        force: z3.boolean().optional().describe("For action='cleanup_worktree': force cleanup")
      }
    },
    async ({
      action,
      conversationId,
      branchId,
      fromBranchId,
      label,
      queueIfRunning,
      worktreeMode,
      uiLanguage,
      runId,
      cleanupAfter,
      force
    }) => {
      if (action === "list") {
        const sessions = await hub2.listSessions();
        return {
          content: [{ type: "text", text: JSON.stringify(sessions, null, 2) }],
          structuredContent: { sessions, uiLanguage: hub2.getUiLanguage() }
        };
      }
      if (action === "inspect") {
        const info = hub2.inspectSync(conversationId);
        return {
          content: [{ type: "text", text: JSON.stringify(info, null, 2) }],
          structuredContent: info
        };
      }
      if (action === "compact") {
        const res2 = await hub2.compact(conversationId, { branchId, queueIfRunning });
        const text = res2.queued ? `Queued compaction for ${res2.conversationId} (${res2.branchId}) after current run completes.` : `Compacted ${res2.conversationId} (${res2.branchId}, ${res2.tokensBefore} tokens).`;
        return {
          content: [{ type: "text", text }],
          structuredContent: res2
        };
      }
      if (action === "cancel_compact") {
        const res2 = hub2.cancelQueuedCompact(conversationId, branchId);
        return {
          content: [
            {
              type: "text",
              text: res2.cancelled ? `Cancelled queued compaction for ${res2.conversationId} (${res2.branchId}).` : `No queued compaction for ${res2.conversationId} (${res2.branchId}).`
            }
          ],
          structuredContent: res2
        };
      }
      if (action === "branches") {
        const res2 = hub2.listBranches(conversationId);
        return {
          content: [{ type: "text", text: formatBranchesText(res2.conversationId, res2.activeBranchId, res2.branches) }],
          structuredContent: res2
        };
      }
      if (action === "fork") {
        const created = hub2.forkBranch(conversationId, { fromBranchId, label });
        return {
          content: [
            {
              type: "text",
              text: `Forked branch ${created.branchId} ("${created.label}") from ${created.parentBranchId ?? "main"} in ${created.conversationId}.`
            }
          ],
          structuredContent: created
        };
      }
      if (action === "switch_branch") {
        if (!branchId) throw new Error("branchId is required for sessions action='switch_branch'.");
        const switched = hub2.switchBranch(conversationId, branchId);
        return {
          content: [
            {
              type: "text",
              text: `Switched active branch of ${switched.conversationId} to ${switched.branchId} ("${switched.label}").`
            }
          ],
          structuredContent: switched
        };
      }
      if (action === "delete_branch") {
        if (!branchId) throw new Error("branchId is required for sessions action='delete_branch'.");
        const deleted = hub2.deleteBranch(conversationId, branchId);
        return {
          content: [
            {
              type: "text",
              text: `Deleted branch ${branchId} from ${deleted.conversationId} (active=${deleted.activeBranchId}).`
            }
          ],
          structuredContent: deleted
        };
      }
      if (action === "set_worktree_mode") {
        if (!worktreeMode) throw new Error("worktreeMode is required for sessions action='set_worktree_mode'.");
        const res2 = hub2.setWorktreeMode(worktreeMode);
        return {
          content: [{ type: "text", text: `Global worktree mode set to ${res2.worktreeMode}.` }],
          structuredContent: res2
        };
      }
      if (action === "get_ui_language") {
        const current = hub2.getUiLanguage();
        return {
          content: [{ type: "text", text: `UI language is ${current}.` }],
          structuredContent: { uiLanguage: current }
        };
      }
      if (action === "set_ui_language") {
        if (!uiLanguage) throw new Error("uiLanguage is required for sessions action='set_ui_language'.");
        const res2 = hub2.setUiLanguage(uiLanguage);
        return {
          content: [{ type: "text", text: `Global UI language set to ${res2.uiLanguage}.` }],
          structuredContent: res2
        };
      }
      if (action === "worktrees") {
        const worktrees = hub2.listWorktrees(conversationId);
        return {
          content: [{ type: "text", text: formatWorktreesText(worktrees) }],
          structuredContent: { worktrees }
        };
      }
      if (action === "apply_worktree") {
        if (!runId) throw new Error("runId is required for sessions action='apply_worktree'.");
        const res2 = hub2.applyWorktree(runId, { cleanupAfter });
        return {
          content: [{ type: "text", text: res2.message }],
          structuredContent: res2
        };
      }
      if (action === "cleanup_worktree") {
        if (!runId) throw new Error("runId is required for sessions action='cleanup_worktree'.");
        const res2 = hub2.cleanupWorktree(runId, { force });
        return {
          content: [{ type: "text", text: `Cleaned up worktree for run ${runId}.` }],
          structuredContent: res2
        };
      }
      const res = hub2.reset(conversationId, branchId);
      return {
        content: [{ type: "text", text: `Reset Pi Partner session for ${res.conversationId}.` }],
        structuredContent: res
      };
    }
  );
  server2.registerTool(
    "models",
    {
      title: "Manage Pi Partner Models",
      description: "List models from ~/.pi/agent/, configure the global default model/thinking level, set or clear a per-conversation model override, or enable/disable models in the model list.",
      inputSchema: {
        action: z3.enum(["list", "set_default", "set", "use_default", "set_enabled"]),
        conversationId: z3.string().optional().describe("Conversation UUID (used for action='set' and 'use_default')"),
        provider: z3.string().optional().describe("Pi provider ID"),
        model: z3.string().optional().describe("Model ID or provider/model key"),
        thinkingLevel: THINKING_LEVEL_ENUM.optional().describe("Thinking level override or default"),
        includeDisabled: z3.boolean().optional().describe("Include disabled models when action='list'"),
        enabled: z3.boolean().optional().describe("Enable/disable target model or provider for action='set_enabled'"),
        enable: z3.array(z3.string()).optional().describe("Model keys/IDs to enable for action='set_enabled'"),
        disable: z3.array(z3.string()).optional().describe("Model keys/IDs to disable for action='set_enabled'"),
        enabledModels: z3.array(z3.string()).optional().describe("Exact allowlist of model keys/IDs to keep enabled"),
        disabledModels: z3.array(z3.string()).optional().describe("Exact list of model keys/IDs to disable")
      }
    },
    async ({
      action,
      conversationId,
      provider,
      model,
      thinkingLevel,
      includeDisabled,
      enabled,
      enable,
      disable,
      enabledModels,
      disabledModels
    }) => {
      if (action === "list") {
        const snapshot = await hub2.getModelsSnapshot({ includeDisabled });
        return {
          content: [{ type: "text", text: formatModelsListText(snapshot, includeDisabled) }],
          structuredContent: snapshot
        };
      }
      if (action === "set_default") {
        const res2 = await hub2.setDefaultModel({ provider, model, thinkingLevel });
        const autoNote = res2.autoEnabled ? " (auto-enabled in model list)" : "";
        return {
          content: [
            {
              type: "text",
              text: `Global default model set to ${res2.defaultModel ?? "none"} (thinking=${res2.defaultThinkingLevel})${autoNote}.`
            }
          ],
          structuredContent: res2
        };
      }
      if (action === "set") {
        if (!model) {
          throw new Error("model (with optional provider or provider/model key) is required for models action='set'.");
        }
        const res2 = await hub2.setModel(conversationId, provider, model, thinkingLevel);
        return {
          content: [
            {
              type: "text",
              text: `Switched conversation ${res2.conversationId} to custom override ${res2.model} (thinking=${res2.thinkingLevel}).`
            }
          ],
          structuredContent: res2
        };
      }
      if (action === "use_default") {
        const res2 = await hub2.clearSessionModel(conversationId);
        return {
          content: [
            {
              type: "text",
              text: `Conversation ${res2.conversationId} now follows global default ${res2.model ?? "none"} (thinking=${res2.thinkingLevel}).`
            }
          ],
          structuredContent: res2
        };
      }
      const res = await hub2.setEnabledModels({
        provider,
        model,
        enabled,
        enable,
        disable,
        enabledModels,
        disabledModels
      });
      const notes = [];
      if (res.defaultChangedTo === null) notes.push("global default cleared (no enabled models left)");
      else if (res.defaultChangedTo) notes.push(`global default switched to ${res.defaultChangedTo}`);
      if (res.clearedOverrides.length > 0) notes.push(`cleared ${res.clearedOverrides.length} session override(s)`);
      const suffix = notes.length > 0 ? ` (${notes.join("; ")})` : "";
      return {
        content: [
          {
            type: "text",
            text: `Updated enabled models: ${res.enabledCount}/${res.totalCount} enabled${suffix}.`
          }
        ],
        structuredContent: res
      };
    }
  );
  server2.registerTool(
    "update",
    {
      title: "Check or Install Pi Partner Updates",
      description: "Check GitHub Releases for a newer Pi Partner version or download, verify, and install an upgrade.",
      inputSchema: {
        action: z3.enum(["check", "install"]),
        force: z3.boolean().optional().describe("Bypass cache on check or force reinstall of the latest release")
      },
      _meta: {
        ui: { visibility: ["app"] }
      }
    },
    async ({ action, force }, extra) => {
      if (action === "check") {
        const res2 = await checkForUpdate({ force, signal: extra.signal });
        return {
          content: [{ type: "text", text: formatUpdateCheckText(res2) }],
          structuredContent: res2
        };
      }
      const progressToken = extra._meta?.progressToken;
      const onProgress = progressToken !== void 0 ? ({ progress, total, message }) => {
        void extra.sendNotification({
          method: "notifications/progress",
          params: {
            progressToken,
            progress,
            total,
            message
          }
        }).catch(() => void 0);
      } : void 0;
      const res = await installUpdate({
        force,
        hasActiveRuns: () => hub2.hasActiveRuns(),
        signal: extra.signal,
        onProgress
      });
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
}

// src/runtime-config.ts
import fs4 from "node:fs";
import path4 from "node:path";
function isWorktreeMode(v) {
  return v === "smart" || v === "in_place" || v === "always";
}
function isUiLanguage(v) {
  return v === "en" || v === "zh";
}
function injectUiLanguageIntoHtml(html, lang) {
  const htmlLang = lang === "zh" ? "zh-CN" : "en";
  return html.replace(/<html\b[^>]*>/i, `<html lang="${htmlLang}" data-ui-lang="${lang}">`);
}
function readJsonObject(filePath) {
  if (!fs4.existsSync(filePath)) return void 0;
  try {
    const parsed = JSON.parse(fs4.readFileSync(filePath, "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed;
    }
  } catch {
  }
  return void 0;
}
function writeJsonAtomic(filePath, data) {
  fs4.mkdirSync(path4.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    fs4.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs4.renameSync(tmp, filePath);
  } catch (err) {
    try {
      if (fs4.existsSync(tmp)) fs4.unlinkSync(tmp);
    } catch {
    }
    throw err;
  }
}
var RuntimeConfigStore = class {
  configPath;
  constructor(paths) {
    this.configPath = path4.join(paths.dataDir, "runtime-config.json");
  }
  read() {
    const raw = readJsonObject(this.configPath);
    const worktreeMode = raw && isWorktreeMode(raw.worktreeMode) ? raw.worktreeMode : "smart";
    const uiLanguage = raw && isUiLanguage(raw.uiLanguage) ? raw.uiLanguage : "en";
    return {
      version: 1,
      worktreeMode,
      uiLanguage
    };
  }
  setWorktreeMode(mode) {
    if (!isWorktreeMode(mode)) {
      throw new Error(`Invalid worktreeMode: ${String(mode)}. Expected smart, in_place, or always.`);
    }
    const current = this.read();
    const next = {
      version: 1,
      worktreeMode: mode,
      uiLanguage: current.uiLanguage
    };
    writeJsonAtomic(this.configPath, next);
    return this.read();
  }
  setUiLanguage(lang) {
    if (!isUiLanguage(lang)) {
      throw new Error(`Invalid uiLanguage: ${String(lang)}. Expected en or zh.`);
    }
    const current = this.read();
    const next = {
      version: 1,
      worktreeMode: current.worktreeMode,
      uiLanguage: lang
    };
    writeJsonAtomic(this.configPath, next);
    return this.read();
  }
};

// src/session-hub.ts
import { randomUUID as randomUUID2 } from "node:crypto";
import fs16 from "node:fs";
import path13 from "node:path";
import {
  createAgentSession,
  SessionManager as SessionManager4
} from "@earendil-works/pi-coding-agent";

// src/antigravity-skills.ts
import crypto2 from "node:crypto";
import fs5 from "node:fs";
import os2 from "node:os";
import path5 from "node:path";
var WORKSPACE_DOT_DIRS = [".agents", ".agent", "_agents", "_agent"];
function safeRealpath(p) {
  try {
    return fs5.realpathSync(p);
  } catch {
    return path5.resolve(p);
  }
}
function toPosix(p) {
  return p.split(path5.sep).join("/");
}
function stripQuotes(val) {
  if (val.length >= 2) {
    if (val.startsWith('"') && val.endsWith('"')) {
      return val.slice(1, -1).replace(/\\n/g, "\n").replace(/\\"/g, '"').replace(/\\\\/g, "\\");
    }
    if (val.startsWith("'") && val.endsWith("'")) {
      return val.slice(1, -1).replace(/''/g, "'");
    }
  }
  return val;
}
function parseScalarValue(raw) {
  const trimmed = raw.trim();
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (trimmed === "null" || trimmed === "~") return null;
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed) && !/^0\d+/.test(trimmed)) {
    return Number(trimmed);
  }
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    const inner = trimmed.slice(1, -1).trim();
    if (!inner) return [];
    return inner.split(",").map((part) => parseScalarValue(part));
  }
  return stripQuotes(trimmed);
}
function foldBlockScalar(lines, style, chomp) {
  let end = lines.length;
  while (end > 0 && lines[end - 1].trim() === "") {
    end--;
  }
  const trailingBlanks = lines.length - end;
  const active = lines.slice(0, end);
  let minIndent = Number.POSITIVE_INFINITY;
  for (const line of active) {
    if (line.trim() === "") continue;
    const indentMatch = line.match(/^[ \t]*/);
    const len = indentMatch ? indentMatch[0].length : 0;
    if (len < minIndent) minIndent = len;
  }
  if (!Number.isFinite(minIndent)) minIndent = 0;
  const stripped = active.map((line) => line.trim() === "" ? "" : line.slice(minIndent));
  let joined;
  if (style === "|") {
    joined = stripped.join("\n");
  } else {
    const paragraphs = [];
    let current = [];
    for (const line of stripped) {
      if (line === "") {
        if (current.length > 0) {
          paragraphs.push(current.join(" "));
          current = [];
        } else if (paragraphs.length > 0) {
          paragraphs.push("");
        }
      } else {
        current.push(line.trim());
      }
    }
    if (current.length > 0) {
      paragraphs.push(current.join(" "));
    }
    joined = paragraphs.join("\n\n");
  }
  if (chomp === "+" && trailingBlanks > 0) {
    return `${joined}${"\n".repeat(trailingBlanks)}`;
  }
  return joined;
}
function parseSkillMarkdown(raw) {
  const clean = raw.replace(/^\uFEFF/, "");
  const match = clean.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n([\s\S]*))?$/);
  if (!match) {
    const emptyMatch = clean.match(/^---\r?\n---(?:\r?\n([\s\S]*))?$/);
    return {
      frontmatter: {},
      description: "",
      disableModelInvocation: false,
      body: (emptyMatch ? emptyMatch[1] ?? "" : clean).trim()
    };
  }
  const yamlBlock = match[1];
  const body = (match[2] ?? "").trim();
  const lines = yamlBlock.split(/\r?\n/);
  const frontmatter = {};
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim() || line.trimStart().startsWith("#")) {
      i++;
      continue;
    }
    const keyMatch = line.match(/^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/);
    if (!keyMatch) {
      i++;
      continue;
    }
    const key = keyMatch[1];
    const rest = keyMatch[2].trim();
    const blockMatch = rest.match(/^([>|])([-+]?)\d*$/);
    if (blockMatch) {
      const style = blockMatch[1];
      const chomp = blockMatch[2] || "";
      const blockLines = [];
      i++;
      while (i < lines.length) {
        const next = lines[i];
        if (next.trim() === "" || /^[ \t]+/.test(next)) {
          blockLines.push(next);
          i++;
        } else {
          break;
        }
      }
      frontmatter[key] = foldBlockScalar(blockLines, style, chomp);
      continue;
    }
    if (rest === "") {
      const items = [];
      let j = i + 1;
      while (j < lines.length) {
        const next = lines[j];
        if (!next.trim() || next.trimStart().startsWith("#")) {
          j++;
          continue;
        }
        const listMatch = next.match(/^[ \t]+-\s+(.*)$/);
        if (listMatch) {
          items.push(parseScalarValue(listMatch[1]));
          j++;
        } else {
          break;
        }
      }
      if (items.length > 0) {
        frontmatter[key] = items;
        i = j;
        continue;
      }
      frontmatter[key] = "";
      i++;
      continue;
    }
    frontmatter[key] = parseScalarValue(rest);
    i++;
  }
  const name = typeof frontmatter.name === "string" && frontmatter.name.trim() ? frontmatter.name.trim() : void 0;
  const description = typeof frontmatter.description === "string" ? frontmatter.description.trim() : "";
  const disableModelInvocation = frontmatter["disable-model-invocation"] === true;
  return {
    frontmatter,
    name,
    description,
    disableModelInvocation,
    body
  };
}
function findGitRepoRoot(startDir) {
  let dir = path5.resolve(startDir);
  while (true) {
    if (fs5.existsSync(path5.join(dir, ".git"))) {
      return dir;
    }
    const parent = path5.dirname(dir);
    if (parent === dir) return void 0;
    dir = parent;
  }
}
function getWorkspaceAncestors(cwd) {
  const resolvedCwd = path5.resolve(cwd);
  const repoRoot = findGitRepoRoot(resolvedCwd);
  if (!repoRoot) return [resolvedCwd];
  const ancestors = [];
  let dir = resolvedCwd;
  while (true) {
    ancestors.push(dir);
    if (dir === repoRoot) break;
    const parent = path5.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return ancestors;
}
function readJsonSafe(filePath, warnings) {
  if (!fs5.existsSync(filePath)) return void 0;
  try {
    return JSON.parse(fs5.readFileSync(filePath, "utf8"));
  } catch (err) {
    warnings.push(`Malformed JSON in ${filePath}: ${err instanceof Error ? err.message : String(err)}`);
    return void 0;
  }
}
function loadGlobalPluginOverrides(configDir, warnings, trackPath) {
  const overrides = /* @__PURE__ */ new Map();
  const cfgPath = path5.join(configDir, "config.json");
  if (!fs5.existsSync(cfgPath)) return overrides;
  trackPath(cfgPath);
  const raw = readJsonSafe(cfgPath, warnings);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return overrides;
  const plugins = raw.plugins;
  if (!plugins || typeof plugins !== "object" || Array.isArray(plugins)) return overrides;
  for (const [key, val] of Object.entries(plugins)) {
    if (val && typeof val === "object" && "enabled" in val && typeof val.enabled === "boolean") {
      overrides.set(key, val.enabled);
    }
  }
  return overrides;
}
function findPluginManifestPath(pluginDir) {
  const candidates = [
    path5.join(pluginDir, "plugin.json"),
    path5.join(pluginDir, ".antigravity-plugin", "plugin.json"),
    path5.join(pluginDir, ".gemini-plugin", "plugin.json")
  ];
  for (const c of candidates) {
    if (fs5.existsSync(c)) return c;
  }
  return void 0;
}
function inspectPluginDir(pluginDir, pluginOverrides, selfPluginRealpath, warnings, trackPath) {
  if (!fs5.existsSync(pluginDir)) return void 0;
  try {
    if (!fs5.statSync(pluginDir).isDirectory()) return void 0;
  } catch {
    return void 0;
  }
  const manifestPath = findPluginManifestPath(pluginDir);
  if (!manifestPath) return void 0;
  trackPath(manifestPath);
  const raw = readJsonSafe(manifestPath, warnings);
  const manifest = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const dirName = path5.basename(pluginDir);
  const manifestName = typeof manifest.name === "string" && manifest.name.trim() ? manifest.name.trim() : void 0;
  const cfgOverride = pluginOverrides.get(dirName);
  const manifestDisabled = manifest.disabled === true;
  const enabled = typeof cfgOverride === "boolean" ? cfgOverride : !manifestDisabled;
  const mcpJson = path5.join(pluginDir, "mcp.json");
  const mcpConfigJson = path5.join(pluginDir, "mcp_config.json");
  if (fs5.existsSync(mcpJson)) trackPath(mcpJson);
  if (fs5.existsSync(mcpConfigJson)) trackPath(mcpConfigJson);
  const hasMcp = fs5.existsSync(mcpJson) || fs5.existsSync(mcpConfigJson);
  const isSelfPlugin = manifestName === "pi-partner" || safeRealpath(pluginDir) === selfPluginRealpath;
  const skillRoots = [];
  const defaultSkillsDir = path5.join(pluginDir, "skills");
  if (fs5.existsSync(defaultSkillsDir)) {
    skillRoots.push(defaultSkillsDir);
  }
  if (typeof manifest.skills === "string" && manifest.skills.trim()) {
    const extra = path5.resolve(pluginDir, manifest.skills.trim());
    if (fs5.existsSync(extra) && !skillRoots.includes(extra)) skillRoots.push(extra);
  } else if (Array.isArray(manifest.skills)) {
    for (const item of manifest.skills) {
      if (typeof item !== "string" || !item.trim()) continue;
      const resolved = path5.resolve(pluginDir, item.trim());
      if (fs5.existsSync(resolved) && !skillRoots.includes(resolved)) skillRoots.push(resolved);
    }
  }
  return {
    dirName,
    pluginDir,
    manifestName,
    enabled,
    hasMcp,
    isSelfPlugin,
    skillRoots
  };
}
function matchesLiteralFilter(itemDir, entryRoot, pattern, isEntryIncludeOnly) {
  const trimmed = pattern.trim();
  if (!trimmed) return false;
  if (isEntryIncludeOnly && (trimmed.startsWith("/") || trimmed.includes(".."))) {
    return false;
  }
  if (!trimmed.includes("/")) {
    return path5.basename(itemDir) === trimmed;
  }
  const normalizedPattern = toPosix(trimmed);
  if (isEntryIncludeOnly) {
    const rel = toPosix(path5.relative(entryRoot, itemDir));
    return rel === normalizedPattern;
  }
  const normalizedItem = `/${toPosix(path5.resolve(itemDir))}`;
  if (normalizedPattern.startsWith("/")) {
    return normalizedItem.endsWith(normalizedPattern);
  }
  return normalizedItem.endsWith(normalizedPattern);
}
function passesEntryFilters(itemDir, entryRoot, includeOnly, exclude, isEntryIncludeOnly) {
  if (exclude && exclude.some((pat) => matchesLiteralFilter(itemDir, entryRoot, pat, false))) {
    return false;
  }
  if (includeOnly && includeOnly.length > 0) {
    return includeOnly.some((pat) => matchesLiteralFilter(itemDir, entryRoot, pat, isEntryIncludeOnly));
  }
  return true;
}
function resolveConfiguredPath(rawPath, baseDir, repoRoot) {
  const trimmed = rawPath.trim();
  if (trimmed === "~") return os2.homedir();
  if (trimmed.startsWith("~/")) return path5.join(os2.homedir(), trimmed.slice(2));
  if (path5.isAbsolute(trimmed)) return path5.resolve(trimmed);
  const fromBase = path5.resolve(baseDir, trimmed);
  if (fs5.existsSync(fromBase) || !repoRoot) return fromBase;
  const fromRepo = path5.resolve(repoRoot, trimmed);
  return fs5.existsSync(fromRepo) ? fromRepo : fromBase;
}
function readCandidateFromSkillFile(skillFile, tier, plugin, warnings, trackPath) {
  if (!fs5.existsSync(skillFile)) return void 0;
  try {
    if (!fs5.statSync(skillFile).isFile()) return void 0;
  } catch {
    return void 0;
  }
  trackPath(skillFile);
  let rawContent = "";
  try {
    rawContent = fs5.readFileSync(skillFile, "utf8");
  } catch (err) {
    warnings.push(`Failed to read skill ${skillFile}: ${err instanceof Error ? err.message : String(err)}`);
    return void 0;
  }
  const parsed = parseSkillMarkdown(rawContent);
  const dirPath = path5.dirname(skillFile);
  const name = parsed.name || path5.basename(dirPath);
  if (!parsed.description) {
    warnings.push(`Skipped skill without description: ${skillFile}`);
    return void 0;
  }
  return {
    name,
    description: parsed.description,
    filePath: path5.resolve(skillFile),
    dirPath: path5.resolve(dirPath),
    rawContent,
    body: parsed.body,
    frontmatter: parsed.frontmatter,
    disableModelInvocation: parsed.disableModelInvocation,
    tier,
    ...plugin ? {
      pluginName: plugin.manifestName || plugin.dirName,
      pluginDir: plugin.pluginDir,
      pluginHasMcp: plugin.hasMcp,
      pluginEnabled: plugin.enabled,
      isSelfPlugin: plugin.isSelfPlugin
    } : {}
  };
}
function scanSkillsDirectory(skillsDir, tier, plugin, warnings, trackPath, filter) {
  if (!fs5.existsSync(skillsDir)) return [];
  try {
    if (!fs5.statSync(skillsDir).isDirectory()) return [];
  } catch {
    return [];
  }
  trackPath(skillsDir);
  const directSkill = path5.join(skillsDir, "SKILL.md");
  if (fs5.existsSync(directSkill)) {
    if (!filter || passesEntryFilters(skillsDir, filter.entryRoot, filter.includeOnly, filter.exclude, filter.isEntryIncludeOnly)) {
      const item = readCandidateFromSkillFile(directSkill, tier, plugin, warnings, trackPath);
      return item ? [item] : [];
    }
    return [];
  }
  const out = [];
  let entries;
  try {
    entries = fs5.readdirSync(skillsDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return [];
  }
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const subDir = path5.join(skillsDir, entry.name);
    let isDir = entry.isDirectory();
    if (entry.isSymbolicLink()) {
      try {
        isDir = fs5.statSync(subDir).isDirectory();
      } catch {
        continue;
      }
    }
    if (!isDir) continue;
    if (filter && !passesEntryFilters(subDir, filter.entryRoot, filter.includeOnly, filter.exclude, filter.isEntryIncludeOnly)) {
      continue;
    }
    const skillFile = path5.join(subDir, "SKILL.md");
    const candidate = readCandidateFromSkillFile(skillFile, tier, plugin, warnings, trackPath);
    if (candidate) out.push(candidate);
  }
  return out;
}
function scanPluginSkills(plugin, tier, warnings, trackPath) {
  const out = [];
  for (const root of plugin.skillRoots) {
    out.push(...scanSkillsDirectory(root, tier, plugin, warnings, trackPath));
  }
  return out;
}
function scanPluginsDirectory(pluginsDir, tier, pluginOverrides, selfPluginRealpath, warnings, trackPath, filter) {
  if (!fs5.existsSync(pluginsDir)) return [];
  try {
    if (!fs5.statSync(pluginsDir).isDirectory()) return [];
  } catch {
    return [];
  }
  trackPath(pluginsDir);
  if (findPluginManifestPath(pluginsDir)) {
    if (filter && !passesEntryFilters(pluginsDir, filter.entryRoot, filter.includeOnly, filter.exclude, filter.isEntryIncludeOnly)) {
      return [];
    }
    const meta = inspectPluginDir(pluginsDir, pluginOverrides, selfPluginRealpath, warnings, trackPath);
    return meta ? scanPluginSkills(meta, tier, warnings, trackPath) : [];
  }
  let entries;
  try {
    entries = fs5.readdirSync(pluginsDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return [];
  }
  const out = [];
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const pluginDir = path5.join(pluginsDir, entry.name);
    if (filter && !passesEntryFilters(pluginDir, filter.entryRoot, filter.includeOnly, filter.exclude, filter.isEntryIncludeOnly)) {
      continue;
    }
    const meta = inspectPluginDir(pluginDir, pluginOverrides, selfPluginRealpath, warnings, trackPath);
    if (meta) {
      out.push(...scanPluginSkills(meta, tier, warnings, trackPath));
    }
  }
  return out;
}
function resolveJsonConfigFile(opts) {
  const {
    kind,
    configPath,
    baseDir,
    repoRoot,
    tier,
    pluginOverrides,
    selfPluginRealpath,
    visitedConfigs,
    warnings,
    trackPath
  } = opts;
  if (!fs5.existsSync(configPath)) return [];
  const real = safeRealpath(configPath);
  if (visitedConfigs.has(real)) {
    warnings.push(`Detected cyclic ${kind}.json inherits reference: ${configPath}`);
    return [];
  }
  visitedConfigs.add(real);
  trackPath(configPath);
  const parsed = readJsonSafe(configPath, warnings);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return [];
  }
  const cfg = parsed;
  const topExcludes = Array.isArray(cfg.exclude) ? cfg.exclude.filter((x) => typeof x === "string") : [];
  const collected = [];
  if (Array.isArray(cfg.inherits)) {
    for (const inh of cfg.inherits) {
      if (!inh || typeof inh.path !== "string" || !inh.path.trim()) continue;
      const inheritedFile = resolveConfiguredPath(inh.path, baseDir, repoRoot);
      if (!fs5.existsSync(inheritedFile)) {
        warnings.push(`Missing inherited ${kind}.json path: ${inheritedFile}`);
        continue;
      }
      const childItems = resolveJsonConfigFile({
        kind,
        configPath: inheritedFile,
        baseDir: path5.dirname(inheritedFile),
        repoRoot,
        tier,
        pluginOverrides,
        selfPluginRealpath,
        visitedConfigs,
        warnings,
        trackPath
      });
      const inc = Array.isArray(inh.include_only) ? inh.include_only : void 0;
      const exc = Array.isArray(inh.exclude) ? inh.exclude : void 0;
      for (const item of childItems) {
        const targetDir = kind === "plugins" && item.pluginDir ? item.pluginDir : item.dirPath;
        if (passesEntryFilters(targetDir, path5.dirname(targetDir), inc, exc, false)) {
          collected.push(item);
        }
      }
    }
  }
  if (Array.isArray(cfg.entries)) {
    for (const entry of cfg.entries) {
      if (!entry || typeof entry.path !== "string" || !entry.path.trim()) continue;
      const entryDir = resolveConfiguredPath(entry.path, baseDir, repoRoot);
      if (!fs5.existsSync(entryDir)) {
        warnings.push(`Configured ${kind}.json entry path does not exist: ${entryDir}`);
        continue;
      }
      const inc = Array.isArray(entry.include_only) ? entry.include_only : void 0;
      const exc = Array.isArray(entry.exclude) ? entry.exclude : void 0;
      if (kind === "skills") {
        collected.push(
          ...scanSkillsDirectory(entryDir, tier, void 0, warnings, trackPath, {
            entryRoot: entryDir,
            includeOnly: inc,
            exclude: exc,
            isEntryIncludeOnly: true
          })
        );
      } else {
        collected.push(
          ...scanPluginsDirectory(entryDir, tier, pluginOverrides, selfPluginRealpath, warnings, trackPath, {
            entryRoot: entryDir,
            includeOnly: inc,
            exclude: exc,
            isEntryIncludeOnly: true
          })
        );
      }
    }
  }
  if (topExcludes.length === 0) return collected;
  return collected.filter((item) => {
    const targetDir = kind === "plugins" && item.pluginDir ? item.pluginDir : item.dirPath;
    return passesEntryFilters(targetDir, path5.dirname(targetDir), void 0, topExcludes, false);
  });
}
function computeFingerprint(cwd, configDir, trackedPaths) {
  const hash = crypto2.createHash("sha256");
  hash.update(`cwd=${path5.resolve(cwd)}
configDir=${path5.resolve(configDir)}
`);
  const uniqueSorted = [...new Set([...trackedPaths].map((p) => path5.resolve(p)))].sort();
  for (const filePath of uniqueSorted) {
    try {
      const stat = fs5.statSync(filePath);
      hash.update(`${filePath}:${stat.size}:${Math.trunc(stat.mtimeMs)}
`);
    } catch {
      hash.update(`${filePath}:missing
`);
    }
  }
  return hash.digest("hex");
}
function discoverAntigravitySkills(options) {
  const cwd = path5.resolve(options.cwd);
  const configDir = path5.resolve(options.configDir || getAntigravityConfigDir());
  const selfPluginRealpath = safeRealpath(options.selfPluginRoot || getPluginRootDir());
  const warnings = [];
  const trackedPaths = new Set(options.extraFingerprintFiles ?? []);
  const trackPath = (p) => trackedPaths.add(p);
  const pluginOverrides = loadGlobalPluginOverrides(configDir, warnings, trackPath);
  const repoRoot = findGitRepoRoot(cwd);
  const ancestors = getWorkspaceAncestors(cwd);
  const candidates = [];
  for (const ancestor of ancestors) {
    for (const dotDir of WORKSPACE_DOT_DIRS) {
      const root = path5.join(ancestor, dotDir);
      if (!fs5.existsSync(root)) continue;
      candidates.push(...scanSkillsDirectory(path5.join(root, "skills"), "workspace-dir", void 0, warnings, trackPath));
      candidates.push(
        ...scanPluginsDirectory(
          path5.join(root, "plugins"),
          "workspace-plugin",
          pluginOverrides,
          selfPluginRealpath,
          warnings,
          trackPath
        )
      );
    }
  }
  const visitedWorkspaceConfigs = /* @__PURE__ */ new Set();
  for (const ancestor of ancestors) {
    for (const dotDir of WORKSPACE_DOT_DIRS) {
      const root = path5.join(ancestor, dotDir);
      if (!fs5.existsSync(root)) continue;
      candidates.push(
        ...resolveJsonConfigFile({
          kind: "skills",
          configPath: path5.join(root, "skills.json"),
          baseDir: ancestor,
          repoRoot,
          tier: "workspace-config",
          pluginOverrides,
          selfPluginRealpath,
          visitedConfigs: visitedWorkspaceConfigs,
          warnings,
          trackPath
        })
      );
      candidates.push(
        ...resolveJsonConfigFile({
          kind: "plugins",
          configPath: path5.join(root, "plugins.json"),
          baseDir: ancestor,
          repoRoot,
          tier: "workspace-config",
          pluginOverrides,
          selfPluginRealpath,
          visitedConfigs: visitedWorkspaceConfigs,
          warnings,
          trackPath
        })
      );
    }
  }
  candidates.push(...scanSkillsDirectory(path5.join(configDir, "skills"), "global-dir", void 0, warnings, trackPath));
  candidates.push(
    ...scanPluginsDirectory(
      path5.join(configDir, "plugins"),
      "global-plugin",
      pluginOverrides,
      selfPluginRealpath,
      warnings,
      trackPath
    )
  );
  const visitedGlobalConfigs = /* @__PURE__ */ new Set();
  candidates.push(
    ...resolveJsonConfigFile({
      kind: "skills",
      configPath: path5.join(configDir, "skills.json"),
      baseDir: configDir,
      repoRoot,
      tier: "global-config",
      pluginOverrides,
      selfPluginRealpath,
      visitedConfigs: visitedGlobalConfigs,
      warnings,
      trackPath
    })
  );
  candidates.push(
    ...resolveJsonConfigFile({
      kind: "plugins",
      configPath: path5.join(configDir, "plugins.json"),
      baseDir: configDir,
      repoRoot,
      tier: "global-config",
      pluginOverrides,
      selfPluginRealpath,
      visitedConfigs: visitedGlobalConfigs,
      warnings,
      trackPath
    })
  );
  const fingerprint = computeFingerprint(cwd, configDir, trackedPaths);
  return {
    cwd,
    configDir,
    candidates,
    fingerprint,
    warnings
  };
}

// src/hub/branch-store.ts
import { randomUUID } from "node:crypto";
import fs9 from "node:fs";
import path7 from "node:path";
import { SessionManager as SessionManager2 } from "@earendil-works/pi-coding-agent";

// src/hub/session-helpers.ts
import fs8 from "node:fs";
import { SessionManager } from "@earendil-works/pi-coding-agent";

// src/skill-filter.ts
import fs6 from "node:fs";
var BUILTIN_HOST_SKILL_NAMES = /* @__PURE__ */ new Set([
  "generative_ui",
  "generative-ui",
  "agy-customizations",
  "antigravity-guide",
  "antigravity_guide",
  "migrate-workflows",
  "run-workflow"
]);
var BALANCED_HOST_SIGNALS = [
  { label: "mcp_pi-partner_*", pattern: /\bmcp_pi-partner_[a-z0-9_]+\b/i },
  { label: "call_mcp_tool", pattern: /\bcall_mcp_tool\b/ },
  { label: "mcp_tool_reference", pattern: /\bmcp_[a-z0-9-]+_[a-z0-9_]+\b/i },
  { label: "invoke_subagent", pattern: /\binvoke_subagent\b/ },
  { label: "define_subagent", pattern: /\bdefine_subagent\b/ },
  { label: "manage_subagents", pattern: /\bmanage_subagents\b/ },
  { label: "exit_plan_mode", pattern: /\bexit_plan_mode\b/ },
  { label: "enter_plan_mode", pattern: /\benter_plan_mode\b/ },
  { label: "ask_question", pattern: /\bask_question\b/ },
  { label: "create_trigger", pattern: /\bcreate_trigger\b/ },
  { label: "update_trigger", pattern: /\bupdate_trigger\b/ },
  { label: "delete_trigger", pattern: /\bdelete_trigger\b/ },
  { label: "list_triggers", pattern: /\blist_triggers\b/ },
  { label: "generate_image", pattern: /\bgenerate_image\b/ },
  { label: "attach_project_resource", pattern: /\battach_project_resource\b/ },
  { label: "create_github_repository", pattern: /\bcreate_github_repository\b/ },
  { label: "fork_github_repository", pattern: /\bfork_github_repository\b/ },
  { label: "detach_github_repository", pattern: /\bdetach_github_repository\b/ },
  { label: "lookup_skill", pattern: /\blookup_skill\b/ },
  { label: "lookup_skills", pattern: /\blookup_skills\b/ },
  { label: "save_skill", pattern: /\bsave_skill\b/ },
  { label: "update_skill", pattern: /\bupdate_skill\b/ },
  { label: "delete_skill", pattern: /\bdelete_skill\b/ },
  { label: "get_skill_resources", pattern: /\bget_skill_resources\b/ },
  { label: "<agent-embed", pattern: /<agent-embed\b/i },
  { label: "ArtifactMetadata", pattern: /\bArtifactMetadata\b/ },
  { label: "<plugin-card", pattern: /<plugin-card\b/i },
  { label: "<credential-card", pattern: /<credential-card\b/i },
  { label: "browser_subagent", pattern: /\bbrowser_subagent\b/i },
  { label: "browser_sandbox", pattern: /\bbrowser_sandbox\b/i },
  { label: "swarm", pattern: /(?:`swarm`|\bswarm\s+tool\b)/i }
];
function safeRealpath2(filePath) {
  try {
    return fs6.realpathSync(filePath);
  } catch {
    return filePath;
  }
}
function collectMatchedSignals(candidate, rules) {
  const text = `${candidate.description}
${candidate.body}`;
  const matched = [];
  for (const rule of rules) {
    if (rule.pattern.test(text)) {
      matched.push(rule.label);
    }
  }
  return matched;
}
function parseFrontmatterDirective(fm) {
  const rawPartner = fm["pi-partner"];
  if (rawPartner === false || rawPartner === "exclude" || rawPartner === "deny" || rawPartner === "false") {
    return "exclude";
  }
  if (rawPartner === true || rawPartner === "include" || rawPartner === "allow" || rawPartner === "true") {
    return "allow";
  }
  const audience = typeof fm.audience === "string" ? fm.audience.trim().toLowerCase() : "";
  if (audience === "planner") return "exclude";
  if (audience === "executor") return "allow";
  return void 0;
}
function toAuditItem(candidate, opts) {
  return {
    name: candidate.name,
    description: candidate.description,
    filePath: candidate.filePath,
    dirPath: candidate.dirPath,
    tier: candidate.tier,
    ...candidate.pluginName ? { pluginName: candidate.pluginName } : {},
    ...candidate.pluginHasMcp !== void 0 ? { pluginHasMcp: candidate.pluginHasMcp } : {},
    eligible: opts.eligible,
    decisionLayer: opts.decisionLayer,
    reason: opts.reason,
    matchedSignals: opts.matchedSignals ?? [],
    ...opts.shadowedBy ? { shadowedBy: opts.shadowedBy } : {}
  };
}
function evaluateCandidate(candidate) {
  const balancedSignals = collectMatchedSignals(candidate, BALANCED_HOST_SIGNALS);
  const fmDirective = parseFrontmatterDirective(candidate.frontmatter);
  if (fmDirective === "exclude") {
    return toAuditItem(candidate, {
      eligible: false,
      decisionLayer: 0,
      reason: "frontmatter-exclude",
      matchedSignals: balancedSignals
    });
  }
  if (fmDirective === "allow") {
    return toAuditItem(candidate, {
      eligible: true,
      decisionLayer: 0,
      reason: "frontmatter-allow",
      matchedSignals: balancedSignals
    });
  }
  if (candidate.isSelfPlugin) {
    return toAuditItem(candidate, {
      eligible: false,
      decisionLayer: 1,
      reason: "self-plugin",
      matchedSignals: balancedSignals
    });
  }
  if (BUILTIN_HOST_SKILL_NAMES.has(candidate.name.toLowerCase())) {
    return toAuditItem(candidate, {
      eligible: false,
      decisionLayer: 1,
      reason: "builtin-host-skill",
      matchedSignals: balancedSignals
    });
  }
  if (candidate.pluginName && candidate.pluginHasMcp) {
    return toAuditItem(candidate, {
      eligible: false,
      decisionLayer: 1,
      reason: "plugin-requires-mcp",
      matchedSignals: balancedSignals
    });
  }
  if (balancedSignals.length > 0) {
    return toAuditItem(candidate, {
      eligible: false,
      decisionLayer: 2,
      reason: "host-tool-dependency",
      matchedSignals: balancedSignals
    });
  }
  if (candidate.disableModelInvocation) {
    return toAuditItem(candidate, {
      eligible: false,
      decisionLayer: 0,
      reason: "disable-model-invocation",
      matchedSignals: []
    });
  }
  return toAuditItem(candidate, {
    eligible: true,
    decisionLayer: 3,
    reason: "allowed",
    matchedSignals: []
  });
}
function evaluateAntigravitySkills(discovery) {
  const seenRealPaths = /* @__PURE__ */ new Set();
  const winnerByName = /* @__PURE__ */ new Map();
  const loaded = [];
  const excluded = [];
  for (const candidate of discovery.candidates) {
    const real = safeRealpath2(candidate.filePath);
    if (seenRealPaths.has(real)) {
      continue;
    }
    seenRealPaths.add(real);
    if (candidate.pluginName && candidate.pluginEnabled === false) {
      excluded.push(
        toAuditItem(candidate, {
          eligible: false,
          decisionLayer: 1,
          reason: "plugin-disabled"
        })
      );
      continue;
    }
    const existingWinner = winnerByName.get(candidate.name);
    if (existingWinner) {
      excluded.push(
        toAuditItem(candidate, {
          eligible: false,
          decisionLayer: 1,
          reason: "duplicate-shadowed",
          shadowedBy: existingWinner.filePath
        })
      );
      continue;
    }
    const audited = evaluateCandidate(candidate);
    winnerByName.set(candidate.name, audited);
    if (audited.eligible) {
      loaded.push(audited);
    } else {
      excluded.push(audited);
    }
  }
  return {
    cwd: discovery.cwd,
    configDir: discovery.configDir,
    fingerprint: discovery.fingerprint,
    loaded,
    excluded,
    loadedCount: loaded.length,
    excludedCount: excluded.length,
    totalCount: loaded.length + excluded.length,
    warnings: [...discovery.warnings]
  };
}

// src/translator.ts
import fs7 from "node:fs";
import path6 from "node:path";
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
  if (!fs7.existsSync(filePath)) return [];
  const steps = [];
  const lines = fs7.readFileSync(filePath, "utf8").split("\n");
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
var SKILL_TOOL_NAMES = /* @__PURE__ */ new Set(["list_skills", "lookup_skill", "lookup_skills", "get_skill_resources"]);
function formatSkillSyncNote(toolName, args, ctx) {
  if (toolName === "list_skills") {
    return void 0;
  }
  if (toolName === "lookup_skill") {
    const rawName = typeof args.skill_name === "string" ? args.skill_name : typeof args.name === "string" ? args.name : "";
    const info = ctx.eligibleByName.get(rawName.trim().toLowerCase());
    if (!info) return void 0;
    return `[Antigravity consulted skill "${info.name}" -> read ${info.filePath} for full instructions]`;
  }
  if (toolName === "lookup_skills") {
    const rawNames = Array.isArray(args.skill_names) ? args.skill_names : [];
    const lines = [];
    for (const item of rawNames) {
      if (typeof item !== "string") continue;
      const info = ctx.eligibleByName.get(item.trim().toLowerCase());
      if (info) {
        lines.push(`[Antigravity consulted skill "${info.name}" -> read ${info.filePath} for full instructions]`);
      }
    }
    return lines.length > 0 ? lines.join("\n") : void 0;
  }
  if (toolName === "get_skill_resources") {
    const rawName = typeof args.name === "string" ? args.name : typeof args.skill_name === "string" ? args.skill_name : "";
    const info = ctx.eligibleByName.get(rawName.trim().toLowerCase());
    if (!info) return void 0;
    const files = Array.isArray(args.filenames) ? args.filenames.filter((f) => typeof f === "string" && f.trim().length > 0) : [];
    const suffix = files.length > 0 ? `: ${files.join(", ")}` : "";
    return `[Antigravity consulted skill resources for "${info.name}" in ${info.dirPath}${suffix}]`;
  }
  return void 0;
}
function translateTranscriptDelta(options) {
  const { transcriptPath, artifactDirectoryPath, afterStepIndex, fallbackModel, skillSyncContext } = options;
  const artifactHashes = { ...options.prevArtifactHashes ?? {} };
  const messages = [];
  const stats = { syncedSteps: 0, mappedToolCalls: 0, skippedEchoCalls: 0, externalNotes: 0, syncedArtifacts: 0 };
  let lastStepIndex = afterStepIndex;
  if (transcriptPath && fs7.existsSync(transcriptPath)) {
    const steps = parseJsonl(transcriptPath).filter((s) => s.step_index > afterStepIndex).sort((a, b) => a.step_index - b.step_index);
    const needFull = steps.some((s) => s.truncated_fields?.includes("content"));
    const fullPath = path6.join(path6.dirname(transcriptPath), "transcript_full.jsonl");
    const fullByIdx = /* @__PURE__ */ new Map();
    if (needFull && fs7.existsSync(fullPath)) {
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
        if (skillSyncContext && SKILL_TOOL_NAMES.has(tc.name)) {
          const skillNote = formatSkillSyncNote(tc.name, args, skillSyncContext);
          if (skillNote) {
            assistantTextParts.push(skillNote);
            stats.externalNotes++;
          } else {
            stats.skippedEchoCalls++;
          }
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
  if (artifactDirectoryPath && fs7.existsSync(artifactDirectoryPath)) {
    const artifactUpdates = [];
    for (const file of fs7.readdirSync(artifactDirectoryPath)) {
      if (!file.endsWith(".md")) continue;
      const full = path6.join(artifactDirectoryPath, file);
      const stat = fs7.statSync(full);
      if (!stat.isFile()) continue;
      const sig = `${stat.size}:${Math.trunc(stat.mtimeMs)}`;
      if (artifactHashes[file] === sig) continue;
      artifactHashes[file] = sig;
      artifactUpdates.push(`### ${file}
${clipOutput(fs7.readFileSync(full, "utf8"), 6e3)}`);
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

// src/hub/session-helpers.ts
var DEFAULT_TOOLS = ["read", "bash", "edit", "write", "grep", "find", "ls"];
function resolveSkillsSnapshot(cwd) {
  const discovery = discoverAntigravitySkills({
    cwd,
    configDir: getAntigravityConfigDir(),
    selfPluginRoot: getPluginRootDir()
  });
  return evaluateAntigravitySkills(discovery);
}
function buildSkillSyncContext(snapshot) {
  const eligibleByName = /* @__PURE__ */ new Map();
  for (const item of snapshot.loaded) {
    eligibleByName.set(item.name.toLowerCase(), {
      name: item.name,
      filePath: item.filePath,
      dirPath: item.dirPath
    });
  }
  const excludedNames = /* @__PURE__ */ new Set();
  for (const item of snapshot.excluded) {
    excludedNames.add(item.name.toLowerCase());
  }
  return { eligibleByName, excludedNames };
}
function expandExplicitSkillPrompt(task, snapshot) {
  const match = task.match(/^\s*\/skill:([a-zA-Z0-9._-]+)(?:\s+([\s\S]*))?$/);
  if (!match) return task;
  const requested = match[1].toLowerCase();
  const remainder = (match[2] ?? "").trim();
  const target = snapshot.loaded.find((s) => s.name.toLowerCase() === requested) ?? snapshot.excluded.find(
    (s) => s.reason === "disable-model-invocation" && s.name.toLowerCase() === requested
  );
  if (!target) return task;
  try {
    const raw = fs8.readFileSync(target.filePath, "utf8");
    const parsed = parseSkillMarkdown(raw);
    const block = [
      `<skill name="${target.name}" location="${target.filePath}">`,
      `References are relative to ${target.dirPath}.`,
      "",
      parsed.body,
      "</skill>"
    ].join("\n");
    return remainder ? `${block}

${remainder}` : block;
  } catch {
    return task;
  }
}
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
function buildInspectSnapshot(params) {
  const sm = params.active ? params.active.session.sessionManager : "sessionManager" in params ? params.sessionManager : fs8.existsSync(params.sessionFile) ? SessionManager.open(params.sessionFile, params.sessionsDir, params.bridge?.cwd || process.cwd()) : void 0;
  const cursor = sm ? readSyncCursor(sm) : { lastSyncedStepIndex: -1, artifactHashes: {} };
  const pendingDelta = translateTranscriptDelta({
    transcriptPath: params.bridge?.transcriptPath,
    artifactDirectoryPath: params.bridge?.artifactDirectoryPath,
    afterStepIndex: cursor.lastSyncedStepIndex,
    prevArtifactHashes: cursor.artifactHashes,
    fallbackModel: params.bridge?.modelName,
    skillSyncContext: params.skillSyncContext
  });
  const persistedMessages = sm ? sm.buildSessionContext().messages : [];
  return {
    conversationId: params.cid,
    bridge: params.bridge,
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
    })),
    ...params.skillsSnapshot ? { skills: params.skillsSnapshot } : {}
  };
}

// src/hub/branch-store.ts
var MAIN_BRANCH_ID = "main";
function writeAtomicJson(filePath, data) {
  fs9.mkdirSync(path7.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs9.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf8");
    fs9.renameSync(tmp, filePath);
  } catch (err) {
    try {
      if (fs9.existsSync(tmp)) fs9.unlinkSync(tmp);
    } catch {
    }
    throw err;
  }
}
function writeTextAtomic(filePath, content) {
  fs9.mkdirSync(path7.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs9.writeFileSync(tmp, content, "utf8");
    fs9.renameSync(tmp, filePath);
  } catch (err) {
    try {
      if (fs9.existsSync(tmp)) fs9.unlinkSync(tmp);
    } catch {
    }
    throw err;
  }
}
function countSessionMessages(sessionFile) {
  if (!fs9.existsSync(sessionFile)) return 0;
  try {
    const lines = fs9.readFileSync(sessionFile, "utf8").split("\n");
    let count = 0;
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed.type === "message") count++;
      } catch {
      }
    }
    return count;
  } catch {
    return 0;
  }
}
function slugifyBranchLabel(label) {
  const raw = (label ?? "").toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 20);
  if (!raw || raw === MAIN_BRANCH_ID) return "fork";
  return raw;
}
var BranchStore = class {
  constructor(paths) {
    this.paths = paths;
    this.branchesDir = path7.join(paths.dataDir, "branches");
  }
  branchesDir;
  metaFileFor(cid) {
    return path7.join(this.branchesDir, `${safeId(cid)}.json`);
  }
  mainSessionFileFor(cid) {
    return path7.join(this.paths.sessionsDir, `${safeId(cid)}.jsonl`);
  }
  forkSessionFileFor(cid, branchId) {
    return path7.join(this.paths.sessionsDir, `${safeId(cid)}__fork_${safeId(branchId)}.jsonl`);
  }
  loadState(cid) {
    const file = this.metaFileFor(cid);
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const mainFile = this.mainSessionFileFor(cid);
    let state;
    if (fs9.existsSync(file)) {
      try {
        const parsed = JSON.parse(fs9.readFileSync(file, "utf8"));
        if (parsed && Array.isArray(parsed.branches)) {
          state = {
            version: 1,
            conversationId: cid,
            activeBranchId: typeof parsed.activeBranchId === "string" && parsed.activeBranchId ? parsed.activeBranchId : MAIN_BRANCH_ID,
            branches: parsed.branches.filter(
              (b) => Boolean(b && typeof b.branchId === "string" && typeof b.sessionFile === "string")
            )
          };
        }
      } catch {
        state = void 0;
      }
    }
    if (!state) {
      let mainMtime = now;
      if (fs9.existsSync(mainFile)) {
        try {
          mainMtime = fs9.statSync(mainFile).mtime.toISOString();
        } catch {
          mainMtime = now;
        }
      }
      state = {
        version: 1,
        conversationId: cid,
        activeBranchId: MAIN_BRANCH_ID,
        branches: [
          {
            branchId: MAIN_BRANCH_ID,
            label: "main",
            sessionFile: mainFile,
            createdAt: mainMtime,
            updatedAt: mainMtime
          }
        ]
      };
    }
    if (!state.branches.some((b) => b.branchId === MAIN_BRANCH_ID)) {
      state.branches.unshift({
        branchId: MAIN_BRANCH_ID,
        label: "main",
        sessionFile: mainFile,
        createdAt: now,
        updatedAt: now
      });
    }
    if (!state.branches.some((b) => b.branchId === state.activeBranchId)) {
      state.activeBranchId = MAIN_BRANCH_ID;
    }
    return state;
  }
  saveState(cid, state) {
    writeAtomicJson(this.metaFileFor(cid), state);
  }
  getActiveBranchId(cid) {
    return this.loadState(cid).activeBranchId;
  }
  getBranch(cid, branchId) {
    const state = this.loadState(cid);
    const targetId = branchId || state.activeBranchId;
    const found = state.branches.find((b) => b.branchId === targetId);
    if (!found) {
      throw new Error(`Branch "${targetId}" not found for conversation ${cid}.`);
    }
    return {
      ...found,
      messageCount: countSessionMessages(found.sessionFile),
      isActive: found.branchId === state.activeBranchId
    };
  }
  listBranches(cid, runningBranchIds) {
    const state = this.loadState(cid);
    return state.branches.map((b) => ({
      ...b,
      messageCount: countSessionMessages(b.sessionFile),
      isActive: b.branchId === state.activeBranchId,
      isRunning: runningBranchIds?.has(b.branchId) ?? false
    }));
  }
  forkBranch(cid, opts) {
    const state = this.loadState(cid);
    const fromId = opts?.fromBranchId || state.activeBranchId || MAIN_BRANCH_ID;
    const source = state.branches.find((b) => b.branchId === fromId);
    if (!source) {
      throw new Error(`Source branch "${fromId}" not found for conversation ${cid}.`);
    }
    const slug = slugifyBranchLabel(opts?.label);
    let branchId = `${slug}-${randomUUID().slice(0, 6)}`;
    while (state.branches.some((b) => b.branchId === branchId)) {
      branchId = `${slug}-${randomUUID().slice(0, 6)}`;
    }
    const targetFile = this.forkSessionFileFor(cid, branchId);
    const now = (/* @__PURE__ */ new Date()).toISOString();
    let forkedFromLeafId;
    if (fs9.existsSync(source.sessionFile)) {
      const sm = SessionManager2.open(source.sessionFile, this.paths.sessionsDir, opts?.cwd || process.cwd());
      const header = sm.getHeader();
      const entries = sm.getBranch();
      forkedFromLeafId = sm.getLeafId() ?? void 0;
      const clonedHeader = {
        type: "session",
        version: header?.version ?? 3,
        id: randomUUID(),
        timestamp: now,
        cwd: header?.cwd ?? (opts?.cwd || process.cwd()),
        parentSession: source.sessionFile
      };
      const lines = [JSON.stringify(clonedHeader), ...entries.map((e) => JSON.stringify(e))];
      writeTextAtomic(targetFile, `${lines.join("\n")}
`);
    }
    const entry = {
      branchId,
      label: opts?.label?.trim() || branchId,
      sessionFile: targetFile,
      parentBranchId: source.branchId,
      forkedFromLeafId,
      createdAt: now,
      updatedAt: now
    };
    state.branches.push(entry);
    if (opts?.setActive) {
      state.activeBranchId = branchId;
    }
    this.saveState(cid, state);
    return {
      ...entry,
      messageCount: countSessionMessages(targetFile),
      isActive: state.activeBranchId === branchId
    };
  }
  switchBranch(cid, branchId) {
    const state = this.loadState(cid);
    const found = state.branches.find((b) => b.branchId === branchId);
    if (!found) {
      throw new Error(`Branch "${branchId}" not found for conversation ${cid}.`);
    }
    state.activeBranchId = branchId;
    this.saveState(cid, state);
    return {
      ...found,
      messageCount: countSessionMessages(found.sessionFile),
      isActive: true
    };
  }
  deleteBranch(cid, branchId, runningBranchIds) {
    if (branchId === MAIN_BRANCH_ID) {
      throw new Error("Cannot delete the main branch. Use reset to clear the main conversation.");
    }
    if (runningBranchIds?.has(branchId)) {
      throw new Error(`Cannot delete branch "${branchId}" while it has an active run.`);
    }
    const state = this.loadState(cid);
    const idx = state.branches.findIndex((b) => b.branchId === branchId);
    if (idx === -1) {
      throw new Error(`Branch "${branchId}" not found for conversation ${cid}.`);
    }
    const [removed] = state.branches.splice(idx, 1);
    if (fs9.existsSync(removed.sessionFile)) {
      fs9.unlinkSync(removed.sessionFile);
    }
    if (state.activeBranchId === branchId) {
      state.activeBranchId = MAIN_BRANCH_ID;
    }
    this.saveState(cid, state);
    return { deleted: true, activeBranchId: state.activeBranchId };
  }
  recordRun(cid, branchId, runId, status) {
    const state = this.loadState(cid);
    const found = state.branches.find((b) => b.branchId === branchId);
    if (!found) return;
    found.lastRunId = runId;
    found.lastRunStatus = status;
    found.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
    this.saveState(cid, state);
  }
  resetConversation(cid, branchId) {
    const state = this.loadState(cid);
    const removedFiles = [];
    if (branchId && branchId !== MAIN_BRANCH_ID) {
      const idx = state.branches.findIndex((b) => b.branchId === branchId);
      if (idx !== -1) {
        const [removed] = state.branches.splice(idx, 1);
        if (fs9.existsSync(removed.sessionFile)) {
          fs9.unlinkSync(removed.sessionFile);
          removedFiles.push(removed.sessionFile);
        }
        if (state.activeBranchId === branchId) state.activeBranchId = MAIN_BRANCH_ID;
        this.saveState(cid, state);
      }
      return removedFiles;
    }
    for (const b of state.branches) {
      if (fs9.existsSync(b.sessionFile)) {
        fs9.unlinkSync(b.sessionFile);
        removedFiles.push(b.sessionFile);
      }
    }
    const metaFile = this.metaFileFor(cid);
    if (fs9.existsSync(metaFile)) {
      fs9.unlinkSync(metaFile);
    }
    return removedFiles;
  }
};

// src/hub/context-usage.ts
import {
  calculateContextTokens,
  getLatestCompactionEntry
} from "@earendil-works/pi-coding-agent";
function classifyContextLevel(percent) {
  if (percent === null || !Number.isFinite(percent)) return "unknown";
  if (percent >= 85) return "critical";
  if (percent >= 70) return "warn";
  return "ok";
}
function roundPercent(value) {
  return Math.round(value * 10) / 10;
}
function buildContextUsageSnapshot(opts) {
  const sm = opts.session?.sessionManager ?? opts.sm;
  const branch = sm ? sm.getBranch() : [];
  let compactionCount = 0;
  for (const entry of branch) {
    if (entry.type === "compaction") compactionCount++;
  }
  const pendingCompact = Boolean(opts.pendingCompact);
  const updatedAt = (/* @__PURE__ */ new Date()).toISOString();
  if (opts.session) {
    const live = opts.session.getContextUsage();
    if (live) {
      const tokens = typeof live.tokens === "number" ? live.tokens : null;
      const contextWindow = typeof live.contextWindow === "number" && live.contextWindow > 0 ? live.contextWindow : null;
      const percent2 = typeof live.percent === "number" ? roundPercent(live.percent) : tokens !== null && contextWindow ? roundPercent(tokens / contextWindow * 100) : null;
      return {
        tokens,
        contextWindow,
        percent: percent2,
        level: classifyContextLevel(percent2),
        pendingCompact,
        compactionCount,
        updatedAt
      };
    }
  }
  const windowSize = typeof opts.contextWindow === "number" && opts.contextWindow > 0 ? opts.contextWindow : null;
  if (!sm || branch.length === 0) {
    return {
      tokens: null,
      contextWindow: windowSize,
      percent: null,
      level: "unknown",
      pendingCompact,
      compactionCount,
      updatedAt
    };
  }
  const latestCompaction = getLatestCompactionEntry(branch);
  const startIdx = latestCompaction ? branch.findIndex((e) => e.id === latestCompaction.id) + 1 : 0;
  let lastTokens = null;
  for (let i = branch.length - 1; i >= startIdx; i--) {
    const entry = branch[i];
    if (entry.type !== "message") continue;
    const msg = entry.message;
    if (msg.role !== "assistant") continue;
    const asst = msg;
    if (asst.stopReason === "aborted" || asst.stopReason === "error" || !asst.usage) continue;
    const t = calculateContextTokens(asst.usage);
    if (t > 0) {
      lastTokens = t;
      break;
    }
  }
  const percent = lastTokens !== null && windowSize ? roundPercent(lastTokens / windowSize * 100) : null;
  return {
    tokens: lastTokens,
    contextWindow: windowSize,
    percent,
    level: classifyContextLevel(percent),
    pendingCompact,
    compactionCount,
    updatedAt
  };
}

// src/hub/git-diff.ts
import { execFileSync as execFileSync2 } from "node:child_process";
import fs10 from "node:fs";
import path8 from "node:path";
var DEFAULT_MAX_TOTAL_PATCH_CHARS = 24e3;
var DEFAULT_MAX_FILE_PATCH_CHARS = 6e3;
var ON_DEMAND_MAX_FILE_PATCH_CHARS = 64e3;
var MAX_UNTRACKED_DIFF_BYTES = 256 * 1024;
function toPosix2(p) {
  return p.split(path8.sep).join("/");
}
function gitText(args, cwd, input) {
  return execFileSync2("git", args, {
    cwd,
    encoding: "utf8",
    input,
    stdio: [input !== void 0 ? "pipe" : "ignore", "pipe", "pipe"],
    maxBuffer: 20 * 1024 * 1024
  });
}
function isIgnoredRelPath(relPath, ignoredDirs) {
  if (!ignoredDirs || ignoredDirs.size === 0) return false;
  const norm = toPosix2(relPath).replace(/^\.\//, "");
  for (const dir of ignoredDirs) {
    const clean = toPosix2(dir).replace(/^\/+|\/+$/g, "");
    if (!clean) continue;
    if (norm === clean || norm.startsWith(`${clean}/`)) return true;
  }
  return false;
}
function buildExcludePathspecs(ignoredDirs) {
  if (!ignoredDirs || ignoredDirs.size === 0) return [];
  const specs = [];
  for (const dir of ignoredDirs) {
    const clean = toPosix2(dir).replace(/^\/+|\/+$/g, "");
    if (clean) specs.push(`:(exclude)${clean}`, `:(exclude)${clean}/**`);
  }
  return specs;
}
function scanUntrackedFiles(repoRoot, ignoredDirs) {
  const result = {};
  let raw = "";
  try {
    raw = gitText(["ls-files", "--others", "--exclude-standard", "-z"], repoRoot);
  } catch {
    return result;
  }
  for (const entry of raw.split("\0")) {
    if (!entry) continue;
    const rel = toPosix2(entry);
    if (isIgnoredRelPath(rel, ignoredDirs)) continue;
    const full = path8.join(repoRoot, rel);
    try {
      const st = fs10.lstatSync(full);
      if (st.isSymbolicLink() || !st.isFile()) continue;
      result[rel] = { size: st.size, mtimeMs: Math.trunc(st.mtimeMs) };
    } catch {
    }
  }
  return result;
}
function captureGitBaseline(cwd, ignoredDirs) {
  let repoRoot;
  try {
    repoRoot = gitText(["rev-parse", "--show-toplevel"], cwd).trim();
  } catch {
    return { isGitRepo: false, preExistingUntracked: {} };
  }
  const relSubdir = toPosix2(path8.relative(repoRoot, path8.resolve(cwd))).replace(/^\.$/, "");
  const preExistingUntracked = scanUntrackedFiles(repoRoot, ignoredDirs);
  let headSha;
  try {
    headSha = gitText(["rev-parse", "--verify", "HEAD"], repoRoot).trim();
  } catch {
    return {
      isGitRepo: true,
      repoRoot,
      relSubdir,
      unborn: true,
      preExistingUntracked
    };
  }
  let baselineSha = headSha;
  try {
    const stashSha = gitText(
      ["-c", "user.name=pi-partner", "-c", "user.email=pi-partner@local", "stash", "create"],
      repoRoot
    ).trim();
    if (stashSha) {
      baselineSha = stashSha;
    }
  } catch {
  }
  return {
    isGitRepo: true,
    repoRoot,
    relSubdir,
    baselineSha,
    unborn: false,
    preExistingUntracked
  };
}
function unquoteGitPath(rawPath) {
  if (rawPath.startsWith('"') && rawPath.endsWith('"')) {
    return rawPath.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\");
  }
  return rawPath;
}
function parseUnifiedDiff(rawDiff, maxFilePatchChars) {
  if (!rawDiff.trim()) return [];
  const chunks = rawDiff.split(/^diff --git /m).filter((c) => c.trim().length > 0);
  const items = [];
  for (const chunk of chunks) {
    const fullSection = `diff --git ${chunk}`;
    const lines = fullSection.split("\n");
    const headerLine = lines[0] ?? "";
    let filePath = "";
    let status = "M";
    let binary = false;
    let additions = 0;
    let deletions = 0;
    const headerMatch = headerLine.match(/^diff --git\s+(?:"([^"]+)"|(\S+))\s+(?:"([^"]+)"|(\S+))$/);
    if (headerMatch) {
      const aPath = unquoteGitPath(headerMatch[1] ?? headerMatch[2] ?? "").replace(/^a\//, "");
      const bPath = unquoteGitPath(headerMatch[3] ?? headerMatch[4] ?? "").replace(/^b\//, "");
      filePath = bPath !== "/dev/null" ? bPath : aPath;
    }
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i];
      if (line.startsWith("new file mode ")) status = "A";
      else if (line.startsWith("deleted file mode ")) status = "D";
      else if (line.startsWith("rename from ")) status = "R";
      else if (line.startsWith("rename to ")) {
        status = "R";
        filePath = unquoteGitPath(line.slice("rename to ".length).trim());
      } else if (line.startsWith("+++ ")) {
        const target = line.slice(4).trim();
        if (target !== "/dev/null") {
          filePath = unquoteGitPath(target).replace(/^b\//, "");
        }
      } else if (line.startsWith("GIT binary patch") || /^Binary files .+ differ$/.test(line)) {
        binary = true;
      } else if (line.startsWith("+") && !line.startsWith("+++ ")) {
        additions++;
      } else if (line.startsWith("-") && !line.startsWith("--- ")) {
        deletions++;
      }
    }
    if (!filePath) continue;
    const cleanSection = fullSection.trimEnd();
    const truncated = cleanSection.length > maxFilePatchChars;
    const patch = truncated ? `${cleanSection.slice(0, maxFilePatchChars)}
... [patch truncated]` : cleanSection;
    items.push({
      path: filePath,
      status,
      additions,
      deletions,
      binary,
      truncated,
      patch
    });
  }
  return items;
}
function buildUntrackedFileDiff(repoRoot, relPath, maxFilePatchChars) {
  const full = path8.join(repoRoot, relPath);
  let buf;
  try {
    const st = fs10.statSync(full);
    if (st.size > MAX_UNTRACKED_DIFF_BYTES) {
      return {
        path: relPath,
        status: "A",
        additions: 0,
        deletions: 0,
        binary: false,
        truncated: true,
        patch: `diff --git a/${relPath} b/${relPath}
new file mode 100644
--- /dev/null
+++ b/${relPath}
... [new file ${st.size} bytes omitted]`
      };
    }
    buf = fs10.readFileSync(full);
  } catch {
    return {
      path: relPath,
      status: "A",
      additions: 0,
      deletions: 0,
      binary: false,
      truncated: false,
      patch: ""
    };
  }
  const sample = buf.subarray(0, Math.min(buf.length, 8192));
  if (sample.includes(0)) {
    return {
      path: relPath,
      status: "A",
      additions: 0,
      deletions: 0,
      binary: true,
      truncated: false,
      patch: `diff --git a/${relPath} b/${relPath}
new file mode 100644
Binary files /dev/null and b/${relPath} differ`
    };
  }
  const text = buf.toString("utf8");
  const rawLines = text.length === 0 ? [] : text.split(/\r?\n/);
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === "") {
    rawLines.pop();
  }
  const additions = rawLines.length;
  const header = [
    `diff --git a/${relPath} b/${relPath}`,
    "new file mode 100644",
    "--- /dev/null",
    `+++ b/${relPath}`,
    `@@ -0,0 +1,${Math.max(0, additions)} @@`
  ];
  const body = rawLines.map((l) => `+${l}`);
  const fullPatch = [...header, ...body].join("\n");
  const truncated = fullPatch.length > maxFilePatchChars;
  const patch = truncated ? `${fullPatch.slice(0, maxFilePatchChars)}
... [patch truncated]` : fullPatch;
  return {
    path: relPath,
    status: "A",
    additions,
    deletions: 0,
    binary: false,
    truncated,
    patch
  };
}
function toShortModifiedLabel(item) {
  return `${item.status} ${item.path}`;
}
function computeNetDeltaDiff(cwd, baseline, touchedByPi, opts) {
  if (!baseline || !baseline.isGitRepo || !baseline.repoRoot) {
    const fallbackFiles = [...touchedByPi];
    return {
      modifiedFiles: fallbackFiles,
      diffSummary: {
        isGitRepo: false,
        filesCount: fallbackFiles.length,
        totalAdditions: 0,
        totalDeletions: 0,
        truncated: false,
        files: []
      }
    };
  }
  const repoRoot = baseline.repoRoot;
  const isSingleFile = Boolean(opts?.targetFile);
  const maxFilePatchChars = opts?.maxFilePatchChars ?? (isSingleFile ? ON_DEMAND_MAX_FILE_PATCH_CHARS : DEFAULT_MAX_FILE_PATCH_CHARS);
  const maxTotalPatchChars = opts?.maxTotalPatchChars ?? (isSingleFile ? ON_DEMAND_MAX_FILE_PATCH_CHARS : DEFAULT_MAX_TOTAL_PATCH_CHARS);
  let trackedItems = [];
  if (baseline.baselineSha) {
    const diffArgs = ["diff", "--no-color", "-U3", baseline.baselineSha, "--"];
    if (opts?.targetFile) {
      diffArgs.push(opts.targetFile);
    } else {
      diffArgs.push(".", ...buildExcludePathspecs(opts?.ignoredDirs));
    }
    try {
      const rawDiff = gitText(diffArgs, repoRoot);
      trackedItems = parseUnifiedDiff(rawDiff, maxFilePatchChars);
    } catch {
      trackedItems = [];
    }
  }
  const trackedPaths = new Set(trackedItems.map((i) => i.path));
  const currentUntracked = scanUntrackedFiles(repoRoot, opts?.ignoredDirs);
  const untrackedItems = [];
  for (const [relPath, stat] of Object.entries(currentUntracked)) {
    if (opts?.targetFile && relPath !== opts.targetFile) continue;
    if (trackedPaths.has(relPath)) continue;
    const prev = baseline.preExistingUntracked[relPath];
    if (prev && prev.size === stat.size && prev.mtimeMs === stat.mtimeMs) {
      continue;
    }
    untrackedItems.push(buildUntrackedFileDiff(repoRoot, relPath, maxFilePatchChars));
  }
  const allItems = [...trackedItems, ...untrackedItems];
  let budgetLeft = maxTotalPatchChars;
  let summaryTruncated = false;
  const boundedFiles = allItems.map((item) => {
    if (item.truncated) summaryTruncated = true;
    if (budgetLeft <= 0) {
      if (item.patch.length > 0) summaryTruncated = true;
      return { ...item, truncated: true, patch: "" };
    }
    if (item.patch.length > budgetLeft) {
      summaryTruncated = true;
      const clipped = `${item.patch.slice(0, budgetLeft)}
... [summary budget reached]`;
      budgetLeft = 0;
      return { ...item, truncated: true, patch: clipped };
    }
    budgetLeft -= item.patch.length;
    return item;
  });
  let totalAdditions = 0;
  let totalDeletions = 0;
  for (const f of boundedFiles) {
    totalAdditions += f.additions;
    totalDeletions += f.deletions;
  }
  const modifiedSet = new Set(boundedFiles.map(toShortModifiedLabel));
  if (baseline.unborn) {
    for (const f of touchedByPi) {
      const rel = path8.isAbsolute(f) ? toPosix2(path8.relative(repoRoot, f)) : toPosix2(f);
      if (!boundedFiles.some((b) => b.path === rel)) {
        modifiedSet.add(rel);
      }
    }
  }
  return {
    modifiedFiles: [...modifiedSet],
    diffSummary: {
      isGitRepo: true,
      filesCount: boundedFiles.length,
      totalAdditions,
      totalDeletions,
      truncated: summaryTruncated,
      files: boundedFiles
    }
  };
}
function extractNetDeltaArtifacts(cwd, baseline, ignoredDirs) {
  if (!baseline.isGitRepo || !baseline.repoRoot || !baseline.baselineSha) {
    throw new Error("Cannot extract net delta artifacts: workspace is not a committed Git repository.");
  }
  const repoRoot = baseline.repoRoot;
  const excludes = buildExcludePathspecs(ignoredDirs);
  const trackedPatch = gitText(["diff", "--binary", "--no-color", baseline.baselineSha, "--", ".", ...excludes], repoRoot);
  const currentUntracked = scanUntrackedFiles(repoRoot, ignoredDirs);
  const addedFiles = [];
  for (const [relPath, stat] of Object.entries(currentUntracked)) {
    const prev = baseline.preExistingUntracked[relPath];
    if (prev && prev.size === stat.size && prev.mtimeMs === stat.mtimeMs) continue;
    const full = path8.join(repoRoot, relPath);
    addedFiles.push({
      relPath,
      content: fs10.readFileSync(full)
    });
  }
  const deletedFiles = [];
  for (const prevPath of Object.keys(baseline.preExistingUntracked)) {
    if (!(prevPath in currentUntracked) && !fs10.existsSync(path8.join(repoRoot, prevPath))) {
      deletedFiles.push(prevPath);
    }
  }
  return {
    repoRoot,
    trackedPatch,
    addedFiles,
    deletedFiles
  };
}

// src/hub/model-policy.ts
import {
  clampThinkingLevel,
  getSupportedThinkingLevels
} from "@earendil-works/pi-ai";

// src/model-config.ts
import fs11 from "node:fs";
import path9 from "node:path";
var VALID_THINKING_LEVELS = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max"
];
var THINKING_SET = new Set(VALID_THINKING_LEVELS);
function isThinkingLevel(v) {
  return typeof v === "string" && THINKING_SET.has(v);
}
function modelKey(provider, id) {
  return `${provider}/${id}`;
}
function parseModelKey(key) {
  const trimmed = key.trim();
  const idx = trimmed.indexOf("/");
  if (idx <= 0 || idx >= trimmed.length - 1) return void 0;
  return {
    provider: trimmed.slice(0, idx),
    model: trimmed.slice(idx + 1)
  };
}
function readJsonObject2(filePath) {
  if (!fs11.existsSync(filePath)) return void 0;
  try {
    const parsed = JSON.parse(fs11.readFileSync(filePath, "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed;
    }
  } catch {
  }
  return void 0;
}
function writeJsonAtomic2(filePath, data) {
  fs11.mkdirSync(path9.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs11.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs11.renameSync(tmp, filePath);
  } catch (err) {
    try {
      if (fs11.existsSync(tmp)) fs11.unlinkSync(tmp);
    } catch {
    }
    throw err;
  }
}
function normalizeModelRef(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return void 0;
  const obj = raw;
  if (typeof obj.provider !== "string" || typeof obj.model !== "string") return void 0;
  const provider = obj.provider.trim();
  const model = obj.model.trim();
  if (!provider || !model) return void 0;
  return { provider, model };
}
function dedupeStrings(values) {
  if (!Array.isArray(values)) return [];
  const seen = /* @__PURE__ */ new Set();
  const out = [];
  for (const item of values) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}
function normalizeConfig(raw) {
  const defaultModel = normalizeModelRef(raw.defaultModel);
  const defaultThinkingLevel = isThinkingLevel(raw.defaultThinkingLevel) ? raw.defaultThinkingLevel : void 0;
  const disabledModels = dedupeStrings(raw.disabledModels);
  const sessionOverrides = {};
  if (raw.sessionOverrides && typeof raw.sessionOverrides === "object" && !Array.isArray(raw.sessionOverrides)) {
    for (const [cid, entry] of Object.entries(raw.sessionOverrides)) {
      if (!cid || !entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      const obj = entry;
      const ref = normalizeModelRef(obj);
      if (!ref) continue;
      const thinkingLevel = isThinkingLevel(obj.thinkingLevel) ? obj.thinkingLevel : void 0;
      const updatedAt = typeof obj.updatedAt === "string" && obj.updatedAt ? obj.updatedAt : (/* @__PURE__ */ new Date()).toISOString();
      sessionOverrides[cid] = {
        provider: ref.provider,
        model: ref.model,
        ...thinkingLevel ? { thinkingLevel } : {},
        updatedAt
      };
    }
  }
  return {
    version: 1,
    ...defaultModel ? { defaultModel } : {},
    ...defaultThinkingLevel ? { defaultThinkingLevel } : {},
    disabledModels,
    sessionOverrides
  };
}
var ModelConfigStore = class {
  constructor(paths) {
    this.paths = paths;
    this.configPath = path9.join(paths.dataDir, "model-config.json");
    this.localSettingsPath = path9.join(paths.agentDir, "settings.json");
    this.hostSettingsPath = path9.join(paths.hostDir, "settings.json");
  }
  configPath;
  localSettingsPath;
  hostSettingsPath;
  read() {
    const existing = readJsonObject2(this.configPath);
    if (existing) {
      return normalizeConfig(existing);
    }
    const seedSource = readJsonObject2(this.localSettingsPath) ?? readJsonObject2(this.hostSettingsPath);
    let defaultModel;
    let defaultThinkingLevel;
    if (seedSource) {
      const provider = typeof seedSource.defaultProvider === "string" ? seedSource.defaultProvider.trim() : "";
      const model = typeof seedSource.defaultModel === "string" ? seedSource.defaultModel.trim() : "";
      if (provider && model) {
        defaultModel = { provider, model };
      }
      if (isThinkingLevel(seedSource.defaultThinkingLevel)) {
        defaultThinkingLevel = seedSource.defaultThinkingLevel;
      }
    }
    return {
      version: 1,
      ...defaultModel ? { defaultModel } : {},
      ...defaultThinkingLevel ? { defaultThinkingLevel } : {},
      disabledModels: [],
      sessionOverrides: {}
    };
  }
  write(config) {
    const normalized = normalizeConfig(config);
    writeJsonAtomic2(this.configPath, normalized);
    const currentSettings = readJsonObject2(this.localSettingsPath) ?? {};
    const nextSettings = { ...currentSettings };
    if (normalized.defaultModel) {
      nextSettings.defaultProvider = normalized.defaultModel.provider;
      nextSettings.defaultModel = normalized.defaultModel.model;
    } else {
      delete nextSettings.defaultProvider;
      delete nextSettings.defaultModel;
    }
    if (normalized.defaultThinkingLevel) {
      nextSettings.defaultThinkingLevel = normalized.defaultThinkingLevel;
    } else {
      delete nextSettings.defaultThinkingLevel;
    }
    writeJsonAtomic2(this.localSettingsPath, nextSettings);
  }
  setDefault(opts) {
    const config = this.read();
    let autoEnabled = false;
    if (opts.provider && opts.model) {
      config.defaultModel = { provider: opts.provider, model: opts.model };
      const key = modelKey(opts.provider, opts.model);
      const nextDisabled = config.disabledModels.filter((k) => k !== key);
      if (nextDisabled.length !== config.disabledModels.length) {
        config.disabledModels = nextDisabled;
        autoEnabled = true;
      }
    }
    if (opts.thinkingLevel !== void 0) {
      config.defaultThinkingLevel = opts.thinkingLevel;
    }
    this.write(config);
    return { config: this.read(), autoEnabled };
  }
  setSessionOverride(cid, override) {
    const config = this.read();
    config.sessionOverrides[cid] = {
      provider: override.provider,
      model: override.model,
      ...override.thinkingLevel !== void 0 ? { thinkingLevel: override.thinkingLevel } : {},
      updatedAt: (/* @__PURE__ */ new Date()).toISOString()
    };
    this.write(config);
    return this.read();
  }
  clearSessionOverride(cid) {
    const config = this.read();
    const existed = Object.prototype.hasOwnProperty.call(config.sessionOverrides, cid);
    if (!existed) {
      return { config, existed: false };
    }
    delete config.sessionOverrides[cid];
    this.write(config);
    return { config: this.read(), existed: true };
  }
  updateDisabledModels(disabledModels, enabledFallback) {
    const config = this.read();
    const deduped = dedupeStrings(disabledModels);
    const disabledSet = new Set(deduped);
    let defaultChangedTo;
    if (config.defaultModel) {
      const currentDefaultKey = modelKey(config.defaultModel.provider, config.defaultModel.model);
      if (disabledSet.has(currentDefaultKey)) {
        if (enabledFallback && !disabledSet.has(modelKey(enabledFallback.provider, enabledFallback.model))) {
          config.defaultModel = { provider: enabledFallback.provider, model: enabledFallback.model };
          defaultChangedTo = modelKey(enabledFallback.provider, enabledFallback.model);
        } else {
          delete config.defaultModel;
          defaultChangedTo = null;
        }
      }
    }
    const clearedOverrides = [];
    for (const [cid, ov] of Object.entries(config.sessionOverrides)) {
      if (disabledSet.has(modelKey(ov.provider, ov.model))) {
        delete config.sessionOverrides[cid];
        clearedOverrides.push(cid);
      }
    }
    config.disabledModels = deduped;
    this.write(config);
    return { config: this.read(), defaultChangedTo, clearedOverrides };
  }
};

// src/hub/model-policy.ts
var FALLBACK_REASONING_LEVELS = [
  "off",
  "low",
  "medium",
  "high",
  "xhigh",
  "max"
];
function findModel(avail, provider, modelId) {
  if (provider && modelId) {
    const m = avail.find((item) => item.provider === provider && item.id === modelId);
    if (!m) throw new Error(`Model not found: ${provider}/${modelId}`);
    return m;
  }
  if (provider && !modelId) {
    const m = avail.find((item) => item.provider === provider);
    if (!m) throw new Error(`Model not found for provider: ${provider}`);
    return m;
  }
  const target = (modelId ?? "").trim();
  if (!target) {
    throw new Error("Model ID is required.");
  }
  const byFullKey = avail.find((m) => modelKey(m.provider, m.id) === target);
  if (byFullKey) return byFullKey;
  const byId = avail.find((m) => m.id === target);
  if (byId) return byId;
  const parsed = parseModelKey(target);
  if (parsed) {
    const byParsed = avail.find((m) => m.provider === parsed.provider && m.id === parsed.model);
    if (byParsed) return byParsed;
  }
  throw new Error(`Available model not found matching: ${target}`);
}
function resolveModelThinkingMeta(model) {
  if (!model.reasoning) {
    return { supportedThinkingLevels: ["off"], thinkingLevelsExact: true };
  }
  if (model.thinkingLevelMap && Object.keys(model.thinkingLevelMap).length > 0) {
    const levels = getSupportedThinkingLevels(model);
    return {
      supportedThinkingLevels: levels.length > 0 ? levels : ["off"],
      thinkingLevelsExact: true
    };
  }
  return {
    supportedThinkingLevels: [...FALLBACK_REASONING_LEVELS],
    thinkingLevelsExact: false
  };
}
function clampThinking(model, thinkingLevel) {
  if (!model || !model.reasoning) return "off";
  const requested = thinkingLevel ?? "medium";
  if (model.thinkingLevelMap && Object.keys(model.thinkingLevelMap).length > 0) {
    return clampThinkingLevel(model, requested);
  }
  return requested;
}
function resolveEffectiveDefault(avail, config) {
  const disabledSet = new Set(config.disabledModels);
  const enabledAvail = avail.filter((m) => !disabledSet.has(modelKey(m.provider, m.id)));
  let model;
  let source = "none";
  if (config.defaultModel) {
    const configured = enabledAvail.find(
      (m) => m.provider === config.defaultModel.provider && m.id === config.defaultModel.model
    );
    if (configured) {
      model = configured;
      source = "configured";
    }
  }
  if (!model && enabledAvail.length > 0) {
    model = enabledAvail[0];
    source = "fallback";
  }
  const rawThinking = config.defaultThinkingLevel ?? (model?.reasoning ? "medium" : "off");
  const thinkingLevel = model ? clampThinking(model, rawThinking) : rawThinking;
  return { model, source, thinkingLevel };
}
async function applyModelToSession(session, target, thinkingLevel) {
  if (!session.model || session.model.provider !== target.provider || session.model.id !== target.id) {
    await session.setModel(target);
  }
  if (session.thinkingLevel !== thinkingLevel) {
    session.setThinkingLevel(thinkingLevel);
  }
}
function resolveTargetModelForRun(avail, config, cid, opts) {
  const disabledSet = new Set(config.disabledModels);
  const effectiveDefault = resolveEffectiveDefault(avail, config);
  let targetModel;
  let usingOverride = false;
  let overrideThinking;
  if (opts.provider || opts.model) {
    if (opts.provider && !opts.model) {
      const enabledInProvider = avail.find(
        (m) => m.provider === opts.provider && !disabledSet.has(modelKey(m.provider, m.id))
      );
      if (enabledInProvider) {
        targetModel = enabledInProvider;
      } else {
        const anyInProvider = avail.find((m) => m.provider === opts.provider);
        if (anyInProvider) {
          const k = modelKey(anyInProvider.provider, anyInProvider.id);
          throw new Error(`Model ${k} is disabled in Pi Partner settings. Enable it first or choose an enabled model.`);
        }
        throw new Error(`Model not found for provider: ${opts.provider}`);
      }
    } else {
      const found = findModel(avail, opts.provider, opts.model);
      const k = modelKey(found.provider, found.id);
      if (disabledSet.has(k)) {
        throw new Error(`Model ${k} is disabled in Pi Partner settings. Enable it first or choose an enabled model.`);
      }
      targetModel = found;
    }
  } else {
    const ov = config.sessionOverrides[cid];
    if (ov) {
      const ovKey = modelKey(ov.provider, ov.model);
      if (!disabledSet.has(ovKey)) {
        const foundOv = avail.find((m) => m.provider === ov.provider && m.id === ov.model);
        if (foundOv) {
          targetModel = foundOv;
          usingOverride = true;
          overrideThinking = ov.thinkingLevel;
        }
      }
    }
    if (!targetModel) {
      targetModel = effectiveDefault.model;
    }
  }
  if (!targetModel) {
    if (avail.length === 0) {
      throw new Error("No authenticated Pi model available. Configure a model/key in ~/.pi/agent/models.json or auth.json.");
    }
    throw new Error("All configured Pi models are disabled. Enable at least one model in Pi Partner.");
  }
  const rawThinking = opts.thinkingLevel ?? (usingOverride ? overrideThinking : void 0) ?? config.defaultThinkingLevel ?? (targetModel.reasoning ? "medium" : "off");
  const effectiveThinking = clampThinking(targetModel, rawThinking);
  return { targetModel, effectiveThinking };
}

// src/hub/model-service.ts
function resolveDisabledKey(avail, allKeySet, raw) {
  const trimmed = raw.trim();
  if (!trimmed) return void 0;
  if (allKeySet.has(trimmed)) return trimmed;
  const match = avail.find((m) => m.id === trimmed);
  return match ? modelKey(match.provider, match.id) : trimmed;
}
var ModelService = class {
  constructor(deps) {
    this.deps = deps;
  }
  async getModelsSnapshot(opts) {
    const mr = await this.deps.getModelRuntime();
    const avail = await mr.getAvailable();
    const config = this.deps.modelConfig.read();
    const disabledSet = new Set(config.disabledModels);
    const effectiveDefault = resolveEffectiveDefault(avail, config);
    const defaultKey = effectiveDefault.model ? modelKey(effectiveDefault.model.provider, effectiveDefault.model.id) : void 0;
    const configuredDefaultModel = config.defaultModel ? modelKey(config.defaultModel.provider, config.defaultModel.model) : void 0;
    const allInfos = avail.map((m) => {
      const key = modelKey(m.provider, m.id);
      const thinkingMeta = resolveModelThinkingMeta(m);
      return {
        provider: m.provider,
        id: m.id,
        key,
        name: m.name,
        reasoning: m.reasoning,
        supportedThinkingLevels: thinkingMeta.supportedThinkingLevels,
        thinkingLevelsExact: thinkingMeta.thinkingLevelsExact,
        contextWindow: m.contextWindow,
        enabled: !disabledSet.has(key),
        isDefault: key === defaultKey
      };
    });
    const enabledCount = allInfos.filter((m) => m.enabled).length;
    const models = opts?.includeDisabled ? allInfos : allInfos.filter((m) => m.enabled);
    return {
      models,
      defaultModel: defaultKey,
      configuredDefaultModel,
      defaultSource: effectiveDefault.source,
      defaultThinkingLevel: effectiveDefault.thinkingLevel,
      enabledCount,
      totalCount: allInfos.length,
      disabledModels: config.disabledModels
    };
  }
  async listModels(opts) {
    return (await this.getModelsSnapshot(opts)).models;
  }
  async setDefaultModel(opts) {
    if (!opts.provider && !opts.model && opts.thinkingLevel === void 0) {
      throw new Error("Provide model (with optional provider) and/or thinkingLevel for action='set_default'.");
    }
    const mr = await this.deps.getModelRuntime();
    const avail = await mr.getAvailable();
    let resolvedModel;
    if (opts.provider || opts.model) {
      if (!opts.model) {
        throw new Error("model is required when provider is specified for action='set_default'.");
      }
      resolvedModel = findModel(avail, opts.provider, opts.model);
    }
    const { config, autoEnabled } = this.deps.modelConfig.setDefault({
      provider: resolvedModel?.provider,
      model: resolvedModel?.id,
      thinkingLevel: opts.thinkingLevel
    });
    const effectiveDefault = resolveEffectiveDefault(avail, config);
    if (effectiveDefault.model) {
      for (const entry of this.deps.listManagedSessions()) {
        if (entry.session.isStreaming || config.sessionOverrides[entry.conversationId]) continue;
        await applyModelToSession(entry.session, effectiveDefault.model, effectiveDefault.thinkingLevel);
      }
    }
    return {
      defaultModel: effectiveDefault.model ? modelKey(effectiveDefault.model.provider, effectiveDefault.model.id) : void 0,
      defaultProvider: effectiveDefault.model?.provider,
      defaultModelId: effectiveDefault.model?.id,
      defaultThinkingLevel: effectiveDefault.thinkingLevel,
      defaultSource: effectiveDefault.source,
      autoEnabled
    };
  }
  async setModel(conversationId, provider, modelId, thinkingLevel) {
    const cid = this.deps.resolveConversationId(conversationId);
    const mr = await this.deps.getModelRuntime();
    const avail = await mr.getAvailable();
    const target = findModel(avail, provider, modelId);
    const key = modelKey(target.provider, target.id);
    const configBefore = this.deps.modelConfig.read();
    if (configBefore.disabledModels.includes(key)) {
      throw new Error(`Model ${key} is disabled in Pi Partner settings. Enable it first or choose an enabled model.`);
    }
    const effectiveDefault = resolveEffectiveDefault(avail, configBefore);
    const effectiveThinking = clampThinking(
      target,
      thinkingLevel ?? configBefore.defaultThinkingLevel ?? effectiveDefault.thinkingLevel
    );
    this.deps.modelConfig.setSessionOverride(cid, {
      provider: target.provider,
      model: target.id,
      ...thinkingLevel !== void 0 ? { thinkingLevel: effectiveThinking } : {}
    });
    for (const entry of this.deps.listManagedSessions()) {
      if (entry.conversationId === cid && !entry.session.isStreaming) {
        await applyModelToSession(entry.session, target, effectiveThinking);
      }
    }
    return {
      conversationId: cid,
      model: key,
      thinkingLevel: effectiveThinking,
      modelSource: "override"
    };
  }
  async clearSessionModel(conversationId) {
    const cid = this.deps.resolveConversationId(conversationId);
    const { config, existed } = this.deps.modelConfig.clearSessionOverride(cid);
    const mr = await this.deps.getModelRuntime();
    const avail = await mr.getAvailable();
    const effectiveDefault = resolveEffectiveDefault(avail, config);
    for (const entry of this.deps.listManagedSessions()) {
      if (entry.conversationId === cid && !entry.session.isStreaming && effectiveDefault.model) {
        await applyModelToSession(entry.session, effectiveDefault.model, effectiveDefault.thinkingLevel);
      }
    }
    return {
      conversationId: cid,
      model: effectiveDefault.model ? modelKey(effectiveDefault.model.provider, effectiveDefault.model.id) : void 0,
      thinkingLevel: effectiveDefault.thinkingLevel,
      modelSource: "default",
      cleared: existed
    };
  }
  async setEnabledModels(opts) {
    const mr = await this.deps.getModelRuntime();
    const avail = await mr.getAvailable();
    const allKeys = avail.map((m) => modelKey(m.provider, m.id));
    const allKeySet = new Set(allKeys);
    const currentConfig = this.deps.modelConfig.read();
    const nextDisabled = new Set(currentConfig.disabledModels);
    let mutated = false;
    const resolveExplicitKey = (raw, explicitProvider) => {
      const found = findModel(avail, explicitProvider, raw);
      return modelKey(found.provider, found.id);
    };
    if (opts.enabledModels !== void 0) {
      mutated = true;
      const allowSet = new Set(opts.enabledModels.map((item) => resolveExplicitKey(item)));
      nextDisabled.clear();
      for (const k of allKeys) {
        if (!allowSet.has(k)) nextDisabled.add(k);
      }
    }
    if (opts.disabledModels !== void 0) {
      mutated = true;
      nextDisabled.clear();
      for (const item of opts.disabledModels) {
        const resolved = resolveDisabledKey(avail, allKeySet, item);
        if (resolved) nextDisabled.add(resolved);
      }
    }
    if (opts.enable !== void 0) {
      mutated = true;
      for (const item of opts.enable) {
        nextDisabled.delete(resolveExplicitKey(item));
      }
    }
    if (opts.disable !== void 0) {
      mutated = true;
      for (const item of opts.disable) {
        const resolved = resolveDisabledKey(avail, allKeySet, item);
        if (resolved) nextDisabled.add(resolved);
      }
    }
    if (opts.model !== void 0) {
      if (opts.enabled === void 0) {
        throw new Error("enabled boolean is required when toggling a model.");
      }
      mutated = true;
      const key = resolveExplicitKey(opts.model, opts.provider);
      if (opts.enabled) nextDisabled.delete(key);
      else nextDisabled.add(key);
    } else if (opts.provider !== void 0) {
      if (opts.enabled === void 0) {
        throw new Error("enabled boolean is required when toggling a provider.");
      }
      mutated = true;
      const matching = avail.filter((m) => m.provider === opts.provider);
      if (matching.length === 0) {
        throw new Error(`Provider not found or has no available models: ${opts.provider}`);
      }
      for (const m of matching) {
        const key = modelKey(m.provider, m.id);
        if (opts.enabled) nextDisabled.delete(key);
        else nextDisabled.add(key);
      }
    }
    if (!mutated) {
      throw new Error("Specify enabledModels, disabledModels, enable, disable, or (provider/model + enabled) for action='set_enabled'.");
    }
    const firstEnabled = avail.find((m) => !nextDisabled.has(modelKey(m.provider, m.id)));
    const enabledFallback = firstEnabled ? { provider: firstEnabled.provider, model: firstEnabled.id } : void 0;
    const { config, defaultChangedTo, clearedOverrides } = this.deps.modelConfig.updateDisabledModels(
      [...nextDisabled],
      enabledFallback
    );
    const effectiveDefault = resolveEffectiveDefault(avail, config);
    if (effectiveDefault.model) {
      const clearedSet = new Set(clearedOverrides);
      for (const entry of this.deps.listManagedSessions()) {
        if (entry.session.isStreaming) continue;
        const cid = entry.conversationId;
        const affectedByDefault = defaultChangedTo !== void 0 && !config.sessionOverrides[cid];
        const affectedByClear = clearedSet.has(cid);
        if (!affectedByDefault && !affectedByClear) continue;
        await applyModelToSession(entry.session, effectiveDefault.model, effectiveDefault.thinkingLevel);
      }
    }
    const snapshot = await this.getModelsSnapshot({ includeDisabled: true });
    return {
      ...snapshot,
      defaultChangedTo,
      clearedOverrides
    };
  }
};

// src/hub/session-title.ts
import fs13 from "node:fs";
import { StringDecoder } from "node:string_decoder";

// src/hub/antigravity-titles.ts
import fs12 from "node:fs";
import { createRequire } from "node:module";
import path10 from "node:path";
var DEFAULT_MAX_EXPLICIT_TITLE_CHARS = 120;
var MAX_ANNOTATION_CACHE_ENTRIES = 500;
var MAX_DB_CACHE_ENTRIES = 32;
var MAX_META_CACHE_ENTRIES = 32;
var MAX_ANNOTATION_BYTES = 256 * 1024;
var MAX_METADATA_JSON_BYTES = 32 * 1024 * 1024;
var PLACEHOLDER_TITLES = /* @__PURE__ */ new Set([
  "untitled",
  "untitled conversation",
  "(untitled)",
  "new conversation",
  "new chat",
  "\u672A\u547D\u540D",
  "\u672A\u547D\u540D\u5BF9\u8BDD",
  "\u65B0\u5BF9\u8BDD"
]);
var PRIMARY_SUMMARY_TABLES = ["conversation_summaries", "summaries"];
var FTS_SUMMARY_TABLES = ["conversations_fts"];
var SUMMARY_ID_COLUMNS = ["conversation_id", "cascade_id", "id"];
var SUMMARY_TITLE_COLUMNS = ["title", "summary", "name"];
var require2 = createRequire(import.meta.url);
var cachedSqliteModule;
function getSqliteModule() {
  if (cachedSqliteModule !== void 0) return cachedSqliteModule;
  try {
    const mod = require2("node:sqlite");
    cachedSqliteModule = typeof mod?.DatabaseSync === "function" ? mod : null;
  } catch {
    cachedSqliteModule = null;
  }
  return cachedSqliteModule;
}
function truncateCodePoints(text, maxChars) {
  const chars = Array.from(text);
  if (chars.length <= maxChars) return text;
  if (maxChars <= 1) return "\u2026";
  return `${chars.slice(0, maxChars - 1).join("").trimEnd()}\u2026`;
}
function cleanExplicitTitle(raw, maxChars = DEFAULT_MAX_EXPLICIT_TITLE_CHARS) {
  if (!raw) return void 0;
  const collapsed = raw.replace(/[\x00-\x1f\x7f]+/g, " ").replace(/\s+/g, " ").trim();
  if (!collapsed) return void 0;
  if (PLACEHOLDER_TITLES.has(collapsed.toLowerCase())) return void 0;
  return truncateCodePoints(collapsed, maxChars);
}
function deriveAntigravityDataDir(fileOrDirPath) {
  if (!fileOrDirPath || !fileOrDirPath.trim()) return void 0;
  let cur = path10.resolve(fileOrDirPath);
  const isWin = process.platform === "win32";
  while (true) {
    const base = path10.basename(cur);
    const isBrain = isWin ? base.toLowerCase() === "brain" : base === "brain";
    if (isBrain) {
      const parent2 = path10.dirname(cur);
      return parent2 && parent2 !== cur ? parent2 : void 0;
    }
    const parent = path10.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return void 0;
}
function isSafeConversationIdSegment(conversationId) {
  if (!conversationId || !conversationId.trim()) return false;
  if (conversationId === "." || conversationId === "..") return false;
  return !/[/\\\0]/.test(conversationId);
}
var SINGLE_CHAR_ESCAPES = {
  a: 7,
  b: 8,
  f: 12,
  n: 10,
  r: 13,
  t: 9,
  v: 11,
  "\\": 92,
  '"': 34,
  "'": 39,
  "?": 63
};
function skipWhitespaceAndComments(input, index) {
  let i = index;
  while (i < input.length) {
    const ch = input[i];
    if (ch === " " || ch === "	" || ch === "\n" || ch === "\r") {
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
function appendUtf8String(bytes, text) {
  for (const b of Buffer.from(text, "utf8")) {
    bytes.push(b);
  }
}
function readPbtxtStringLiteral(input, start, collectBytes) {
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
          collectBytes.push(Number.parseInt(octMatch[0], 8) & 255);
        }
        i += octMatch[0].length;
        continue;
      }
      if (esc === "x" || esc === "X") {
        const hexMatch = /^[0-9a-fA-F]{1,2}/.exec(input.slice(i + 1, i + 3));
        if (hexMatch) {
          if (collectBytes) {
            collectBytes.push(Number.parseInt(hexMatch[0], 16) & 255);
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
          const cp3 = Number.parseInt(uMatch[0], 16);
          i += 5;
          if (cp3 >= 55296 && cp3 <= 56319) {
            const pairMatch = /^\\u([0-9a-fA-F]{4})/.exec(input.slice(i, i + 6));
            const low = pairMatch ? Number.parseInt(pairMatch[1], 16) : -1;
            if (low >= 56320 && low <= 57343) {
              i += 6;
              const combined = 65536 + (cp3 - 55296 << 10) + (low - 56320);
              if (collectBytes) appendUtf8String(collectBytes, String.fromCodePoint(combined));
            }
          } else if (cp3 < 55296 || cp3 > 57343) {
            if (collectBytes) appendUtf8String(collectBytes, String.fromCodePoint(cp3));
          }
          continue;
        }
      }
      if (esc === "U") {
        const uMatch = /^[0-9a-fA-F]{8}/.exec(input.slice(i + 1, i + 9));
        if (uMatch) {
          const cp3 = Number.parseInt(uMatch[0], 16);
          i += 9;
          if (cp3 <= 1114111 && (cp3 < 55296 || cp3 > 57343)) {
            if (collectBytes) appendUtf8String(collectBytes, String.fromCodePoint(cp3));
          }
          continue;
        }
      }
      if (esc in SINGLE_CHAR_ESCAPES) {
        if (collectBytes) collectBytes.push(SINGLE_CHAR_ESCAPES[esc]);
        i++;
        continue;
      }
      const cp2 = input.codePointAt(i);
      if (cp2 !== void 0) {
        const str = String.fromCodePoint(cp2);
        if (collectBytes) appendUtf8String(collectBytes, str);
        i += str.length;
      } else {
        i++;
      }
      continue;
    }
    const cp = input.codePointAt(i);
    if (cp !== void 0) {
      const str = String.fromCodePoint(cp);
      if (collectBytes) appendUtf8String(collectBytes, str);
      i += str.length;
    } else {
      i++;
    }
  }
  return { nextIndex: i, ok: false };
}
function parseAnnotationPbtxtTitle(content) {
  if (!content) return void 0;
  let lastTitle;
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
          const bytes = [];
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
function lruSet(cache, key, value, maxEntries) {
  if (cache.has(key)) {
    cache.delete(key);
  } else if (cache.size >= maxEntries) {
    const oldest = cache.keys().next().value;
    if (oldest !== void 0) cache.delete(oldest);
  }
  cache.set(key, value);
}
function lruTouch(cache, key, value) {
  cache.delete(key);
  cache.set(key, value);
}
function statSignature(stat) {
  return `${stat.ino}:${stat.mtimeMs}:${stat.size}`;
}
function extractMetadataTitle(entry) {
  if (typeof entry === "string") return cleanExplicitTitle(entry);
  if (!entry || typeof entry !== "object") return void 0;
  const rec = entry;
  const summaryTitle = typeof rec.summary?.Title === "string" ? rec.summary.Title : typeof rec.summary?.title === "string" ? rec.summary.title : void 0;
  const directTitle = typeof rec.Title === "string" ? rec.Title : typeof rec.title === "string" ? rec.title : typeof rec.name === "string" ? rec.name : void 0;
  return cleanExplicitTitle(summaryTitle ?? directTitle);
}
function parseMetadataJsonTitles(raw) {
  const titles = /* @__PURE__ */ new Map();
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object") return titles;
  const root = parsed;
  if (Array.isArray(root.conversations)) {
    for (const item of root.conversations) {
      if (!item || typeof item !== "object") continue;
      const rec = item;
      const cid = typeof rec.conversation_id === "string" ? rec.conversation_id : typeof rec.conversationId === "string" ? rec.conversationId : typeof rec.cascade_id === "string" ? rec.cascade_id : typeof rec.id === "string" ? rec.id : void 0;
      if (!cid?.trim()) continue;
      const title = extractMetadataTitle(rec);
      if (title) titles.set(cid.trim(), title);
    }
    return titles;
  }
  if (root.conversations && typeof root.conversations === "object") {
    for (const [cid, entry] of Object.entries(root.conversations)) {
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
var AntigravityTitleStore = class {
  explicitDataDirs;
  annotationCache = /* @__PURE__ */ new Map();
  summariesDbCache = /* @__PURE__ */ new Map();
  metadataJsonCache = /* @__PURE__ */ new Map();
  constructor(opts) {
    if (opts?.dataDirs !== void 0) {
      const seen = /* @__PURE__ */ new Set();
      const dirs = [];
      for (const dir of opts.dataDirs) {
        const trimmed = dir.trim();
        if (!trimmed) continue;
        const resolved = path10.resolve(trimmed);
        if (!seen.has(resolved)) {
          seen.add(resolved);
          dirs.push(resolved);
        }
      }
      this.explicitDataDirs = dirs;
    }
  }
  readCachedAnnotationTitle(pbtxtPath) {
    let stat;
    try {
      stat = fs12.statSync(pbtxtPath);
      if (!stat.isFile() || stat.size > MAX_ANNOTATION_BYTES) {
        this.annotationCache.delete(pbtxtPath);
        return void 0;
      }
    } catch {
      this.annotationCache.delete(pbtxtPath);
      return void 0;
    }
    const cached = this.annotationCache.get(pbtxtPath);
    if (cached && cached.ino === stat.ino && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) {
      lruTouch(this.annotationCache, pbtxtPath, cached);
      return cached.title;
    }
    let title;
    try {
      title = parseAnnotationPbtxtTitle(fs12.readFileSync(pbtxtPath, "utf8"));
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
        title
      },
      MAX_ANNOTATION_CACHE_ENTRIES
    );
    return title;
  }
  readTableTitles(db, allowedTable) {
    const cols = db.prepare(`PRAGMA table_info("${allowedTable}")`).all();
    const colNames = new Set(
      cols.map((c) => typeof c.name === "string" ? c.name.trim().toLowerCase() : "").filter(Boolean)
    );
    const idCol = SUMMARY_ID_COLUMNS.find((col) => colNames.has(col));
    const titleCol = SUMMARY_TITLE_COLUMNS.find((col) => colNames.has(col));
    if (!idCol || !titleCol) return [];
    const rows = db.prepare(
      `SELECT "${idCol}" AS cid, "${titleCol}" AS title FROM "${allowedTable}" WHERE "${titleCol}" IS NOT NULL AND "${titleCol}" != ''`
    ).all();
    const out = [];
    for (const row of rows) {
      if (typeof row.cid !== "string" || !row.cid.trim()) continue;
      if (typeof row.title !== "string") continue;
      const cleaned = cleanExplicitTitle(row.title);
      if (cleaned) out.push([row.cid.trim(), cleaned]);
    }
    return out;
  }
  readSummariesDatabase(dbPath) {
    const sqlite = getSqliteModule();
    if (!sqlite) return void 0;
    let db;
    try {
      db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
      db.exec("PRAGMA query_only = ON; PRAGMA busy_timeout = 200;");
      const tableRows = db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'view')").all();
      const presentTables = new Set(
        tableRows.map((r) => typeof r.name === "string" ? r.name.trim().toLowerCase() : "").filter(Boolean)
      );
      const titles = /* @__PURE__ */ new Map();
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
      return void 0;
    } finally {
      if (db) {
        try {
          db.close();
        } catch {
        }
      }
    }
  }
  readCachedSummariesDbTitle(dbPath, conversationId) {
    let dbStat;
    try {
      dbStat = fs12.statSync(dbPath);
      if (!dbStat.isFile()) {
        this.summariesDbCache.delete(dbPath);
        return void 0;
      }
    } catch {
      this.summariesDbCache.delete(dbPath);
      return void 0;
    }
    let walSig = "none";
    try {
      const walStat = fs12.statSync(`${dbPath}-wal`);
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
    if (titles === void 0) {
      return cached?.titles.get(conversationId);
    }
    lruSet(this.summariesDbCache, dbPath, { signature, titles }, MAX_DB_CACHE_ENTRIES);
    return titles.get(conversationId);
  }
  readCachedMetadataJsonTitle(metaPath, conversationId) {
    let stat;
    try {
      stat = fs12.statSync(metaPath);
      if (!stat.isFile() || stat.size > MAX_METADATA_JSON_BYTES) {
        this.metadataJsonCache.delete(metaPath);
        return void 0;
      }
    } catch {
      this.metadataJsonCache.delete(metaPath);
      return void 0;
    }
    const cached = this.metadataJsonCache.get(metaPath);
    if (cached && cached.ino === stat.ino && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) {
      lruTouch(this.metadataJsonCache, metaPath, cached);
      return cached.titles.get(conversationId);
    }
    let titles;
    try {
      titles = parseMetadataJsonTitles(fs12.readFileSync(metaPath, "utf8"));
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
        titles
      },
      MAX_META_CACHE_ENTRIES
    );
    return titles.get(conversationId);
  }
  resolveTitle(opts) {
    const cid = opts.conversationId?.trim();
    if (!cid) return void 0;
    const candidateDirs = [
      deriveAntigravityDataDir(opts.artifactDirectoryPath),
      deriveAntigravityDataDir(opts.transcriptPath),
      ...this.explicitDataDirs ?? getAntigravityDataDirs()
    ];
    const dataDirs = [];
    const seen = /* @__PURE__ */ new Set();
    for (const dir of candidateDirs) {
      if (!dir || !dir.trim()) continue;
      const resolved = path10.resolve(dir);
      if (!seen.has(resolved)) {
        seen.add(resolved);
        dataDirs.push(resolved);
      }
    }
    const safeSegment = isSafeConversationIdSegment(cid);
    for (const dataDir of dataDirs) {
      if (safeSegment) {
        const pbtxtTitle = this.readCachedAnnotationTitle(path10.join(dataDir, "annotations", `${cid}.pbtxt`));
        if (pbtxtTitle) return pbtxtTitle;
      }
      const dbTitle = this.readCachedSummariesDbTitle(path10.join(dataDir, "conversation_summaries.db"), cid);
      if (dbTitle) return dbTitle;
      const metaTitle = this.readCachedMetadataJsonTitle(
        path10.join(dataDir, "cache", "conversation_metadata.json"),
        cid
      );
      if (metaTitle) return metaTitle;
    }
    return void 0;
  }
};

// src/hub/session-title.ts
var DEFAULT_MAX_TITLE_CHARS = 120;
var CHUNK_BYTES = 32 * 1024;
var MAX_SCAN_BYTES = 256 * 1024;
var MAX_CACHE_ENTRIES = 500;
var MAX_PARTIAL_CONTENT_CHARS = 2048;
var GENERIC_HEADING_LABELS = /* @__PURE__ */ new Set([
  "goal",
  "task",
  "objective",
  "context",
  "background",
  "summary",
  "problem",
  "request",
  "prompt",
  "\u76EE\u6807",
  "\u4EFB\u52A1",
  "\u4EFB\u52A1\u76EE\u6807",
  "\u80CC\u666F",
  "\u9700\u6C42",
  "\u95EE\u9898",
  "\u6458\u8981"
]);
var PI_COMMAND_PREFIX_RE = /^\/(?:pi-delegate|pi-monitor|skill:[a-zA-Z0-9._-]+)(?:\s+([\s\S]+))?$/i;
var BARE_PI_COMMAND_RE = /^\/(?:pi-delegate|pi-monitor|skill:[a-zA-Z0-9._-]+)$/i;
function truncateTitle(text, maxChars = DEFAULT_MAX_TITLE_CHARS) {
  const chars = Array.from(text);
  if (chars.length <= maxChars) return text;
  if (maxChars <= 1) return "\u2026";
  return `${chars.slice(0, maxChars - 1).join("").trimEnd()}\u2026`;
}
function isGenericHeading(text) {
  const key = text.replace(/[:：]+$/, "").trim().toLowerCase();
  return GENERIC_HEADING_LABELS.has(key);
}
function normalizeTitleText(raw, maxChars = DEFAULT_MAX_TITLE_CHARS) {
  if (!raw || !raw.trim()) return void 0;
  let text = stripUserEnvelope(raw);
  if (/^\s*<USER_REQUEST>/i.test(text) && !/<\/USER_REQUEST>/i.test(text)) {
    text = text.replace(/^\s*<USER_REQUEST>\s*/i, "");
  }
  text = text.replace(/<EPHEMERAL_MESSAGE>[\s\S]*?<\/EPHEMERAL_MESSAGE>/gi, "").replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, "");
  const withoutSkill = text.replace(/^(?:\s*<skill\b[^>]*>[\s\S]*?<\/skill>\s*)+/i, "");
  if (withoutSkill.trim()) {
    text = withoutSkill;
  }
  text = text.replace(/\r?\n*Attached files available in the workspace:[\s\S]*$/i, "").replace(/<!--[\s\S]*?-->/g, "").replace(/\[([^\]\r\n]+)\]\([^)\r\n]+\)/g, "$1");
  const candidates = [];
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
    const skipIfNext = isBareCommand || isHeading && isGenericHeading(line);
    candidates.push({ text: line, skipIfNext });
  }
  if (candidates.length === 0) return void 0;
  let startIdx = 0;
  while (startIdx < candidates.length - 1 && candidates[startIdx].skipIfNext) {
    startIdx++;
  }
  const first = candidates[startIdx].text;
  const second = startIdx + 1 < candidates.length ? candidates[startIdx + 1].text : void 0;
  let combined = first;
  if (second && (first.endsWith(":") || first.endsWith("\uFF1A") || Array.from(first).length < 10)) {
    combined = first.endsWith("\uFF1A") ? `${first}${second}` : `${first} ${second}`;
  }
  combined = combined.replace(/\s+/g, " ").trim();
  if (!combined) return void 0;
  return truncateTitle(combined, maxChars);
}
function parseUserInputLine(rawLine) {
  const trimmed = rawLine.trim();
  if (!trimmed || !trimmed.includes('"USER_INPUT"')) return void 0;
  try {
    const obj = JSON.parse(trimmed);
    if (obj && obj.type === "USER_INPUT" && typeof obj.content === "string") {
      return normalizeTitleText(obj.content);
    }
  } catch {
    return void 0;
  }
  return void 0;
}
function parseOversizedPartialUserInput(partial) {
  if (!partial.includes('"USER_INPUT"')) return void 0;
  if (!/"type"\s*:\s*"USER_INPUT"/.test(partial)) return void 0;
  const match = /"content"\s*:\s*"/.exec(partial);
  if (!match) return void 0;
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
  if (!slice) return void 0;
  try {
    const content = JSON.parse(`"${slice}"`);
    if (typeof content === "string") {
      return normalizeTitleText(content);
    }
  } catch {
    return void 0;
  }
  return void 0;
}
function readFirstTranscriptTitle(transcriptPath) {
  if (!transcriptPath) return void 0;
  let fd;
  try {
    fd = fs13.openSync(transcriptPath, "r");
    const decoder = new StringDecoder("utf8");
    const buf = Buffer.allocUnsafe(CHUNK_BYTES);
    let leftover = "";
    let bytesReadTotal = 0;
    let eof = false;
    while (bytesReadTotal < MAX_SCAN_BYTES) {
      const toRead = Math.min(CHUNK_BYTES, MAX_SCAN_BYTES - bytesReadTotal);
      const n = fs13.readSync(fd, buf, 0, toRead, bytesReadTotal);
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
      return parseUserInputLine(leftover) ?? (!eof ? parseOversizedPartialUserInput(leftover) : void 0);
    }
  } catch {
    return void 0;
  } finally {
    if (fd !== void 0) {
      try {
        fs13.closeSync(fd);
      } catch {
      }
    }
  }
  return void 0;
}
function extractTextFromMessageContent(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts = [];
  for (const item of content) {
    if (!item || typeof item !== "object") continue;
    const rec = item;
    if (rec.type === "text" && typeof rec.text === "string" && rec.text.trim()) {
      parts.push(rec.text);
    }
  }
  return parts.join("\n");
}
function extractTitleFromSessionManager(sm) {
  if (!sm || typeof sm.getBranch !== "function") return {};
  let explicitTitle;
  let firstUserTitle;
  try {
    for (const rawEntry of sm.getBranch()) {
      if (!rawEntry || typeof rawEntry !== "object") continue;
      const entry = rawEntry;
      if (entry.type === "session_info" && typeof entry.name === "string") {
        const cleaned = cleanExplicitTitle(entry.name);
        if (cleaned) explicitTitle = cleaned;
        continue;
      }
      if (!firstUserTitle && entry.type === "message" && entry.message && typeof entry.message === "object") {
        const msg = entry.message;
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
var SessionTitleResolver = class {
  cache = /* @__PURE__ */ new Map();
  agyTitles;
  constructor(opts) {
    this.agyTitles = new AntigravityTitleStore(
      opts?.antigravityDataDirs !== void 0 ? { dataDirs: opts.antigravityDataDirs } : void 0
    );
  }
  readCachedTranscriptTitle(transcriptPath) {
    if (!transcriptPath) return void 0;
    let stat;
    try {
      stat = fs13.statSync(transcriptPath);
      if (!stat.isFile()) return void 0;
    } catch {
      this.cache.delete(transcriptPath);
      return void 0;
    }
    const cached = this.cache.get(transcriptPath);
    if (cached && cached.ino === stat.ino && (cached.title !== void 0 && stat.size >= cached.size || cached.mtimeMs === stat.mtimeMs && cached.size === stat.size)) {
      this.cache.delete(transcriptPath);
      this.cache.set(transcriptPath, cached);
      return cached.title;
    }
    const title = readFirstTranscriptTitle(transcriptPath);
    if (this.cache.has(transcriptPath)) {
      this.cache.delete(transcriptPath);
    } else if (this.cache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey !== void 0) this.cache.delete(oldestKey);
    }
    this.cache.set(transcriptPath, {
      ino: stat.ino,
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      title
    });
    return title;
  }
  resolve(opts) {
    const bridgeTitle = cleanExplicitTitle(opts.bridge?.title);
    if (bridgeTitle) return bridgeTitle;
    const smTitles = extractTitleFromSessionManager(opts.sessionManager);
    if (smTitles.explicitTitle) return smTitles.explicitTitle;
    const agyTitle = this.agyTitles.resolveTitle({
      conversationId: opts.conversationId ?? opts.bridge?.conversationId,
      transcriptPath: opts.bridge?.transcriptPath,
      artifactDirectoryPath: opts.bridge?.artifactDirectoryPath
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
};

// src/hub/thinking-trace.ts
var MAX_LIVE_THINKING_CHARS = 16e3;
var MAX_DONE_THINKING_CHARS = 8e3;
var MAX_THINKING_BLOCKS = 60;
var DONE_HEAD_CHARS = 2400;
var DONE_ELLIPSIS = "\n\n\u2026\n\n";
function trimCompletedThinking(text, alreadyTailTruncated, maxDoneChars) {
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
    truncated: true
  };
}
function readThinkingContentBlock(partial, contentIndex) {
  const block = partial?.content?.[contentIndex];
  if (block && block.type === "thinking") return block;
  return void 0;
}
function readToolCallBlock(partial, contentIndex) {
  const block = partial?.content?.[contentIndex];
  if (block && block.type === "toolCall") return block;
  return void 0;
}
function extractReasoningDetailsText(signature) {
  if (!signature || signature[0] !== "[") return "";
  try {
    const parsed = JSON.parse(signature);
    if (!Array.isArray(parsed)) return "";
    const parts = [];
    for (const entry of parsed) {
      if (!entry || typeof entry !== "object") continue;
      const rec = entry;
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
var RunTraceTracker = class {
  constructor(run, opts) {
    this.run = run;
    this.now = opts?.now ?? (() => (/* @__PURE__ */ new Date()).toISOString());
    this.maxLiveChars = opts?.maxLiveChars ?? MAX_LIVE_THINKING_CHARS;
    this.maxDoneChars = opts?.maxDoneChars ?? MAX_DONE_THINKING_CHARS;
    this.maxBlocks = opts?.maxBlocks ?? MAX_THINKING_BLOCKS;
    this.run.thinkingTrace ??= [];
    const ts = this.now();
    this.run.liveActivity = {
      phase: "starting",
      startedAt: ts,
      updatedAt: ts,
      turn: 0
    };
  }
  now;
  maxLiveChars;
  maxDoneChars;
  maxBlocks;
  seq = 0;
  turn = 0;
  thinkingCounter = 0;
  hadThinkingInAssistantMsg = false;
  openThinking = /* @__PURE__ */ new Map();
  turnThinkingByIndex = /* @__PURE__ */ new Map();
  activeTools = /* @__PURE__ */ new Map();
  streamingToolNames = /* @__PURE__ */ new Map();
  nextSeq() {
    return ++this.seq;
  }
  currentTurn() {
    return Math.max(1, this.turn);
  }
  setPhase(phase, detail) {
    const ts = this.now();
    const turn = this.turn;
    const prev = this.run.liveActivity;
    if (prev && prev.phase === phase && prev.detail === detail && prev.turn === turn) {
      prev.updatedAt = ts;
      return false;
    }
    this.run.liveActivity = {
      phase,
      ...detail ? { detail } : {},
      startedAt: ts,
      updatedAt: ts,
      turn
    };
    return true;
  }
  touchActivity() {
    if (this.run.liveActivity) {
      this.run.liveActivity.updatedAt = this.now();
    }
  }
  enforceBlockLimit() {
    const list = this.run.thinkingTrace;
    if (!list || list.length <= this.maxBlocks) return;
    while (list.length > this.maxBlocks) {
      const idx = list.findIndex((item) => item.status === "done");
      if (idx === -1) break;
      list.splice(idx, 1);
    }
  }
  startThinkingBlock(contentIndex, partial, readRedactedInitialText = true) {
    const existing = this.openThinking.get(contentIndex);
    if (existing) return existing;
    const ts = this.now();
    if (this.turn === 0) this.turn = 1;
    const block = readThinkingContentBlock(partial, contentIndex);
    const isRedacted = Boolean(block?.redacted);
    const initialText = readRedactedInitialText && isRedacted && typeof block?.thinking === "string" ? block.thinking : "";
    const trimmedInitial = initialText.length > this.maxLiveChars ? initialText.slice(-this.maxLiveChars) : initialText;
    const item = {
      id: `think-${++this.thinkingCounter}`,
      seq: this.nextSeq(),
      turn: this.turn,
      text: trimmedInitial,
      totalChars: initialText.length,
      ...initialText.length > this.maxLiveChars ? { truncated: true } : {},
      ...isRedacted ? { redacted: true } : {},
      status: "streaming",
      startedAt: ts,
      updatedAt: ts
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
  appendThinkingDelta(contentIndex, delta, partial) {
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
  finalizeThinkingItem(contentIndex, item, finalContent, partial) {
    const ts = this.now();
    const block = readThinkingContentBlock(partial, contentIndex);
    const resolvedFinal = typeof finalContent === "string" && finalContent.length > 0 ? finalContent : extractReasoningDetailsText(block?.thinkingSignature);
    if (resolvedFinal.length > 0 && (item.totalChars === 0 || !item.truncated && resolvedFinal.length > item.text.length)) {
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
  endThinkingBlock(contentIndex, finalContent, partial) {
    const existing = this.openThinking.get(contentIndex);
    if (existing) {
      this.openThinking.delete(contentIndex);
      this.finalizeThinkingItem(contentIndex, existing, finalContent, partial);
      this.touchActivity();
      return true;
    }
    const previous = this.turnThinkingByIndex.get(contentIndex);
    if (previous && previous !== "dropped") {
      this.touchActivity();
      return false;
    }
    const block = readThinkingContentBlock(partial, contentIndex);
    const resolvedFinal = typeof finalContent === "string" && finalContent.trim().length > 0 ? finalContent : extractReasoningDetailsText(block?.thinkingSignature);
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
  closeAllOpenThinking() {
    if (this.openThinking.size === 0) return false;
    const entries = [...this.openThinking.entries()];
    this.openThinking.clear();
    for (const [contentIndex, item] of entries) {
      this.finalizeThinkingItem(contentIndex, item);
    }
    return true;
  }
  handleEvent(event) {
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
              structuralChange: !wasOpen || becameTruncated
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
          const msg = event.message;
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
  finish() {
    this.closeAllOpenThinking();
    this.turnThinkingByIndex.clear();
    this.activeTools.clear();
    this.streamingToolNames.clear();
    this.run.liveActivity = void 0;
  }
};

// src/hub/worktree-manager.ts
import { execFileSync as execFileSync3 } from "node:child_process";
import crypto3 from "node:crypto";
import fs14 from "node:fs";
import path11 from "node:path";
var MAX_UNTRACKED_CARRYOVER_BYTES = 10 * 1024 * 1024;
function writeJsonAtomic3(filePath, data) {
  fs14.mkdirSync(path11.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs14.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf8");
    fs14.renameSync(tmp, filePath);
  } catch (err) {
    try {
      if (fs14.existsSync(tmp)) fs14.unlinkSync(tmp);
    } catch {
    }
    throw err;
  }
}
function gitText2(args, cwd, input) {
  return execFileSync3("git", args, {
    cwd,
    encoding: "utf8",
    input,
    stdio: [input !== void 0 ? "pipe" : "ignore", "pipe", "pipe"],
    maxBuffer: 20 * 1024 * 1024
  });
}
function gitBuffer(args, cwd) {
  return execFileSync3("git", args, {
    cwd,
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 20 * 1024 * 1024
  });
}
function parseConflictFilesFromStderr(stderrText) {
  const files = /* @__PURE__ */ new Set();
  for (const line of stderrText.split(/\r?\n/)) {
    const m1 = line.match(/error:\s+patch failed:\s+(.+?):\d+/);
    if (m1?.[1]) files.add(m1[1].trim());
    const m2 = line.match(/error:\s+(.+?):\s+(?:already exists in working directory|does not match index|patch does not apply)/);
    if (m2?.[1]) files.add(m2[1].trim());
  }
  return [...files];
}
var WorktreeManager = class {
  worktreesDir;
  registryPath;
  constructor(paths) {
    this.worktreesDir = path11.join(paths.dataDir, "worktrees");
    this.registryPath = path11.join(this.worktreesDir, "registry.json");
  }
  readRegistry() {
    if (!fs14.existsSync(this.registryPath)) {
      return { version: 1, entries: {} };
    }
    try {
      const parsed = JSON.parse(fs14.readFileSync(this.registryPath, "utf8"));
      if (parsed && parsed.entries && typeof parsed.entries === "object") {
        return { version: 1, entries: parsed.entries };
      }
    } catch {
    }
    return { version: 1, entries: {} };
  }
  writeRegistry(registry) {
    writeJsonAtomic3(this.registryPath, registry);
  }
  createWorktree(opts) {
    let repoRoot;
    try {
      repoRoot = gitText2(["rev-parse", "--show-toplevel"], opts.primaryCwd).trim();
    } catch {
      throw new Error("Git worktree isolation requires a Git repository.");
    }
    let headSha;
    try {
      headSha = gitText2(["rev-parse", "--verify", "HEAD"], repoRoot).trim();
    } catch {
      throw new Error("Git worktree isolation requires at least one commit (HEAD) in the repository.");
    }
    const relSubdir = path11.relative(repoRoot, path11.resolve(opts.primaryCwd));
    const repoHash = crypto3.createHash("sha256").update(repoRoot).digest("hex").slice(0, 12);
    const worktreeRoot = path11.join(this.worktreesDir, repoHash, opts.runId);
    fs14.mkdirSync(path11.dirname(worktreeRoot), { recursive: true });
    if (fs14.existsSync(worktreeRoot)) {
      fs14.rmSync(worktreeRoot, { recursive: true, force: true });
    }
    gitText2(["worktree", "add", "--detach", worktreeRoot, headSha], repoRoot);
    if (opts.copyDirty) {
      try {
        const dirtyPatch = gitBuffer(["diff", "--binary", "--no-color", "HEAD"], repoRoot);
        if (dirtyPatch.length > 0) {
          gitText2(["apply", "--whitespace=nowarn"], worktreeRoot, dirtyPatch);
        }
      } catch {
      }
      try {
        const rawUntracked = gitText2(["ls-files", "--others", "--exclude-standard", "-z"], repoRoot);
        for (const rel of rawUntracked.split("\0")) {
          if (!rel || rel === "node_modules" || rel.startsWith("node_modules/")) continue;
          const src = path11.join(repoRoot, rel);
          const dst = path11.join(worktreeRoot, rel);
          try {
            const st = fs14.lstatSync(src);
            if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_UNTRACKED_CARRYOVER_BYTES) continue;
            fs14.mkdirSync(path11.dirname(dst), { recursive: true });
            fs14.copyFileSync(src, dst);
          } catch {
          }
        }
      } catch {
      }
    }
    const symlinkedDirs = [];
    const rootNm = path11.join(repoRoot, "node_modules");
    const wtNm = path11.join(worktreeRoot, "node_modules");
    if (fs14.existsSync(rootNm) && !fs14.existsSync(wtNm)) {
      try {
        execFileSync3("git", ["check-ignore", "-q", "node_modules"], {
          cwd: repoRoot,
          stdio: ["ignore", "ignore", "ignore"]
        });
        fs14.symlinkSync(rootNm, wtNm, process.platform === "win32" ? "junction" : "dir");
        symlinkedDirs.push("node_modules");
      } catch {
      }
    }
    const worktreeCwd = relSubdir && relSubdir !== "." ? path11.join(worktreeRoot, relSubdir) : worktreeRoot;
    const baseline = captureGitBaseline(worktreeCwd, new Set(symlinkedDirs));
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const record = {
      runId: opts.runId,
      conversationId: opts.conversationId,
      branchId: opts.branchId,
      repoRoot,
      primaryCwd: opts.primaryCwd,
      worktreeRoot,
      worktreeCwd,
      baselineSha: baseline.baselineSha ?? headSha,
      symlinkedDirs,
      status: "active",
      createdAt: now,
      updatedAt: now
    };
    const registry = this.readRegistry();
    registry.entries[opts.runId] = { record, baseline };
    this.writeRegistry(registry);
    return { record, baseline };
  }
  markStatus(runId, status) {
    const registry = this.readRegistry();
    const entry = registry.entries[runId];
    if (!entry) return void 0;
    entry.record.status = status;
    entry.record.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
    this.writeRegistry(registry);
    return structuredClone(entry.record);
  }
  getRecord(runId) {
    const entry = this.readRegistry().entries[runId];
    return entry ? structuredClone(entry.record) : void 0;
  }
  listWorktrees(conversationId) {
    const entries = Object.values(this.readRegistry().entries);
    return entries.map((e) => e.record).filter((r) => !conversationId || r.conversationId === conversationId).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map((r) => structuredClone(r));
  }
  applyWorktreeToPrimary(runId, opts) {
    const registry = this.readRegistry();
    const entry = registry.entries[runId];
    if (!entry) {
      throw new Error(`Worktree record not found for run ${runId}.`);
    }
    const { record, baseline } = entry;
    if (record.status === "cleaned") {
      throw new Error(`Worktree for run ${runId} has already been cleaned up.`);
    }
    if (record.status === "applied") {
      throw new Error(`Worktree for run ${runId} has already been applied.`);
    }
    if (!fs14.existsSync(record.worktreeRoot)) {
      throw new Error(`Worktree directory missing on disk: ${record.worktreeRoot}`);
    }
    const artifacts = extractNetDeltaArtifacts(record.worktreeCwd, baseline, new Set(record.symlinkedDirs));
    const conflictFiles = /* @__PURE__ */ new Set();
    if (artifacts.trackedPatch.trim().length > 0) {
      try {
        gitText2(["apply", "--check", "--whitespace=nowarn"], record.repoRoot, artifacts.trackedPatch);
      } catch (err) {
        const stderr = err && typeof err === "object" && "stderr" in err ? String(err.stderr ?? "") : String(err);
        const parsed = parseConflictFilesFromStderr(stderr);
        if (parsed.length > 0) {
          for (const f of parsed) conflictFiles.add(f);
        } else {
          conflictFiles.add("(tracked patch conflict)");
        }
      }
    }
    for (const added of artifacts.addedFiles) {
      const dst = path11.join(record.repoRoot, added.relPath);
      if (fs14.existsSync(dst)) {
        try {
          const existingBuf = fs14.readFileSync(dst);
          if (!existingBuf.equals(added.content)) {
            conflictFiles.add(added.relPath);
          }
        } catch {
          conflictFiles.add(added.relPath);
        }
      }
    }
    if (conflictFiles.size > 0) {
      const list = [...conflictFiles];
      record.status = "conflict";
      record.conflictFiles = list;
      record.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
      this.writeRegistry(registry);
      return {
        applied: false,
        status: "conflict",
        filesApplied: [],
        conflictFiles: list,
        cleaned: false,
        record: structuredClone(record),
        message: `Conflicts detected in primary workspace for: ${list.join(", ")}. Primary workspace was NOT modified.`
      };
    }
    const filesApplied = /* @__PURE__ */ new Set();
    if (artifacts.trackedPatch.trim().length > 0) {
      gitText2(["apply", "--whitespace=nowarn"], record.repoRoot, artifacts.trackedPatch);
      for (const line of artifacts.trackedPatch.split("\n")) {
        const m = line.match(/^\+\+\+\s+(?:b\/)?(.+)$/);
        if (m?.[1] && m[1] !== "/dev/null") filesApplied.add(m[1].trim());
        const d = line.match(/^---\s+(?:a\/)?(.+)$/);
        if (d?.[1] && d[1] !== "/dev/null") filesApplied.add(d[1].trim());
      }
    }
    for (const added of artifacts.addedFiles) {
      const dst = path11.join(record.repoRoot, added.relPath);
      fs14.mkdirSync(path11.dirname(dst), { recursive: true });
      fs14.writeFileSync(dst, added.content);
      filesApplied.add(added.relPath);
    }
    for (const delRel of artifacts.deletedFiles) {
      const dst = path11.join(record.repoRoot, delRel);
      if (fs14.existsSync(dst)) {
        fs14.unlinkSync(dst);
        filesApplied.add(delRel);
      }
    }
    const now = (/* @__PURE__ */ new Date()).toISOString();
    record.status = "applied";
    record.appliedAt = now;
    record.updatedAt = now;
    record.conflictFiles = void 0;
    this.writeRegistry(registry);
    let finalRecord = structuredClone(record);
    let cleaned = false;
    if (opts?.cleanupAfter) {
      const cleanRes = this.cleanupWorktree(runId, { force: true });
      finalRecord = cleanRes.record;
      cleaned = true;
    }
    return {
      applied: true,
      status: finalRecord.status,
      filesApplied: [...filesApplied],
      cleaned,
      record: finalRecord,
      message: `Applied ${filesApplied.size} file(s) from worktree ${runId} to primary workspace${cleaned ? " and cleaned worktree" : ""}.`
    };
  }
  cleanupWorktree(runId, opts) {
    const registry = this.readRegistry();
    const entry = registry.entries[runId];
    if (!entry) {
      throw new Error(`Worktree record not found for run ${runId}.`);
    }
    const { record } = entry;
    if (record.status === "active" && !opts?.force) {
      throw new Error(`Cannot clean up active worktree for running job ${runId}. Abort first or pass force=true.`);
    }
    for (const dir of record.symlinkedDirs) {
      const linkPath = path11.join(record.worktreeRoot, dir);
      try {
        if (fs14.lstatSync(linkPath).isSymbolicLink()) {
          fs14.unlinkSync(linkPath);
        }
      } catch {
      }
    }
    if (fs14.existsSync(record.worktreeRoot)) {
      try {
        gitText2(["worktree", "remove", "--force", record.worktreeRoot], record.repoRoot);
      } catch {
        fs14.rmSync(record.worktreeRoot, { recursive: true, force: true });
      }
    }
    try {
      gitText2(["worktree", "prune"], record.repoRoot);
    } catch {
    }
    const now = (/* @__PURE__ */ new Date()).toISOString();
    record.status = "cleaned";
    record.cleanedAt = now;
    record.updatedAt = now;
    this.writeRegistry(registry);
    return {
      cleaned: true,
      record: structuredClone(record)
    };
  }
  pruneOrphans() {
    const registry = this.readRegistry();
    let dirty = false;
    for (const entry of Object.values(registry.entries)) {
      if (entry.record.status !== "cleaned" && !fs14.existsSync(entry.record.worktreeRoot)) {
        entry.record.status = "cleaned";
        entry.record.cleanedAt = entry.record.cleanedAt ?? (/* @__PURE__ */ new Date()).toISOString();
        entry.record.updatedAt = entry.record.cleanedAt;
        dirty = true;
      }
    }
    if (dirty) {
      this.writeRegistry(registry);
    }
  }
};

// src/runtime.ts
import fs15 from "node:fs";
import path12 from "node:path";
import { DefaultResourceLoader, ModelRuntime, SettingsManager } from "@earendil-works/pi-coding-agent";
var ANTIGRAVITY_TOOL_ALIAS_HINT = [
  "Tool Compatibility Note for Loaded Antigravity Skills:",
  "Some loaded skills may reference Antigravity host tool names. Execute those instructions using your equivalent Pi built-in tools:",
  "- view_file / read_file -> read",
  "- write_to_file / write_file -> write",
  "- replace_file_content / multi_replace_file_content / edit_file -> edit",
  "- run_command -> bash",
  "- grep_search / search_directory -> grep",
  "- find_by_name / find_file -> find",
  "- list_dir / list_directory -> ls"
].join("\n");
function readJsonRecord(filePath) {
  if (!fs15.existsSync(filePath)) return {};
  return JSON.parse(fs15.readFileSync(filePath, "utf8"));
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
        fs15.mkdirSync(path12.dirname(this.overlayAuthPath), { recursive: true, mode: 448 });
        fs15.writeFileSync(this.overlayAuthPath, JSON.stringify(overlay, null, 2), { mode: 384 });
      }
      return next ?? current;
    });
  }
  delete(providerId, options) {
    return this.enqueue(providerId, async () => {
      options?.signal?.throwIfAborted();
      const overlay = readJsonRecord(this.overlayAuthPath);
      overlay[providerId] = null;
      fs15.mkdirSync(path12.dirname(this.overlayAuthPath), { recursive: true, mode: 448 });
      fs15.writeFileSync(this.overlayAuthPath, JSON.stringify(overlay, null, 2), { mode: 384 });
    });
  }
};
function resolveModelsPath(agentDir, hostDir) {
  const hostModels = path12.join(hostDir, "models.json");
  const localModels = path12.join(agentDir, "models.json");
  if (fs15.existsSync(hostModels) && fs15.existsSync(localModels)) {
    const hostCfg = JSON.parse(fs15.readFileSync(hostModels, "utf8"));
    const localCfg = JSON.parse(fs15.readFileSync(localModels, "utf8"));
    const merged = { ...hostCfg, ...localCfg, providers: { ...hostCfg.providers, ...localCfg.providers } };
    const mergedPath = path12.join(agentDir, "models.merged.json");
    fs15.writeFileSync(mergedPath, JSON.stringify(merged, null, 2));
    return mergedPath;
  }
  return fs15.existsSync(localModels) ? localModels : hostModels;
}
function collectAntigravityRules(cwd) {
  const out = [];
  const geminiMd = path12.join(cwd, "GEMINI.md");
  if (fs15.existsSync(geminiMd)) {
    out.push({ path: geminiMd, content: fs15.readFileSync(geminiMd, "utf8") });
  }
  const rulesDir = path12.join(cwd, ".agents", "rules");
  if (fs15.existsSync(rulesDir)) {
    for (const file of fs15.readdirSync(rulesDir).sort()) {
      if (!file.endsWith(".md")) continue;
      const full = path12.join(rulesDir, file);
      const content = fs15.readFileSync(full, "utf8");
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
  const agentDir = path12.join(dataDir, "agent");
  const sessionsDir = path12.join(dataDir, "sessions");
  const logsDir = path12.join(dataDir, "logs");
  for (const d of [agentDir, sessionsDir, logsDir]) {
    fs15.mkdirSync(d, { recursive: true });
  }
  return { dataDir, agentDir, sessionsDir, logsDir, hostDir: getHostPiAgentDir() };
}
function createIsolatedSettingsManager(cwd, paths) {
  const localSettings = path12.join(paths.agentDir, "settings.json");
  const hostSettings = path12.join(paths.hostDir, "settings.json");
  if (!fs15.existsSync(localSettings) && fs15.existsSync(hostSettings)) {
    const raw = JSON.parse(fs15.readFileSync(hostSettings, "utf8"));
    const seeded = {};
    for (const key of ["defaultProvider", "defaultModel", "defaultThinkingLevel"]) {
      if (raw[key] !== void 0) seeded[key] = raw[key];
    }
    fs15.writeFileSync(localSettings, JSON.stringify(seeded, null, 2));
  }
  return SettingsManager.create(cwd, paths.agentDir);
}
async function createIsolatedModelRuntime(paths = getIsolatedPaths()) {
  const credentials = new ReadOnlyHostCredentialStore(
    path12.join(paths.hostDir, "auth.json"),
    path12.join(paths.agentDir, "auth-overlay.json")
  );
  return ModelRuntime.create({
    credentials,
    modelsPath: resolveModelsPath(paths.agentDir, paths.hostDir),
    modelsStorePath: path12.join(paths.agentDir, "models-store.json")
  });
}
async function createIsolatedResourceLoader(cwd, agentDir, skillsSnapshot) {
  const extraRules = collectAntigravityRules(cwd);
  const additionalSkillPaths = skillsSnapshot ? skillsSnapshot.loaded.map((s) => s.filePath) : [];
  const appendSystemPrompt = additionalSkillPaths.length > 0 ? [ANTIGRAVITY_TOOL_ALIAS_HINT] : [];
  const loader = new DefaultResourceLoader({
    cwd,
    agentDir,
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    additionalSkillPaths,
    appendSystemPrompt,
    agentsFilesOverride: (current) => ({
      agentsFiles: [...current.agentsFiles, ...extraRules]
    })
  });
  await loader.reload();
  return loader;
}

// src/session-hub.ts
var MAX_RUNS_PER_CONV = 20;
var LIVE_DIFF_THROTTLE_MS = 1500;
var DEFAULT_STREAM_COALESCE_MS = 35;
var MAX_STREAM_WAIT_MS = 5e3;
var SessionHub = class {
  paths = getIsolatedPaths();
  modelConfig = new ModelConfigStore(this.paths);
  runtimeConfig = new RuntimeConfigStore(this.paths);
  branchStore = new BranchStore(this.paths);
  worktreeManager = new WorktreeManager(this.paths);
  titleResolver = new SessionTitleResolver();
  runtimePromise;
  managed = /* @__PURE__ */ new Map();
  runs = /* @__PURE__ */ new Map();
  latestRunByConv = /* @__PURE__ */ new Map();
  activeRunsByConv = /* @__PURE__ */ new Map();
  runHistoryByConv = /* @__PURE__ */ new Map();
  activeInPlaceByRepo = /* @__PURE__ */ new Map();
  runCwds = /* @__PURE__ */ new Map();
  runBaselines = /* @__PURE__ */ new Map();
  runSymlinks = /* @__PURE__ */ new Map();
  runTouchedFiles = /* @__PURE__ */ new Map();
  runFullOutputs = /* @__PURE__ */ new Map();
  pendingCompactKeys = /* @__PURE__ */ new Set();
  runWaiters = /* @__PURE__ */ new Map();
  convWaiters = /* @__PURE__ */ new Map();
  runPromises = /* @__PURE__ */ new Map();
  runProgressListeners = /* @__PURE__ */ new Map();
  activeWatcherCounts = /* @__PURE__ */ new Map();
  activeWaitCancelers = /* @__PURE__ */ new Set();
  modelService = new ModelService({
    getModelRuntime: () => this.getModelRuntime(),
    modelConfig: this.modelConfig,
    listManagedSessions: () => [...this.managed.values()],
    resolveConversationId: (cid) => this.resolveConversationId(cid)
  });
  constructor() {
    try {
      this.worktreeManager.pruneOrphans();
    } catch {
    }
  }
  getModelRuntime() {
    this.runtimePromise ??= createIsolatedModelRuntime(this.paths);
    return this.runtimePromise;
  }
  resolveConversationId(conversationId) {
    if (conversationId) return conversationId;
    return readBridgeContext()?.conversationId ?? "default";
  }
  managedKey(cid, branchId, cwd) {
    return `${cid}::${branchId}::${path13.resolve(cwd)}`;
  }
  compactKey(cid, branchId) {
    return `${cid}::${branchId}`;
  }
  isBranchStreaming(cid, branchId) {
    for (const entry of this.managed.values()) {
      if (entry.conversationId === cid && entry.branchId === branchId && entry.session.isStreaming) {
        return true;
      }
    }
    const activeIds = this.activeRunsByConv.get(cid);
    if (activeIds) {
      for (const rid of activeIds) {
        const r = this.runs.get(rid);
        if (r && r.status === "running" && (r.branchId ?? MAIN_BRANCH_ID) === branchId) {
          return true;
        }
      }
    }
    return false;
  }
  runningBranchIdsForConv(cid) {
    const out = /* @__PURE__ */ new Set();
    const activeIds = this.activeRunsByConv.get(cid);
    if (activeIds) {
      for (const rid of activeIds) {
        const r = this.runs.get(rid);
        if (r && r.status === "running") {
          out.add(r.branchId ?? MAIN_BRANCH_ID);
        }
      }
    }
    for (const entry of this.managed.values()) {
      if (entry.conversationId === cid && entry.session.isStreaming) {
        out.add(entry.branchId);
      }
    }
    return out;
  }
  findManagedForBranch(cid, branchId, cwd) {
    if (cwd) {
      const exact = this.managed.get(this.managedKey(cid, branchId, cwd));
      if (exact) return exact;
    }
    for (const entry of this.managed.values()) {
      if (entry.conversationId === cid && entry.branchId === branchId) {
        return entry;
      }
    }
    return void 0;
  }
  disposeManagedWhere(predicate) {
    for (const [k, entry] of this.managed.entries()) {
      if (predicate(entry)) {
        entry.session.dispose();
        this.managed.delete(k);
      }
    }
  }
  resolveBranchContextUsage(cid, branchId, cwd, fallbackWindow) {
    const pendingCompact = this.pendingCompactKeys.has(this.compactKey(cid, branchId));
    const active = this.findManagedForBranch(cid, branchId, cwd);
    if (active) {
      return buildContextUsageSnapshot({
        session: active.session,
        contextWindow: active.session.model?.contextWindow ?? fallbackWindow,
        pendingCompact
      });
    }
    const branchMeta = this.branchStore.getBranch(cid, branchId);
    if (fs16.existsSync(branchMeta.sessionFile)) {
      try {
        const sm = SessionManager4.open(branchMeta.sessionFile, this.paths.sessionsDir, cwd || process.cwd());
        return buildContextUsageSnapshot({
          sm,
          contextWindow: fallbackWindow,
          pendingCompact
        });
      } catch {
      }
    }
    return buildContextUsageSnapshot({ contextWindow: fallbackWindow, pendingCompact });
  }
  async syncAndOpen(opts) {
    const cid = this.resolveConversationId(opts.conversationId);
    const bridge = readBridgeContext(cid === "default" ? void 0 : cid) ?? readBridgeContext();
    const cwd = path13.resolve(opts.cwd);
    const tools = opts.tools ?? DEFAULT_TOOLS;
    const toolsKey = tools.join(",");
    const mKey = this.managedKey(cid, opts.branchId, cwd);
    const existing = this.managed.get(mKey);
    if (existing?.session.isStreaming) {
      throw new Error(
        `Pi Partner already has an active run on branch ${opts.branchId} for conversation ${cid}. Use steer, status, or abort.`
      );
    }
    const branchMeta = this.branchStore.getBranch(cid, opts.branchId);
    const modelRuntime = await this.getModelRuntime();
    const avail = await modelRuntime.getAvailable();
    const config = this.modelConfig.read();
    const { targetModel, effectiveThinking } = resolveTargetModelForRun(avail, config, cid, opts);
    const sm = existing ? existing.session.sessionManager : SessionManager4.open(branchMeta.sessionFile, this.paths.sessionsDir, cwd);
    const skillsSnapshot = resolveSkillsSnapshot(cwd);
    const skillSyncContext = buildSkillSyncContext(skillsSnapshot);
    const cursor = readSyncCursor(sm);
    const delta = translateTranscriptDelta({
      transcriptPath: bridge?.transcriptPath,
      artifactDirectoryPath: bridge?.artifactDirectoryPath,
      afterStepIndex: cursor.lastSyncedStepIndex,
      prevArtifactHashes: cursor.artifactHashes,
      fallbackModel: bridge?.modelName,
      skillSyncContext
    });
    if (delta.messages.length > 0 || delta.lastStepIndex > cursor.lastSyncedStepIndex) {
      if (existing) {
        existing.session.dispose();
        this.managed.delete(mKey);
      }
      for (const msg of delta.messages) {
        sm.appendMessage(msg);
      }
      sm.appendCustomEntry("pi-partner-sync", {
        lastSyncedStepIndex: delta.lastStepIndex,
        artifactHashes: delta.artifactHashes
      });
    }
    const current = this.managed.get(mKey);
    if (current && current.cwd === cwd && current.toolsKey === toolsKey && current.skillsFingerprint === skillsSnapshot.fingerprint) {
      await applyModelToSession(current.session, targetModel, effectiveThinking);
      return { cid, branchId: opts.branchId, cwd, session: current.session, delta, skillsSnapshot };
    }
    if (current) {
      current.session.dispose();
      this.managed.delete(mKey);
    }
    const settingsManager = createIsolatedSettingsManager(cwd, this.paths);
    const resourceLoader = await createIsolatedResourceLoader(cwd, this.paths.agentDir, skillsSnapshot);
    const { session } = await createAgentSession({
      cwd,
      agentDir: this.paths.agentDir,
      modelRuntime,
      model: targetModel,
      thinkingLevel: effectiveThinking,
      tools,
      resourceLoader,
      sessionManager: sm,
      settingsManager
    });
    if (!session.model) {
      session.dispose();
      throw new Error("No authenticated Pi model available. Configure a model/key in ~/.pi/agent/models.json or auth.json.");
    }
    await applyModelToSession(session, targetModel, effectiveThinking);
    this.managed.set(mKey, {
      conversationId: cid,
      branchId: opts.branchId,
      session,
      cwd,
      toolsKey,
      skillsFingerprint: skillsSnapshot.fingerprint,
      skillsSnapshot
    });
    return { cid, branchId: opts.branchId, cwd, session, delta, skillsSnapshot };
  }
  async execute(params) {
    if (params.signal?.aborted) {
      throw new Error("Pi Partner execution was aborted before start.");
    }
    const cid = this.resolveConversationId(params.conversationId);
    const bridge = readBridgeContext(cid === "default" ? void 0 : cid) ?? readBridgeContext();
    const primaryCwd = path13.resolve(params.cwd || bridge?.cwd || process.cwd());
    const repoRoot = findGitRepoRoot(primaryCwd);
    const repoLockKey = repoRoot || primaryCwd;
    const repoBusyInPlace = this.activeInPlaceByRepo.has(repoLockKey);
    const effectivePolicy = typeof params.worktree === "boolean" ? params.worktree ? "always" : "in_place" : this.runtimeConfig.read().worktreeMode;
    if (effectivePolicy === "in_place" && repoBusyInPlace) {
      const holder = this.activeInPlaceByRepo.get(repoLockKey);
      throw new Error(
        `Workspace already has an active in-place run (${holder}). Wait for completion or pass worktree=true for isolated concurrent execution.`
      );
    }
    if (effectivePolicy === "smart" && repoBusyInPlace && !repoRoot) {
      const holder = this.activeInPlaceByRepo.get(repoLockKey);
      throw new Error(
        `Non-Git workspace already has an active in-place run (${holder}). Wait for it to finish before starting another.`
      );
    }
    const useWorktree = effectivePolicy === "always" || effectivePolicy === "smart" && repoBusyInPlace;
    const runId = randomUUID2().slice(0, 8);
    const baseBranchId = params.branchId ?? this.branchStore.getActiveBranchId(cid);
    this.branchStore.getBranch(cid, baseBranchId);
    let targetBranchId = baseBranchId;
    if (params.fork) {
      const forked = this.branchStore.forkBranch(cid, {
        fromBranchId: baseBranchId,
        label: params.forkLabel ?? params.label,
        cwd: primaryCwd,
        setActive: false
      });
      targetBranchId = forked.branchId;
    } else if (this.isBranchStreaming(cid, baseBranchId)) {
      const forked = this.branchStore.forkBranch(cid, {
        fromBranchId: baseBranchId,
        label: params.label || `worker-${runId}`,
        cwd: primaryCwd,
        setActive: false
      });
      targetBranchId = forked.branchId;
    }
    let inPlaceLockReserved = false;
    let wtRecord;
    let baseline;
    let runCwd;
    let ignoredDirs = /* @__PURE__ */ new Set();
    try {
      if (useWorktree) {
        const wt = this.worktreeManager.createWorktree({
          primaryCwd,
          runId,
          conversationId: cid,
          branchId: targetBranchId,
          copyDirty: !repoBusyInPlace
        });
        wtRecord = wt.record;
        baseline = wt.baseline;
        runCwd = wtRecord.worktreeCwd;
        ignoredDirs = new Set(wtRecord.symlinkedDirs);
      } else {
        this.activeInPlaceByRepo.set(repoLockKey, runId);
        inPlaceLockReserved = true;
        runCwd = primaryCwd;
        baseline = captureGitBaseline(primaryCwd);
      }
    } catch (err) {
      if (inPlaceLockReserved && this.activeInPlaceByRepo.get(repoLockKey) === runId) {
        this.activeInPlaceByRepo.delete(repoLockKey);
      }
      throw err;
    }
    const logPath = path13.join(this.paths.logsDir, `${runId}.log`);
    const touchedByPi = /* @__PURE__ */ new Set();
    const prevLatest = this.latestRunByConv.get(cid);
    const run = {
      runId,
      conversationId: cid,
      status: "running",
      task: params.task,
      ...params.label?.trim() ? { label: params.label.trim() } : {},
      branchId: targetBranchId,
      executionMode: useWorktree ? "worktree" : "in_place",
      ...wtRecord ? { worktree: wtRecord } : {},
      model: params.provider && params.model ? `${params.provider}/${params.model}` : params.model,
      thinkingLevel: params.thinkingLevel,
      startedAt: (/* @__PURE__ */ new Date()).toISOString(),
      syncedSteps: 0,
      translatedMessages: 0,
      toolTrace: [],
      thinkingTrace: [],
      streamRev: 1,
      structureRev: 1,
      outputText: "",
      modifiedFiles: [],
      logPath
    };
    const traceTracker = new RunTraceTracker(run);
    this.runs.set(runId, run);
    this.latestRunByConv.set(cid, run);
    this.runCwds.set(runId, runCwd);
    this.runBaselines.set(runId, baseline);
    this.runSymlinks.set(runId, ignoredDirs);
    this.runTouchedFiles.set(runId, touchedByPi);
    const history = this.runHistoryByConv.get(cid) ?? [];
    history.unshift(runId);
    if (history.length > MAX_RUNS_PER_CONV) history.length = MAX_RUNS_PER_CONV;
    this.runHistoryByConv.set(cid, history);
    let activeSet = this.activeRunsByConv.get(cid);
    if (!activeSet) {
      activeSet = /* @__PURE__ */ new Set();
      this.activeRunsByConv.set(cid, activeSet);
    }
    activeSet.add(runId);
    this.notifyRunUpdate(run, true);
    let session;
    let delta;
    let skillsSnapshot;
    try {
      ({ session, delta, skillsSnapshot } = await this.syncAndOpen({
        conversationId: cid,
        branchId: targetBranchId,
        cwd: runCwd,
        provider: params.provider,
        model: params.model,
        thinkingLevel: params.thinkingLevel,
        tools: params.tools
      }));
    } catch (err) {
      activeSet.delete(runId);
      if (activeSet.size === 0) this.activeRunsByConv.delete(cid);
      if (inPlaceLockReserved && this.activeInPlaceByRepo.get(repoLockKey) === runId) {
        this.activeInPlaceByRepo.delete(repoLockKey);
      }
      if (wtRecord) {
        try {
          this.worktreeManager.cleanupWorktree(runId, { force: true });
        } catch {
        }
      }
      this.runs.delete(runId);
      this.runCwds.delete(runId);
      this.runBaselines.delete(runId);
      this.runSymlinks.delete(runId);
      this.runTouchedFiles.delete(runId);
      const hIdx = history.indexOf(runId);
      if (hIdx !== -1) history.splice(hIdx, 1);
      if (prevLatest) this.latestRunByConv.set(cid, prevLatest);
      else this.latestRunByConv.delete(cid);
      this.wakeWaiters(runId, cid, true);
      throw err;
    }
    run.model = session.model ? `${session.model.provider}/${session.model.id}` : run.model;
    run.thinkingLevel = session.thinkingLevel;
    run.syncedSteps = delta.stats.syncedSteps;
    run.translatedMessages = delta.messages.length;
    run.contextUsage = buildContextUsageSnapshot({
      session,
      contextWindow: session.model?.contextWindow,
      pendingCompact: this.pendingCompactKeys.has(this.compactKey(cid, targetBranchId))
    });
    this.branchStore.recordRun(cid, targetBranchId, runId, "running");
    this.notifyRunUpdate(run, true);
    const logStream = fs16.createWriteStream(logPath, { flags: "a" });
    const log = (line) => logStream.write(`[${(/* @__PURE__ */ new Date()).toISOString()}] ${line}
`);
    log(
      `RUN ${runId} cid=${cid} branch=${targetBranchId} mode=${run.executionMode} cwd=${runCwd} model=${run.model} syncedSteps=${run.syncedSteps}`
    );
    let progressStep = 0;
    const emitProgress = (message) => {
      const listeners = this.runProgressListeners.get(runId);
      if (!listeners || listeners.size === 0) return;
      for (const listener of [...listeners]) {
        try {
          listener({ progress: progressStep, message });
        } catch {
        }
      }
    };
    let assistantAborted = false;
    let lastDiffSyncMs = 0;
    let lastThinkingProgressMs = 0;
    let rawOutputAccumulator = "";
    const refreshLiveDiff = () => {
      const now = Date.now();
      if (now - lastDiffSyncMs < LIVE_DIFF_THROTTLE_MS) return;
      lastDiffSyncMs = now;
      try {
        const net2 = computeNetDeltaDiff(runCwd, baseline, touchedByPi, { ignoredDirs });
        run.modifiedFiles = net2.modifiedFiles;
        run.diffSummary = net2.diffSummary;
      } catch {
      }
    };
    const unsub = session.subscribe((event) => {
      const traceUpdate = traceTracker.handleEvent(event);
      let isStructural = Boolean(traceUpdate.structuralChange);
      let hasUpdate = Boolean(
        traceUpdate.thinkingStarted || traceUpdate.thinkingDelta || traceUpdate.structuralChange || traceUpdate.activityTouched
      );
      if (traceUpdate.thinkingStarted) {
        lastThinkingProgressMs = Date.now();
        emitProgress("Thinking...");
        log(`THINKING_START turn=${traceTracker.currentTurn()}`);
      } else if (traceUpdate.thinkingDelta) {
        const nowMs = Date.now();
        if (nowMs - lastThinkingProgressMs >= 5e3) {
          lastThinkingProgressMs = nowMs;
          emitProgress("Thinking...");
        }
      }
      if (event.type === "message_update" && event.assistantMessageEvent.type === "thinking_end") {
        const chars = event.assistantMessageEvent.content?.length ?? 0;
        if (chars > 0) log(`THINKING_END turn=${traceTracker.currentTurn()} chars=${chars}`);
      } else if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
        const wasEmpty = rawOutputAccumulator.length === 0;
        rawOutputAccumulator += event.assistantMessageEvent.delta;
        run.outputText = rawOutputAccumulator;
        if (event.assistantMessageEvent.delta.length > 0) {
          hasUpdate = true;
          if (wasEmpty) isStructural = true;
        }
      } else if (event.type === "tool_execution_start") {
        const args = event.args ?? {};
        if ((event.toolName === "edit" || event.toolName === "write") && typeof args.path === "string") {
          touchedByPi.add(args.path);
        }
        const preview = summarize(args);
        run.toolTrace.push({
          id: event.toolCallId,
          seq: traceTracker.nextSeq(),
          turn: traceTracker.currentTurn(),
          name: event.toolName,
          argsPreview: preview,
          status: "running",
          startedAt: (/* @__PURE__ */ new Date()).toISOString()
        });
        progressStep++;
        emitProgress(`Running ${event.toolName}: ${summarize(args, 120)}`);
        log(`TOOL_START ${event.toolName} ${preview}`);
        hasUpdate = true;
        isStructural = true;
      } else if (event.type === "tool_execution_end") {
        const item = run.toolTrace.find((t) => t.id === event.toolCallId);
        const resPreview = summarize(event.result, 400);
        if (item) {
          item.status = event.isError ? "error" : "done";
          item.resultPreview = resPreview;
          item.endedAt = (/* @__PURE__ */ new Date()).toISOString();
        }
        if (event.toolName === "edit" || event.toolName === "write" || event.toolName === "bash") {
          refreshLiveDiff();
        }
        emitProgress(`Finished ${event.toolName} (${event.isError ? "error" : "ok"})`);
        log(`TOOL_END ${event.toolName} error=${event.isError} ${resPreview}`);
        hasUpdate = true;
        isStructural = true;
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
        run.contextUsage = buildContextUsageSnapshot({
          session,
          contextWindow: session.model?.contextWindow,
          pendingCompact: this.pendingCompactKeys.has(this.compactKey(cid, targetBranchId))
        });
        hasUpdate = true;
        isStructural = true;
      }
      if (hasUpdate) {
        this.notifyRunUpdate(run, isStructural);
      }
    });
    const runPromise = (async () => {
      try {
        if (params.signal?.aborted) {
          run.status = "aborted";
        } else {
          const effectivePrompt = expandExplicitSkillPrompt(params.task, skillsSnapshot);
          await session.prompt(effectivePrompt, { expandPromptTemplates: false });
        }
        const fullOutput = session.getLastAssistantText() || rawOutputAccumulator || run.outputText;
        this.runFullOutputs.set(runId, fullOutput);
        try {
          saveFullOutput(this.paths.logsDir, runId, fullOutput);
        } catch {
        }
        const paged = truncateMarkdownBlockSafe(
          fullOutput,
          params.maxOutputChars ?? DEFAULT_MAX_OUTPUT_CHARS
        );
        run.outputText = paged.preview;
        run.outputTotalChars = paged.totalChars;
        run.outputTruncated = paged.truncated;
        run.outputNextOffset = paged.nextOffset;
        const net2 = computeNetDeltaDiff(runCwd, baseline, touchedByPi, { ignoredDirs });
        run.modifiedFiles = net2.modifiedFiles;
        run.diffSummary = net2.diffSummary;
        if (run.status === "running") {
          run.status = assistantAborted ? "aborted" : run.error ? "failed" : "completed";
        }
        if (wtRecord) {
          run.worktree = this.worktreeManager.markStatus(runId, "ready") ?? wtRecord;
        }
        const cKey = this.compactKey(cid, targetBranchId);
        if (run.status === "completed" && this.pendingCompactKeys.has(cKey)) {
          this.pendingCompactKeys.delete(cKey);
          try {
            await session.compact();
            run.compactedAfterRun = true;
          } catch (compactErr) {
            log(`QUEUED_COMPACT_ERROR ${compactErr instanceof Error ? compactErr.message : String(compactErr)}`);
          }
        }
        run.contextUsage = buildContextUsageSnapshot({
          session,
          contextWindow: session.model?.contextWindow,
          pendingCompact: this.pendingCompactKeys.has(cKey)
        });
        this.branchStore.recordRun(cid, targetBranchId, runId, run.status);
        log(`DONE status=${run.status}
${fullOutput}`);
      } catch (err) {
        run.status = run.status === "aborted" ? "aborted" : "failed";
        run.error = err instanceof Error ? err.message : String(err);
        const fullOutput = rawOutputAccumulator || run.outputText;
        if (fullOutput) {
          this.runFullOutputs.set(runId, fullOutput);
          try {
            saveFullOutput(this.paths.logsDir, runId, fullOutput);
          } catch {
          }
          const paged = truncateMarkdownBlockSafe(
            fullOutput,
            params.maxOutputChars ?? DEFAULT_MAX_OUTPUT_CHARS
          );
          run.outputText = paged.preview;
          run.outputTotalChars = paged.totalChars;
          run.outputTruncated = paged.truncated;
          run.outputNextOffset = paged.nextOffset;
        }
        if (wtRecord) {
          run.worktree = this.worktreeManager.markStatus(runId, "ready") ?? wtRecord;
        }
        this.branchStore.recordRun(cid, targetBranchId, runId, run.status);
        log(`ERROR ${run.error}`);
      } finally {
        traceTracker.finish();
        if (inPlaceLockReserved && this.activeInPlaceByRepo.get(repoLockKey) === runId) {
          this.activeInPlaceByRepo.delete(repoLockKey);
        }
        const setForConv = this.activeRunsByConv.get(cid);
        if (setForConv) {
          setForConv.delete(runId);
          if (setForConv.size === 0) this.activeRunsByConv.delete(cid);
        }
        run.endedAt = (/* @__PURE__ */ new Date()).toISOString();
        this.notifyRunUpdate(run, true);
        emitProgress(`Completed run ${runId} [${run.status}]`);
        this.runPromises.delete(runId);
        this.runProgressListeners.delete(runId);
        this.activeWatcherCounts.delete(runId);
        unsub();
        logStream.end();
      }
    })();
    this.runPromises.set(runId, runPromise);
    if (params.mode === "async") return structuredClone(run);
    return this.awaitRunOrTimer(runId, {
      waitSeconds: params.waitSeconds,
      waitMs: params.waitMs,
      signal: params.signal,
      onProgress: params.onProgress,
      initialProgressMessage: `Started Pi Partner run ${runId} (${run.model ?? "default"}, branch=${targetBranchId})`
    });
  }
  async awaitRunOrTimer(runId, opts) {
    const run = this.runs.get(runId);
    if (!run) throw new Error(`Run not found: ${runId}`);
    const runPromise = this.runPromises.get(runId);
    if (run.status !== "running" || !runPromise) {
      return structuredClone(run);
    }
    let listeners = this.runProgressListeners.get(runId);
    if (!listeners) {
      listeners = /* @__PURE__ */ new Set();
      this.runProgressListeners.set(runId, listeners);
    }
    if (opts?.onProgress) {
      listeners.add(opts.onProgress);
      if (opts.initialProgressMessage) {
        try {
          opts.onProgress({ progress: 0, message: opts.initialProgressMessage });
        } catch {
        }
      }
    }
    const onSignalAbort = () => {
      void this.abort(run.conversationId, runId).catch(() => void 0);
    };
    if (opts?.signal) {
      if (opts.signal.aborted) onSignalAbort();
      else opts.signal.addEventListener("abort", onSignalAbort, { once: true });
    }
    this.activeWatcherCounts.set(runId, (this.activeWatcherCounts.get(runId) ?? 0) + 1);
    const timeoutMs = opts?.waitMs !== void 0 ? Math.max(1, opts.waitMs) : opts?.waitSeconds !== void 0 ? Math.max(1, opts.waitSeconds) * 1e3 : void 0;
    let timer;
    let cancelWait;
    let runSettled = false;
    const trackedRun = runPromise.finally(() => {
      runSettled = true;
    });
    try {
      if (timeoutMs !== void 0) {
        await Promise.race([
          trackedRun,
          new Promise((resolve) => {
            cancelWait = () => {
              if (timer !== void 0) {
                clearTimeout(timer);
                timer = void 0;
              }
              resolve();
            };
            this.activeWaitCancelers.add(cancelWait);
            timer = setTimeout(cancelWait, timeoutMs);
          })
        ]);
      } else {
        await trackedRun;
      }
    } finally {
      if (timer !== void 0) clearTimeout(timer);
      if (cancelWait) this.activeWaitCancelers.delete(cancelWait);
      opts?.signal?.removeEventListener("abort", onSignalAbort);
      if (opts?.onProgress) {
        listeners.delete(opts.onProgress);
        if (listeners.size === 0) this.runProgressListeners.delete(runId);
      }
      const nextCount = (this.activeWatcherCounts.get(runId) ?? 1) - 1;
      if (nextCount <= 0) this.activeWatcherCounts.delete(runId);
      else this.activeWatcherCounts.set(runId, nextCount);
    }
    if (!runSettled && run.status === "running") {
      const runCwd = this.runCwds.get(runId);
      const baseline = this.runBaselines.get(runId);
      if (runCwd && baseline && run.worktree?.status !== "cleaned" && fs16.existsSync(runCwd)) {
        try {
          const touched = this.runTouchedFiles.get(runId) ?? /* @__PURE__ */ new Set();
          const ignoredDirs = this.runSymlinks.get(runId);
          const net2 = computeNetDeltaDiff(runCwd, baseline, touched, { ignoredDirs });
          run.modifiedFiles = net2.modifiedFiles;
          run.diffSummary = net2.diffSummary;
        } catch {
        }
      }
    }
    return structuredClone(run);
  }
  async wait(params) {
    if (params.signal?.aborted) {
      throw new Error("Pi Partner wait was aborted before start.");
    }
    const { cid, run } = this.resolveTargetRunOrSession(params.conversationId, params.runId);
    if (!run) {
      throw new Error(`No Pi Partner run found for conversation ${cid}${params.runId ? ` (run ${params.runId})` : ""}.`);
    }
    return this.awaitRunOrTimer(run.runId, {
      waitSeconds: params.waitSeconds,
      waitMs: params.waitMs,
      signal: params.signal,
      onProgress: params.onProgress,
      initialProgressMessage: `Watching Pi Partner run ${run.runId} (${run.model ?? "default"})`
    });
  }
  wakeWaiters(runId, conversationId, structural) {
    const runSet = this.runWaiters.get(runId);
    if (runSet) {
      for (const cb of [...runSet]) cb(structural);
    }
    const convSet = this.convWaiters.get(conversationId);
    if (convSet) {
      for (const cb of [...convSet]) cb(structural);
    }
  }
  notifyRunUpdate(run, structural) {
    run.streamRev = (run.streamRev ?? 0) + 1;
    if (structural) {
      run.structureRev = (run.structureRev ?? 0) + 1;
    }
    this.wakeWaiters(run.runId, run.conversationId, structural);
  }
  async waitForRunUpdate(conversationId, runId, opts) {
    const waitMs = Math.max(0, Math.min(MAX_STREAM_WAIT_MS, Math.floor(opts?.waitMs ?? 0)));
    if (waitMs <= 0 || opts?.signal?.aborted) return;
    const cid = runId ? this.runs.get(runId)?.conversationId : this.resolveConversationId(conversationId);
    const target = runId ? this.runs.get(runId) : cid ? this.latestRunByConv.get(cid) : void 0;
    if (target) {
      if (target.status !== "running") return;
      if (opts?.sinceRev !== void 0 && (target.streamRev ?? 0) > opts.sinceRev) return;
    } else if (runId || !cid) {
      return;
    }
    const coalesceMs = Math.max(0, Math.min(200, Math.floor(opts?.coalesceMs ?? DEFAULT_STREAM_COALESCE_MS)));
    await new Promise((resolve) => {
      let settled = false;
      let timeoutTimer;
      let coalesceTimer;
      const waiterMap = target ? this.runWaiters : this.convWaiters;
      const waiterKey = target ? target.runId : cid;
      const cleanup = () => {
        if (settled) return;
        settled = true;
        if (timeoutTimer !== void 0) clearTimeout(timeoutTimer);
        if (coalesceTimer !== void 0) clearTimeout(coalesceTimer);
        const set2 = waiterMap.get(waiterKey);
        if (set2) {
          set2.delete(onNotify);
          if (set2.size === 0) waiterMap.delete(waiterKey);
        }
        opts?.signal?.removeEventListener("abort", onAbort);
        resolve();
      };
      const onAbort = () => cleanup();
      const onNotify = (structural) => {
        if (settled) return;
        if (structural || coalesceMs <= 0) {
          cleanup();
          return;
        }
        if (coalesceTimer === void 0) {
          coalesceTimer = setTimeout(cleanup, coalesceMs);
        }
      };
      let set = waiterMap.get(waiterKey);
      if (!set) {
        set = /* @__PURE__ */ new Set();
        waiterMap.set(waiterKey, set);
      }
      set.add(onNotify);
      opts?.signal?.addEventListener("abort", onAbort, { once: true });
      timeoutTimer = setTimeout(cleanup, waitMs);
    });
  }
  getStatusDelta(conversationId, runId, opts) {
    if (opts?.sinceRev === void 0 || opts?.sinceStructureRev === void 0) return void 0;
    const r = runId ? this.runs.get(runId) : this.latestRunByConv.get(this.resolveConversationId(conversationId));
    if (!r || r.status !== "running") return void 0;
    const streamRev = r.streamRev ?? 0;
    const structureRev = r.structureRev ?? 0;
    if (structureRev !== opts.sinceStructureRev) return void 0;
    if (streamRev === opts.sinceRev) {
      return {
        delta: true,
        unchanged: true,
        runId: r.runId,
        conversationId: r.conversationId,
        status: r.status,
        streamRev,
        structureRev
      };
    }
    let thinkingDelta;
    const activeThinking = r.thinkingTrace?.find((item) => item.status === "streaming");
    if (activeThinking) {
      if (opts.thinkingId !== activeThinking.id || typeof opts.thinkingChars !== "number") {
        return void 0;
      }
      if (opts.thinkingChars > activeThinking.totalChars) return void 0;
      const deltaLen = activeThinking.totalChars - opts.thinkingChars;
      if (deltaLen > activeThinking.text.length) return void 0;
      if (deltaLen > 0) {
        thinkingDelta = {
          id: activeThinking.id,
          append: activeThinking.text.slice(activeThinking.text.length - deltaLen),
          totalChars: activeThinking.totalChars,
          ...activeThinking.truncated ? { truncated: true } : {},
          updatedAt: activeThinking.updatedAt
        };
      }
    } else if (opts.thinkingId) {
      return void 0;
    }
    let outputDelta;
    const prevOutputChars = opts.outputChars ?? 0;
    if (r.outputText.length < prevOutputChars) return void 0;
    if (r.outputText.length > prevOutputChars) {
      outputDelta = {
        append: r.outputText.slice(prevOutputChars),
        totalChars: r.outputText.length
      };
    }
    return {
      delta: true,
      runId: r.runId,
      conversationId: r.conversationId,
      status: r.status,
      streamRev,
      structureRev,
      ...thinkingDelta ? { thinkingDelta } : {},
      ...outputDelta ? { outputDelta } : {},
      ...r.liveActivity?.updatedAt ? { liveActivityUpdatedAt: r.liveActivity.updatedAt } : {}
    };
  }
  getConversationRuns(conversationId) {
    const cid = this.resolveConversationId(conversationId);
    const ids = this.runHistoryByConv.get(cid) ?? [];
    const out = [];
    for (const rid of ids) {
      const r = this.runs.get(rid);
      if (r) out.push(structuredClone(r));
    }
    return out;
  }
  getStatus(conversationId, runId, opts) {
    const r = runId ? this.runs.get(runId) : this.latestRunByConv.get(this.resolveConversationId(conversationId));
    if (!r) return void 0;
    const cloned = structuredClone(r);
    const baseline = this.runBaselines.get(r.runId);
    const ignoredDirs = this.runSymlinks.get(r.runId);
    const runCwd = this.runCwds.get(r.runId);
    if (opts?.includeDiff || opts?.diffFile) {
      if (runCwd && baseline && r.worktree?.status !== "cleaned" && fs16.existsSync(runCwd)) {
        const touched = this.runTouchedFiles.get(r.runId) ?? /* @__PURE__ */ new Set();
        if (opts.diffFile) {
          const single = computeNetDeltaDiff(runCwd, baseline, touched, {
            ignoredDirs,
            targetFile: opts.diffFile
          });
          const foundFile = single.diffSummary.files[0];
          if (foundFile) {
            const baseFiles = cloned.diffSummary?.files ? [...cloned.diffSummary.files] : [];
            const idx = baseFiles.findIndex((f) => f.path === foundFile.path);
            if (idx !== -1) baseFiles[idx] = foundFile;
            else baseFiles.push(foundFile);
            cloned.diffSummary = {
              isGitRepo: single.diffSummary.isGitRepo,
              filesCount: Math.max(cloned.diffSummary?.filesCount ?? 0, baseFiles.length),
              totalAdditions: cloned.diffSummary?.totalAdditions ?? foundFile.additions,
              totalDeletions: cloned.diffSummary?.totalDeletions ?? foundFile.deletions,
              truncated: false,
              files: baseFiles
            };
          }
        } else {
          const liveNet = computeNetDeltaDiff(runCwd, baseline, touched, { ignoredDirs });
          cloned.modifiedFiles = liveNet.modifiedFiles;
          cloned.diffSummary = liveNet.diffSummary;
        }
      }
    }
    if (opts?.offset !== void 0 || opts?.limit !== void 0) {
      const fullText = this.runFullOutputs.get(r.runId) ?? readFullOutput(this.paths.logsDir, r.runId) ?? r.outputText;
      cloned.outputPage = sliceOutputPage(fullText, opts.offset ?? 0, opts.limit ?? DEFAULT_MAX_OUTPUT_CHARS);
    }
    if (opts?.includeRuns) {
      cloned.runs = this.getConversationRuns(r.conversationId);
    }
    return cloned;
  }
  resolveTargetRunOrSession(conversationId, runId) {
    if (runId) {
      const run = this.runs.get(runId);
      if (!run) throw new Error(`Run not found: ${runId}`);
      const entry2 = this.findManagedForBranch(
        run.conversationId,
        run.branchId ?? MAIN_BRANCH_ID,
        this.runCwds.get(run.runId)
      );
      return { cid: run.conversationId, run, entry: entry2 };
    }
    const cid = this.resolveConversationId(conversationId);
    const activeIds = [...this.activeRunsByConv.get(cid) ?? []];
    if (activeIds.length > 1) {
      throw new Error(
        `Multiple active Pi Partner runs for conversation ${cid}: ${activeIds.join(", ")}. Specify runId.`
      );
    }
    if (activeIds.length === 1) {
      const run = this.runs.get(activeIds[0]);
      const entry2 = run ? this.findManagedForBranch(cid, run.branchId ?? MAIN_BRANCH_ID, this.runCwds.get(run.runId)) : void 0;
      return { cid, run, entry: entry2 };
    }
    const activeBranchId = this.branchStore.getActiveBranchId(cid);
    const entry = this.findManagedForBranch(cid, activeBranchId);
    return { cid, run: this.latestRunByConv.get(cid), entry };
  }
  async steer(conversationId, message, delivery, runId) {
    const { cid, run, entry } = this.resolveTargetRunOrSession(conversationId, runId);
    if (!entry) throw new Error(`No active Pi session for conversation ${cid}${runId ? ` (run ${runId})` : ""}`);
    const isActive = (!run || run.status === "running") && entry.session.isStreaming;
    if (!isActive) {
      return {
        conversationId: cid,
        runId: run?.runId,
        delivery,
        delivered: false,
        isStreaming: false,
        runStatus: run?.status,
        watcherAttached: false
      };
    }
    if (delivery === "followUp") await entry.session.followUp(message);
    else await entry.session.steer(message);
    return {
      conversationId: cid,
      runId: run?.runId,
      delivery,
      delivered: true,
      isStreaming: entry.session.isStreaming,
      runStatus: run?.status,
      watcherAttached: run ? (this.activeWatcherCounts.get(run.runId) ?? 0) > 0 : false
    };
  }
  async abort(conversationId, runId) {
    const { cid, run, entry } = this.resolveTargetRunOrSession(conversationId, runId);
    if (run && run.status === "running") {
      run.status = "aborted";
      this.notifyRunUpdate(run, true);
    }
    if (!entry) {
      return { conversationId: cid, runId: run?.runId, aborted: false };
    }
    await entry.session.abort();
    return { conversationId: cid, runId: run?.runId, aborted: true };
  }
  async listSessions() {
    const bridgeMap = new Map(listBridgeContexts().map((b) => [b.conversationId, b]));
    const ids = /* @__PURE__ */ new Set([...bridgeMap.keys()]);
    for (const entry of this.managed.values()) {
      ids.add(entry.conversationId);
    }
    if (fs16.existsSync(this.paths.sessionsDir)) {
      for (const f of fs16.readdirSync(this.paths.sessionsDir)) {
        if (f.endsWith(".jsonl") && !f.includes("__fork_")) {
          ids.add(f.slice(0, -6));
        }
      }
    }
    const mr = await this.getModelRuntime();
    const avail = await mr.getAvailable();
    const config = this.modelConfig.read();
    for (const cid of Object.keys(config.sessionOverrides)) ids.add(cid);
    const disabledSet = new Set(config.disabledModels);
    const effectiveDefault = resolveEffectiveDefault(avail, config);
    const out = [];
    for (const cid of ids) {
      const activeBranchId = this.branchStore.getActiveBranchId(cid);
      const activeBranch = this.branchStore.getBranch(cid, activeBranchId);
      const runningBranches = this.runningBranchIdsForConv(cid);
      const branches = this.branchStore.listBranches(cid, runningBranches);
      const active = this.findManagedForBranch(cid, activeBranchId);
      const bridge = bridgeMap.get(cid);
      const sessionCwd = active?.cwd || bridge?.cwd || process.cwd();
      let sm = active?.session.sessionManager;
      if (!sm && fs16.existsSync(activeBranch.sessionFile)) {
        try {
          sm = SessionManager4.open(activeBranch.sessionFile, this.paths.sessionsDir, sessionCwd);
        } catch {
          sm = void 0;
        }
      }
      const lastSyncedStepIndex = sm ? readSyncCursor(sm).lastSyncedStepIndex : -1;
      const ov = config.sessionOverrides[cid];
      const ovKey = ov ? modelKey(ov.provider, ov.model) : void 0;
      const ovAvailable = ov && ovKey && !disabledSet.has(ovKey) ? avail.find((m) => m.provider === ov.provider && m.id === ov.model) : void 0;
      let model;
      let modelSource;
      let overrideModel;
      let overrideThinkingLevel;
      let thinkingLevel;
      let contextWindow;
      if (ov && ovAvailable) {
        modelSource = "override";
        model = modelKey(ovAvailable.provider, ovAvailable.id);
        overrideModel = model;
        overrideThinkingLevel = ov.thinkingLevel;
        contextWindow = ovAvailable.contextWindow;
        thinkingLevel = clampThinking(
          ovAvailable,
          ov.thinkingLevel ?? config.defaultThinkingLevel ?? (ovAvailable.reasoning ? "medium" : "off")
        );
      } else {
        modelSource = "default";
        model = effectiveDefault.model ? modelKey(effectiveDefault.model.provider, effectiveDefault.model.id) : void 0;
        contextWindow = effectiveDefault.model?.contextWindow;
        thinkingLevel = effectiveDefault.thinkingLevel;
      }
      const pendingCompact = this.pendingCompactKeys.has(this.compactKey(cid, activeBranchId));
      const contextUsage = active ? buildContextUsageSnapshot({
        session: active.session,
        contextWindow: active.session.model?.contextWindow ?? contextWindow,
        pendingCompact
      }) : buildContextUsageSnapshot({
        sm,
        contextWindow,
        pendingCompact
      });
      const runIds = this.runHistoryByConv.get(cid);
      const latestRun = this.latestRunByConv.get(cid) ?? (runIds?.[0] ? this.runs.get(runIds[0]) : void 0);
      const earliestRunId = runIds && runIds.length > 0 ? runIds[runIds.length - 1] : void 0;
      const earliestRun = earliestRunId ? this.runs.get(earliestRunId) : void 0;
      const title = this.titleResolver.resolve({
        conversationId: cid,
        bridge,
        sessionManager: sm,
        runLabel: latestRun?.label ?? earliestRun?.label,
        runTask: earliestRun?.task ?? latestRun?.task
      });
      out.push({
        conversationId: cid,
        ...title ? { title } : {},
        cwd: sessionCwd,
        sessionFile: activeBranch.sessionFile,
        model,
        modelSource,
        overrideModel,
        overrideThinkingLevel,
        thinkingLevel,
        lastSyncedStepIndex,
        lastRunStatus: this.latestRunByConv.get(cid)?.status,
        activeBranchId,
        branchCount: branches.length,
        activeRunCount: this.activeRunsByConv.get(cid)?.size ?? 0,
        contextUsage,
        updatedAt: bridge?.updatedAt || ov?.updatedAt || activeBranch.updatedAt || (/* @__PURE__ */ new Date()).toISOString()
      });
    }
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  getSkillsSnapshot(opts) {
    const cid = this.resolveConversationId(opts?.conversationId);
    const activeBranchId = this.branchStore.getActiveBranchId(cid);
    const active = this.findManagedForBranch(cid, activeBranchId);
    const bridge = readBridgeContext(cid === "default" ? void 0 : cid) ?? readBridgeContext();
    const cwd = opts?.cwd || active?.cwd || bridge?.cwd || process.cwd();
    return resolveSkillsSnapshot(cwd);
  }
  inspectSync(conversationId) {
    const cid = this.resolveConversationId(conversationId);
    const activeBranchId = this.branchStore.getActiveBranchId(cid);
    const branchMeta = this.branchStore.getBranch(cid, activeBranchId);
    const active = this.findManagedForBranch(cid, activeBranchId);
    const bridge = readBridgeContext(cid === "default" ? void 0 : cid) ?? readBridgeContext();
    const cwd = active?.cwd || bridge?.cwd || process.cwd();
    const skillsSnapshot = resolveSkillsSnapshot(cwd);
    let sm = active?.session.sessionManager;
    if (!sm && fs16.existsSync(branchMeta.sessionFile)) {
      try {
        sm = SessionManager4.open(branchMeta.sessionFile, this.paths.sessionsDir, cwd);
      } catch {
        sm = void 0;
      }
    }
    const snapshot = buildInspectSnapshot({
      cid,
      bridge,
      sessionFile: branchMeta.sessionFile,
      sessionsDir: this.paths.sessionsDir,
      active,
      sessionManager: sm,
      skillsSnapshot,
      skillSyncContext: buildSkillSyncContext(skillsSnapshot)
    });
    const runningBranches = this.runningBranchIdsForConv(cid);
    const branches = this.branchStore.listBranches(cid, runningBranches);
    const contextUsage = active ? buildContextUsageSnapshot({
      session: active.session,
      contextWindow: active.session.model?.contextWindow,
      pendingCompact: this.pendingCompactKeys.has(this.compactKey(cid, activeBranchId))
    }) : buildContextUsageSnapshot({
      sm,
      pendingCompact: this.pendingCompactKeys.has(this.compactKey(cid, activeBranchId))
    });
    const runIds = this.runHistoryByConv.get(cid);
    const latestRun = this.latestRunByConv.get(cid) ?? (runIds?.[0] ? this.runs.get(runIds[0]) : void 0);
    const earliestRunId = runIds && runIds.length > 0 ? runIds[runIds.length - 1] : void 0;
    const earliestRun = earliestRunId ? this.runs.get(earliestRunId) : void 0;
    const cidBridge = bridge?.conversationId === cid ? bridge : void 0;
    const title = this.titleResolver.resolve({
      conversationId: cid,
      bridge: cidBridge,
      sessionManager: sm,
      runLabel: latestRun?.label ?? earliestRun?.label,
      runTask: earliestRun?.task ?? latestRun?.task
    });
    const runtimeCfg = this.runtimeConfig.read();
    return {
      ...snapshot,
      ...title ? { title } : {},
      activeBranchId,
      branches,
      contextUsage,
      worktreeMode: runtimeCfg.worktreeMode,
      uiLanguage: runtimeCfg.uiLanguage,
      worktrees: this.worktreeManager.listWorktrees(cid)
    };
  }
  async compact(conversationId, opts) {
    const cid = this.resolveConversationId(conversationId);
    const branchId = opts?.branchId ?? this.branchStore.getActiveBranchId(cid);
    this.branchStore.getBranch(cid, branchId);
    const cKey = this.compactKey(cid, branchId);
    if (this.isBranchStreaming(cid, branchId)) {
      if (opts?.queueIfRunning) {
        this.pendingCompactKeys.add(cKey);
        const latest2 = this.latestRunByConv.get(cid);
        if (latest2 && (latest2.branchId ?? MAIN_BRANCH_ID) === branchId && latest2.contextUsage) {
          latest2.contextUsage.pendingCompact = true;
        }
        return {
          conversationId: cid,
          branchId,
          queued: true,
          tokensBefore: 0,
          summary: "",
          contextUsage: this.resolveBranchContextUsage(cid, branchId)
        };
      }
      throw new Error(
        `Pi Partner is currently running on branch ${branchId} for conversation ${cid}. Pass queueIfRunning=true to compact after completion.`
      );
    }
    this.pendingCompactKeys.delete(cKey);
    const bridge = readBridgeContext(cid === "default" ? void 0 : cid) ?? readBridgeContext();
    const existing = this.findManagedForBranch(cid, branchId);
    const cwd = existing?.cwd || bridge?.cwd || process.cwd();
    const { session } = await this.syncAndOpen({ conversationId: cid, branchId, cwd });
    const result = await session.compact();
    const contextUsage = buildContextUsageSnapshot({
      session,
      contextWindow: session.model?.contextWindow,
      pendingCompact: false
    });
    const latest = this.latestRunByConv.get(cid);
    if (latest && (latest.branchId ?? MAIN_BRANCH_ID) === branchId) {
      latest.contextUsage = contextUsage;
    }
    return {
      conversationId: cid,
      branchId,
      queued: false,
      tokensBefore: result.tokensBefore,
      summary: result.summary,
      contextUsage
    };
  }
  cancelQueuedCompact(conversationId, branchId) {
    const cid = this.resolveConversationId(conversationId);
    const targetBranchId = branchId ?? this.branchStore.getActiveBranchId(cid);
    const cKey = this.compactKey(cid, targetBranchId);
    const cancelled = this.pendingCompactKeys.delete(cKey);
    const latest = this.latestRunByConv.get(cid);
    if (latest && (latest.branchId ?? MAIN_BRANCH_ID) === targetBranchId && latest.contextUsage) {
      latest.contextUsage.pendingCompact = false;
    }
    return {
      conversationId: cid,
      branchId: targetBranchId,
      cancelled,
      pendingCompact: false
    };
  }
  listBranches(conversationId) {
    const cid = this.resolveConversationId(conversationId);
    const activeBranchId = this.branchStore.getActiveBranchId(cid);
    const branches = this.branchStore.listBranches(cid, this.runningBranchIdsForConv(cid));
    return { conversationId: cid, activeBranchId, branches };
  }
  forkBranch(conversationId, opts) {
    const cid = this.resolveConversationId(conversationId);
    const bridge = readBridgeContext(cid === "default" ? void 0 : cid) ?? readBridgeContext();
    const cwd = bridge?.cwd || process.cwd();
    const created = this.branchStore.forkBranch(cid, {
      fromBranchId: opts?.fromBranchId,
      label: opts?.label,
      cwd,
      setActive: opts?.setActive
    });
    return { conversationId: cid, ...created };
  }
  switchBranch(conversationId, branchId) {
    const cid = this.resolveConversationId(conversationId);
    const switched = this.branchStore.switchBranch(cid, branchId);
    return { conversationId: cid, ...switched };
  }
  deleteBranch(conversationId, branchId) {
    const cid = this.resolveConversationId(conversationId);
    const running = this.runningBranchIdsForConv(cid);
    const res = this.branchStore.deleteBranch(cid, branchId, running);
    this.disposeManagedWhere((e) => e.conversationId === cid && e.branchId === branchId);
    this.pendingCompactKeys.delete(this.compactKey(cid, branchId));
    return { conversationId: cid, branchId, ...res };
  }
  getWorktreeMode() {
    return this.runtimeConfig.read().worktreeMode;
  }
  setWorktreeMode(mode) {
    const cfg = this.runtimeConfig.setWorktreeMode(mode);
    return { worktreeMode: cfg.worktreeMode };
  }
  getUiLanguage() {
    return this.runtimeConfig.read().uiLanguage;
  }
  setUiLanguage(lang) {
    const cfg = this.runtimeConfig.setUiLanguage(lang);
    return { uiLanguage: cfg.uiLanguage };
  }
  listWorktrees(conversationId) {
    const cid = conversationId ? this.resolveConversationId(conversationId) : void 0;
    return this.worktreeManager.listWorktrees(cid);
  }
  applyWorktree(runId, opts) {
    const res = this.worktreeManager.applyWorktreeToPrimary(runId, opts);
    const run = this.runs.get(runId);
    if (run) {
      run.worktree = res.record;
    }
    if (res.cleaned) {
      this.disposeManagedWhere((e) => path13.resolve(e.cwd) === path13.resolve(res.record.worktreeCwd));
    }
    return res;
  }
  cleanupWorktree(runId, opts) {
    const record = this.worktreeManager.getRecord(runId);
    if (record) {
      this.disposeManagedWhere((e) => path13.resolve(e.cwd) === path13.resolve(record.worktreeCwd));
    }
    const res = this.worktreeManager.cleanupWorktree(runId, opts);
    const run = this.runs.get(runId);
    if (run) {
      run.worktree = res.record;
    }
    return res;
  }
  reset(conversationId, branchId) {
    const cid = this.resolveConversationId(conversationId);
    if (branchId && branchId !== MAIN_BRANCH_ID) {
      return this.deleteBranch(cid, branchId);
    }
    const running = this.runningBranchIdsForConv(cid);
    if (running.size > 0) {
      throw new Error(`Cannot reset conversation ${cid} while runs are active. Abort active runs first.`);
    }
    this.disposeManagedWhere((e) => e.conversationId === cid);
    this.branchStore.resetConversation(cid);
    const history = this.runHistoryByConv.get(cid) ?? [];
    for (const rid of history) {
      const wt = this.worktreeManager.getRecord(rid);
      if (wt && wt.status !== "cleaned") {
        try {
          this.worktreeManager.cleanupWorktree(rid, { force: true });
        } catch {
        }
      }
      this.runs.delete(rid);
      this.runCwds.delete(rid);
      this.runBaselines.delete(rid);
      this.runSymlinks.delete(rid);
      this.runTouchedFiles.delete(rid);
      this.runFullOutputs.delete(rid);
    }
    this.runHistoryByConv.delete(cid);
    this.latestRunByConv.delete(cid);
    for (const k of [...this.pendingCompactKeys]) {
      if (k.startsWith(`${cid}::`)) this.pendingCompactKeys.delete(k);
    }
    this.modelConfig.clearSessionOverride(cid);
    return { conversationId: cid, reset: true };
  }
  getModelsSnapshot(opts) {
    return this.modelService.getModelsSnapshot(opts);
  }
  listModels(opts) {
    return this.modelService.listModels(opts);
  }
  setDefaultModel(opts) {
    return this.modelService.setDefaultModel(opts);
  }
  setModel(conversationId, provider, modelId, thinkingLevel) {
    return this.modelService.setModel(conversationId, provider, modelId, thinkingLevel);
  }
  clearSessionModel(conversationId) {
    return this.modelService.clearSessionModel(conversationId);
  }
  setEnabledModels(opts) {
    return this.modelService.setEnabledModels(opts);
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
    for (const cancel of [...this.activeWaitCancelers]) {
      cancel();
    }
    this.activeWaitCancelers.clear();
    this.runProgressListeners.clear();
    this.activeWatcherCounts.clear();
    for (const set of this.runWaiters.values()) {
      for (const cb of [...set]) cb(true);
    }
    this.runWaiters.clear();
    for (const set of this.convWaiters.values()) {
      for (const cb of [...set]) cb(true);
    }
    this.convWaiters.clear();
    for (const entry of this.managed.values()) {
      entry.session.dispose();
    }
    this.managed.clear();
  }
};

// src/server.ts
var uiDir = path14.resolve(import.meta.dirname, "ui");
var hub = new SessionHub();
var server = new McpServer(
  {
    name: "pi-partner",
    version: getRunningVersion()
  },
  {
    instructions: [
      "Pi Partner delegates workspace coding, refactoring, bug fixes, test creation, and build/test verification to the user's configured local Pi Coding Agent models.",
      "- Handle pure Q&A and small deterministic edits (1\u20133 tool calls, or whenever the exact file content or diff is already known) directly using built-in tools\u2014never use `execute` as a verbatim file-writing proxy.",
      "- Delegate substantial coding tasks (multi-file features, refactoring, boilerplate/test generation, batch edits, or iterative edit -> build/test -> fix loops) via `execute` (`mcp_pi-partner_pi_execute`) using a contract of goal, constraints, and verification commands (load `pi-delegate` for structured complex tasks).",
      "- `execute` runs automatically as a native Antigravity background task: omit `mode`, and either omit `waitSeconds` to wait until completion or pass `waitSeconds` as an expected wake-up timer (e.g. 120\u2013300s). Call `monitor` (`mcp_pi-partner_pi_monitor`) once immediately in the same turn to open/refresh the live right-hand Side Panel (`aux_pane`), then end your turn and wait for automatic wakeup. NEVER use external `schedule` timers or loops to poll `status`.",
      "- If `waitSeconds` wakes you while Pi is still running, inspect progress (optionally `status` or read files), call `steer` to guide or `abort` to stop if stuck, and call `wait` (`mcp_pi-partner_pi_wait`, optionally with a next `waitSeconds`) before ending your turn so Antigravity wakes you again on completion.",
      '- For parallel subtasks or isolated experiments, pass `fork: true` (or `branchId`) and/or `worktree: true` (default `smart` policy auto-isolates concurrent runs on the same repo in a git worktree). After a worktree run finishes, review its net-delta diff/output (`status(runId, diffFile)` / `status(runId, offset, limit)`) and explicitly call `sessions(action="apply_worktree", runId)` to apply changes back (or `cleanup_worktree` to discard).',
      "- Long outputs from `execute`/`wait`/`status` are block-safe truncated (default 6000 chars); use `status(runId, offset, limit)` to page through the remainder on demand.",
      "- Use `steer`, `abort`, or `status` (passing `runId` when multiple runs are active) when waking on a `waitSeconds` check-in or when the user asks to redirect, cancel, or inspect an active run.",
      "- Use `monitor`, `models`, or `sessions` (or load the `pi-monitor` skill) when the user asks to open the dashboard, switch local models/thinking levels, inspect synced context, manage branches/worktrees/sessions, or check plugin updates."
    ].join("\n")
  }
);
function registerHtmlUi(name, uri, file) {
  registerAppResource(server, name, uri, { mimeType: RESOURCE_MIME_TYPE }, async () => ({
    contents: [
      {
        uri,
        mimeType: RESOURCE_MIME_TYPE,
        text: injectUiLanguageIntoHtml(fs17.readFileSync(path14.join(uiDir, file), "utf8"), hub.getUiLanguage())
      }
    ]
  }));
}
registerHtmlUi("Pi Partner Run Card", "ui://pi-partner/run-card.html", "run-card.html");
registerHtmlUi("Pi Partner Dashboard", "ui://pi-partner/dashboard.html", "dashboard.html");
registerExecutionTools(server, hub);
registerManagementTools(server, hub);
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
