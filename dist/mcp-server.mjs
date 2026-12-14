#!/usr/bin/env node

// src/server.ts
import fs10 from "node:fs";
import path9 from "node:path";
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
var THINKING_LEVEL_ENUM = z.enum(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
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
function registerExecutionTools(server2, hub2) {
  registerAppTool(
    server2,
    "execute",
    {
      title: "Execute in Pi Partner",
      description: "Sync active Antigravity context into Pi SessionManager and execute a substantial coding, refactoring, or build/test verification task with the user's configured Pi model (avoid delegating trivial single-file writes whose exact content is already known). Runs automatically as a native background task until completion\u2014call `monitor` once in the same turn to open the right-hand live dashboard, do NOT set timers or poll status, and yield the turn to wait for automatic wakeup.",
      inputSchema: {
        task: z2.string().min(1).describe(
          "Contract prompt for Pi specifying functional goal, target files/boundaries, constraints, and verification commands (avoid pasting full verbatim file contents for trivial writes)"
        ),
        conversationId: z2.string().optional().describe("Antigravity conversation UUID (auto-injected by hook)"),
        cwd: z2.string().optional().describe("Workspace directory override"),
        mode: z2.enum(["sync", "async"]).optional().describe(
          "Omit by default (runs to completion inside Antigravity's native background task). Only pass 'async' on non-Antigravity hosts lacking background MCP support."
        ),
        waitSeconds: z2.number().int().min(1).max(3600).optional().describe("Optional explicit wait timeout in seconds before detaching; omit to wait until full completion."),
        provider: z2.string().optional().describe("Optional Pi provider override"),
        model: z2.string().optional().describe("Optional Pi model ID override"),
        thinkingLevel: THINKING_LEVEL_ENUM.optional().describe("Optional thinking level override"),
        tools: z2.array(z2.string()).optional().describe("Optional Pi built-in tool allowlist override")
      },
      _meta: {
        ui: { resourceUri: "ui://pi-partner/run-card.html" }
      }
    },
    async (args, extra) => {
      const progressToken = extra._meta?.progressToken;
      const onProgress = progressToken !== void 0 ? ({ progress, message }) => {
        void extra.sendNotification({
          method: "notifications/progress",
          params: {
            progressToken,
            progress,
            message
          }
        }).catch(() => void 0);
      } : void 0;
      const run = await hub2.execute({
        ...args,
        signal: extra.signal,
        onProgress
      });
      return {
        content: [{ type: "text", text: formatRunText(run) }],
        structuredContent: run
      };
    }
  );
  server2.registerTool(
    "status",
    {
      title: "Pi Partner Run Status",
      description: "Check live or latest Pi Partner run status, tool trace, streamed output, modified files, and token usage. Use for on-demand inspection only\u2014never poll in a timer loop while execute runs in the background.",
      inputSchema: {
        conversationId: z2.string().optional(),
        runId: z2.string().optional()
      }
    },
    async ({ conversationId, runId }) => {
      const run = hub2.getStatus(conversationId, runId);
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
  server2.registerTool(
    "steer",
    {
      title: "Steer Pi Partner",
      description: "Send mid-run steering guidance or a follow-up prompt to the active Pi session.",
      inputSchema: {
        message: z2.string().min(1),
        delivery: z2.enum(["steer", "followUp"]).optional().describe("steer interrupts after current tool; followUp queues after run"),
        conversationId: z2.string().optional()
      }
    },
    async ({ conversationId, message, delivery }) => {
      const res = await hub2.steer(conversationId, message, delivery ?? "steer");
      return {
        content: [{ type: "text", text: `Sent ${res.delivery} message to conversation ${res.conversationId}.` }],
        structuredContent: res
      };
    }
  );
  server2.registerTool(
    "abort",
    {
      title: "Abort Pi Partner Run",
      description: "Abort the currently running Pi Partner execution cleanly.",
      inputSchema: {
        conversationId: z2.string().optional()
      }
    },
    async ({ conversationId }) => {
      const res = await hub2.abort(conversationId);
      return {
        content: [
          {
            type: "text",
            text: res.aborted ? `Aborted run for ${res.conversationId}.` : `No active run for ${res.conversationId}.`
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
      const active = hub2.getStatus(conversationId);
      const version = getRunningVersion();
      return {
        content: [
          {
            type: "text",
            text: `Pi Partner Dashboard v${version} (${sessions.length} session(s), default=${modelsSnapshot.defaultModel ?? "none"}, enabled=${modelsSnapshot.enabledCount}/${modelsSnapshot.totalCount}, skills=${skillsSnapshot.loadedCount}/${skillsSnapshot.totalCount}).${active ? `
${formatRunText(active)}` : ""}`
          }
        ],
        structuredContent: {
          version,
          sessions,
          active,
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
      description: "List mapped sessions, inspect synced Antigravity-to-Pi context, compact history, or reset a session.",
      inputSchema: {
        action: z3.enum(["list", "inspect", "compact", "reset"]),
        conversationId: z3.string().optional()
      }
    },
    async ({ action, conversationId }) => {
      if (action === "list") {
        const sessions = await hub2.listSessions();
        return {
          content: [{ type: "text", text: JSON.stringify(sessions, null, 2) }],
          structuredContent: { sessions }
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
        const res2 = await hub2.compact(conversationId);
        return {
          content: [{ type: "text", text: `Compacted ${res2.conversationId} (${res2.tokensBefore} tokens).` }],
          structuredContent: res2
        };
      }
      const res = hub2.reset(conversationId);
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

// src/session-hub.ts
import { randomUUID } from "node:crypto";
import fs9 from "node:fs";
import path8 from "node:path";
import {
  createAgentSession,
  SessionManager as SessionManager2
} from "@earendil-works/pi-coding-agent";

// src/model-config.ts
import fs3 from "node:fs";
import path3 from "node:path";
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
function readJsonObject(filePath) {
  if (!fs3.existsSync(filePath)) return void 0;
  try {
    const parsed = JSON.parse(fs3.readFileSync(filePath, "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed;
    }
  } catch {
  }
  return void 0;
}
function writeJsonAtomic(filePath, data) {
  fs3.mkdirSync(path3.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs3.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs3.renameSync(tmp, filePath);
  } catch (err) {
    try {
      if (fs3.existsSync(tmp)) fs3.unlinkSync(tmp);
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
    this.configPath = path3.join(paths.dataDir, "model-config.json");
    this.localSettingsPath = path3.join(paths.agentDir, "settings.json");
    this.hostSettingsPath = path3.join(paths.hostDir, "settings.json");
  }
  configPath;
  localSettingsPath;
  hostSettingsPath;
  read() {
    const existing = readJsonObject(this.configPath);
    if (existing) {
      return normalizeConfig(existing);
    }
    const seedSource = readJsonObject(this.localSettingsPath) ?? readJsonObject(this.hostSettingsPath);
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
    writeJsonAtomic(this.configPath, normalized);
    const currentSettings = readJsonObject(this.localSettingsPath) ?? {};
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
    writeJsonAtomic(this.localSettingsPath, nextSettings);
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
import {
  clampThinkingLevel,
  getSupportedThinkingLevels
} from "@earendil-works/pi-ai";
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
      for (const [cid, entry] of this.deps.managed.entries()) {
        if (entry.session.isStreaming || config.sessionOverrides[cid]) continue;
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
    const entry = this.deps.managed.get(cid);
    if (entry && !entry.session.isStreaming) {
      await applyModelToSession(entry.session, target, effectiveThinking);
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
    const entry = this.deps.managed.get(cid);
    if (entry && !entry.session.isStreaming && effectiveDefault.model) {
      await applyModelToSession(entry.session, effectiveDefault.model, effectiveDefault.thinkingLevel);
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
      for (const [cid, entry] of this.deps.managed.entries()) {
        if (entry.session.isStreaming) continue;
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

// src/hub/session-helpers.ts
import { execFileSync as execFileSync2 } from "node:child_process";
import fs7 from "node:fs";
import path6 from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";

// src/antigravity-skills.ts
import crypto2 from "node:crypto";
import fs4 from "node:fs";
import os2 from "node:os";
import path4 from "node:path";
var WORKSPACE_DOT_DIRS = [".agents", ".agent", "_agents", "_agent"];
function safeRealpath(p) {
  try {
    return fs4.realpathSync(p);
  } catch {
    return path4.resolve(p);
  }
}
function toPosix(p) {
  return p.split(path4.sep).join("/");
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
  let dir = path4.resolve(startDir);
  while (true) {
    if (fs4.existsSync(path4.join(dir, ".git"))) {
      return dir;
    }
    const parent = path4.dirname(dir);
    if (parent === dir) return void 0;
    dir = parent;
  }
}
function getWorkspaceAncestors(cwd) {
  const resolvedCwd = path4.resolve(cwd);
  const repoRoot = findGitRepoRoot(resolvedCwd);
  if (!repoRoot) return [resolvedCwd];
  const ancestors = [];
  let dir = resolvedCwd;
  while (true) {
    ancestors.push(dir);
    if (dir === repoRoot) break;
    const parent = path4.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return ancestors;
}
function readJsonSafe(filePath, warnings) {
  if (!fs4.existsSync(filePath)) return void 0;
  try {
    return JSON.parse(fs4.readFileSync(filePath, "utf8"));
  } catch (err) {
    warnings.push(`Malformed JSON in ${filePath}: ${err instanceof Error ? err.message : String(err)}`);
    return void 0;
  }
}
function loadGlobalPluginOverrides(configDir, warnings, trackPath) {
  const overrides = /* @__PURE__ */ new Map();
  const cfgPath = path4.join(configDir, "config.json");
  if (!fs4.existsSync(cfgPath)) return overrides;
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
    path4.join(pluginDir, "plugin.json"),
    path4.join(pluginDir, ".antigravity-plugin", "plugin.json"),
    path4.join(pluginDir, ".gemini-plugin", "plugin.json")
  ];
  for (const c of candidates) {
    if (fs4.existsSync(c)) return c;
  }
  return void 0;
}
function inspectPluginDir(pluginDir, pluginOverrides, selfPluginRealpath, warnings, trackPath) {
  if (!fs4.existsSync(pluginDir)) return void 0;
  try {
    if (!fs4.statSync(pluginDir).isDirectory()) return void 0;
  } catch {
    return void 0;
  }
  const manifestPath = findPluginManifestPath(pluginDir);
  if (!manifestPath) return void 0;
  trackPath(manifestPath);
  const raw = readJsonSafe(manifestPath, warnings);
  const manifest = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const dirName = path4.basename(pluginDir);
  const manifestName = typeof manifest.name === "string" && manifest.name.trim() ? manifest.name.trim() : void 0;
  const cfgOverride = pluginOverrides.get(dirName);
  const manifestDisabled = manifest.disabled === true;
  const enabled = typeof cfgOverride === "boolean" ? cfgOverride : !manifestDisabled;
  const mcpJson = path4.join(pluginDir, "mcp.json");
  const mcpConfigJson = path4.join(pluginDir, "mcp_config.json");
  if (fs4.existsSync(mcpJson)) trackPath(mcpJson);
  if (fs4.existsSync(mcpConfigJson)) trackPath(mcpConfigJson);
  const hasMcp = fs4.existsSync(mcpJson) || fs4.existsSync(mcpConfigJson);
  const isSelfPlugin = manifestName === "pi-partner" || safeRealpath(pluginDir) === selfPluginRealpath;
  const skillRoots = [];
  const defaultSkillsDir = path4.join(pluginDir, "skills");
  if (fs4.existsSync(defaultSkillsDir)) {
    skillRoots.push(defaultSkillsDir);
  }
  if (typeof manifest.skills === "string" && manifest.skills.trim()) {
    const extra = path4.resolve(pluginDir, manifest.skills.trim());
    if (fs4.existsSync(extra) && !skillRoots.includes(extra)) skillRoots.push(extra);
  } else if (Array.isArray(manifest.skills)) {
    for (const item of manifest.skills) {
      if (typeof item !== "string" || !item.trim()) continue;
      const resolved = path4.resolve(pluginDir, item.trim());
      if (fs4.existsSync(resolved) && !skillRoots.includes(resolved)) skillRoots.push(resolved);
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
    return path4.basename(itemDir) === trimmed;
  }
  const normalizedPattern = toPosix(trimmed);
  if (isEntryIncludeOnly) {
    const rel = toPosix(path4.relative(entryRoot, itemDir));
    return rel === normalizedPattern;
  }
  const normalizedItem = `/${toPosix(path4.resolve(itemDir))}`;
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
  if (trimmed.startsWith("~/")) return path4.join(os2.homedir(), trimmed.slice(2));
  if (path4.isAbsolute(trimmed)) return path4.resolve(trimmed);
  const fromBase = path4.resolve(baseDir, trimmed);
  if (fs4.existsSync(fromBase) || !repoRoot) return fromBase;
  const fromRepo = path4.resolve(repoRoot, trimmed);
  return fs4.existsSync(fromRepo) ? fromRepo : fromBase;
}
function readCandidateFromSkillFile(skillFile, tier, plugin, warnings, trackPath) {
  if (!fs4.existsSync(skillFile)) return void 0;
  try {
    if (!fs4.statSync(skillFile).isFile()) return void 0;
  } catch {
    return void 0;
  }
  trackPath(skillFile);
  let rawContent = "";
  try {
    rawContent = fs4.readFileSync(skillFile, "utf8");
  } catch (err) {
    warnings.push(`Failed to read skill ${skillFile}: ${err instanceof Error ? err.message : String(err)}`);
    return void 0;
  }
  const parsed = parseSkillMarkdown(rawContent);
  const dirPath = path4.dirname(skillFile);
  const name = parsed.name || path4.basename(dirPath);
  if (!parsed.description) {
    warnings.push(`Skipped skill without description: ${skillFile}`);
    return void 0;
  }
  return {
    name,
    description: parsed.description,
    filePath: path4.resolve(skillFile),
    dirPath: path4.resolve(dirPath),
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
  if (!fs4.existsSync(skillsDir)) return [];
  try {
    if (!fs4.statSync(skillsDir).isDirectory()) return [];
  } catch {
    return [];
  }
  trackPath(skillsDir);
  const directSkill = path4.join(skillsDir, "SKILL.md");
  if (fs4.existsSync(directSkill)) {
    if (!filter || passesEntryFilters(skillsDir, filter.entryRoot, filter.includeOnly, filter.exclude, filter.isEntryIncludeOnly)) {
      const item = readCandidateFromSkillFile(directSkill, tier, plugin, warnings, trackPath);
      return item ? [item] : [];
    }
    return [];
  }
  const out = [];
  let entries;
  try {
    entries = fs4.readdirSync(skillsDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return [];
  }
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const subDir = path4.join(skillsDir, entry.name);
    let isDir = entry.isDirectory();
    if (entry.isSymbolicLink()) {
      try {
        isDir = fs4.statSync(subDir).isDirectory();
      } catch {
        continue;
      }
    }
    if (!isDir) continue;
    if (filter && !passesEntryFilters(subDir, filter.entryRoot, filter.includeOnly, filter.exclude, filter.isEntryIncludeOnly)) {
      continue;
    }
    const skillFile = path4.join(subDir, "SKILL.md");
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
  if (!fs4.existsSync(pluginsDir)) return [];
  try {
    if (!fs4.statSync(pluginsDir).isDirectory()) return [];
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
    entries = fs4.readdirSync(pluginsDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return [];
  }
  const out = [];
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const pluginDir = path4.join(pluginsDir, entry.name);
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
  if (!fs4.existsSync(configPath)) return [];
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
      if (!fs4.existsSync(inheritedFile)) {
        warnings.push(`Missing inherited ${kind}.json path: ${inheritedFile}`);
        continue;
      }
      const childItems = resolveJsonConfigFile({
        kind,
        configPath: inheritedFile,
        baseDir: path4.dirname(inheritedFile),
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
        if (passesEntryFilters(targetDir, path4.dirname(targetDir), inc, exc, false)) {
          collected.push(item);
        }
      }
    }
  }
  if (Array.isArray(cfg.entries)) {
    for (const entry of cfg.entries) {
      if (!entry || typeof entry.path !== "string" || !entry.path.trim()) continue;
      const entryDir = resolveConfiguredPath(entry.path, baseDir, repoRoot);
      if (!fs4.existsSync(entryDir)) {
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
    return passesEntryFilters(targetDir, path4.dirname(targetDir), void 0, topExcludes, false);
  });
}
function computeFingerprint(cwd, configDir, trackedPaths) {
  const hash = crypto2.createHash("sha256");
  hash.update(`cwd=${path4.resolve(cwd)}
configDir=${path4.resolve(configDir)}
`);
  const uniqueSorted = [...new Set([...trackedPaths].map((p) => path4.resolve(p)))].sort();
  for (const filePath of uniqueSorted) {
    try {
      const stat = fs4.statSync(filePath);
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
  const cwd = path4.resolve(options.cwd);
  const configDir = path4.resolve(options.configDir || getAntigravityConfigDir());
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
      const root = path4.join(ancestor, dotDir);
      if (!fs4.existsSync(root)) continue;
      candidates.push(...scanSkillsDirectory(path4.join(root, "skills"), "workspace-dir", void 0, warnings, trackPath));
      candidates.push(
        ...scanPluginsDirectory(
          path4.join(root, "plugins"),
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
      const root = path4.join(ancestor, dotDir);
      if (!fs4.existsSync(root)) continue;
      candidates.push(
        ...resolveJsonConfigFile({
          kind: "skills",
          configPath: path4.join(root, "skills.json"),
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
          configPath: path4.join(root, "plugins.json"),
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
  candidates.push(...scanSkillsDirectory(path4.join(configDir, "skills"), "global-dir", void 0, warnings, trackPath));
  candidates.push(
    ...scanPluginsDirectory(
      path4.join(configDir, "plugins"),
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
      configPath: path4.join(configDir, "skills.json"),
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
      configPath: path4.join(configDir, "plugins.json"),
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

// src/skill-filter.ts
import fs5 from "node:fs";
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
    return fs5.realpathSync(filePath);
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
import fs6 from "node:fs";
import path5 from "node:path";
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
  if (!fs6.existsSync(filePath)) return [];
  const steps = [];
  const lines = fs6.readFileSync(filePath, "utf8").split("\n");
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
  if (transcriptPath && fs6.existsSync(transcriptPath)) {
    const steps = parseJsonl(transcriptPath).filter((s) => s.step_index > afterStepIndex).sort((a, b) => a.step_index - b.step_index);
    const needFull = steps.some((s) => s.truncated_fields?.includes("content"));
    const fullPath = path5.join(path5.dirname(transcriptPath), "transcript_full.jsonl");
    const fullByIdx = /* @__PURE__ */ new Map();
    if (needFull && fs6.existsSync(fullPath)) {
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
  if (artifactDirectoryPath && fs6.existsSync(artifactDirectoryPath)) {
    const artifactUpdates = [];
    for (const file of fs6.readdirSync(artifactDirectoryPath)) {
      if (!file.endsWith(".md")) continue;
      const full = path5.join(artifactDirectoryPath, file);
      const stat = fs6.statSync(full);
      if (!stat.isFile()) continue;
      const sig = `${stat.size}:${Math.trunc(stat.mtimeMs)}`;
      if (artifactHashes[file] === sig) continue;
      artifactHashes[file] = sig;
      artifactUpdates.push(`### ${file}
${clipOutput(fs6.readFileSync(full, "utf8"), 6e3)}`);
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
    const raw = fs7.readFileSync(target.filePath, "utf8");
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
function collectModifiedFiles(cwd, touchedByPi) {
  const files = new Set(touchedByPi);
  if (fs7.existsSync(path6.join(cwd, ".git"))) {
    const out = execFileSync2("git", ["status", "--short"], { cwd, encoding: "utf8" });
    for (const line of out.split("\n")) {
      const trimmed = line.trim();
      if (trimmed) files.add(trimmed);
    }
  }
  return [...files];
}
function buildInspectSnapshot(params) {
  const sm = params.active ? params.active.session.sessionManager : fs7.existsSync(params.sessionFile) ? SessionManager.open(params.sessionFile, params.sessionsDir, params.bridge?.cwd || process.cwd()) : void 0;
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

// src/runtime.ts
import fs8 from "node:fs";
import path7 from "node:path";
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
  if (!fs8.existsSync(filePath)) return {};
  return JSON.parse(fs8.readFileSync(filePath, "utf8"));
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
        fs8.mkdirSync(path7.dirname(this.overlayAuthPath), { recursive: true, mode: 448 });
        fs8.writeFileSync(this.overlayAuthPath, JSON.stringify(overlay, null, 2), { mode: 384 });
      }
      return next ?? current;
    });
  }
  delete(providerId, options) {
    return this.enqueue(providerId, async () => {
      options?.signal?.throwIfAborted();
      const overlay = readJsonRecord(this.overlayAuthPath);
      overlay[providerId] = null;
      fs8.mkdirSync(path7.dirname(this.overlayAuthPath), { recursive: true, mode: 448 });
      fs8.writeFileSync(this.overlayAuthPath, JSON.stringify(overlay, null, 2), { mode: 384 });
    });
  }
};
function resolveModelsPath(agentDir, hostDir) {
  const hostModels = path7.join(hostDir, "models.json");
  const localModels = path7.join(agentDir, "models.json");
  if (fs8.existsSync(hostModels) && fs8.existsSync(localModels)) {
    const hostCfg = JSON.parse(fs8.readFileSync(hostModels, "utf8"));
    const localCfg = JSON.parse(fs8.readFileSync(localModels, "utf8"));
    const merged = { ...hostCfg, ...localCfg, providers: { ...hostCfg.providers, ...localCfg.providers } };
    const mergedPath = path7.join(agentDir, "models.merged.json");
    fs8.writeFileSync(mergedPath, JSON.stringify(merged, null, 2));
    return mergedPath;
  }
  return fs8.existsSync(localModels) ? localModels : hostModels;
}
function collectAntigravityRules(cwd) {
  const out = [];
  const geminiMd = path7.join(cwd, "GEMINI.md");
  if (fs8.existsSync(geminiMd)) {
    out.push({ path: geminiMd, content: fs8.readFileSync(geminiMd, "utf8") });
  }
  const rulesDir = path7.join(cwd, ".agents", "rules");
  if (fs8.existsSync(rulesDir)) {
    for (const file of fs8.readdirSync(rulesDir).sort()) {
      if (!file.endsWith(".md")) continue;
      const full = path7.join(rulesDir, file);
      const content = fs8.readFileSync(full, "utf8");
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
  const agentDir = path7.join(dataDir, "agent");
  const sessionsDir = path7.join(dataDir, "sessions");
  const logsDir = path7.join(dataDir, "logs");
  for (const d of [agentDir, sessionsDir, logsDir]) {
    fs8.mkdirSync(d, { recursive: true });
  }
  return { dataDir, agentDir, sessionsDir, logsDir, hostDir: getHostPiAgentDir() };
}
function createIsolatedSettingsManager(cwd, paths) {
  const localSettings = path7.join(paths.agentDir, "settings.json");
  const hostSettings = path7.join(paths.hostDir, "settings.json");
  if (!fs8.existsSync(localSettings) && fs8.existsSync(hostSettings)) {
    const raw = JSON.parse(fs8.readFileSync(hostSettings, "utf8"));
    const seeded = {};
    for (const key of ["defaultProvider", "defaultModel", "defaultThinkingLevel"]) {
      if (raw[key] !== void 0) seeded[key] = raw[key];
    }
    fs8.writeFileSync(localSettings, JSON.stringify(seeded, null, 2));
  }
  return SettingsManager.create(cwd, paths.agentDir);
}
async function createIsolatedModelRuntime(paths = getIsolatedPaths()) {
  const credentials = new ReadOnlyHostCredentialStore(
    path7.join(paths.hostDir, "auth.json"),
    path7.join(paths.agentDir, "auth-overlay.json")
  );
  return ModelRuntime.create({
    credentials,
    modelsPath: resolveModelsPath(paths.agentDir, paths.hostDir),
    modelsStorePath: path7.join(paths.agentDir, "models-store.json")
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
var SessionHub = class {
  paths = getIsolatedPaths();
  modelConfig = new ModelConfigStore(this.paths);
  runtimePromise;
  managed = /* @__PURE__ */ new Map();
  runs = /* @__PURE__ */ new Map();
  latestRunByConv = /* @__PURE__ */ new Map();
  modelService = new ModelService({
    getModelRuntime: () => this.getModelRuntime(),
    modelConfig: this.modelConfig,
    managed: this.managed,
    resolveConversationId: (cid) => this.resolveConversationId(cid)
  });
  getModelRuntime() {
    this.runtimePromise ??= createIsolatedModelRuntime(this.paths);
    return this.runtimePromise;
  }
  resolveConversationId(conversationId) {
    if (conversationId) return conversationId;
    return readBridgeContext()?.conversationId ?? "default";
  }
  sessionFileFor(cid) {
    return path8.join(this.paths.sessionsDir, `${safeId(cid)}.jsonl`);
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
    const modelRuntime = await this.getModelRuntime();
    const avail = await modelRuntime.getAvailable();
    const config = this.modelConfig.read();
    const { targetModel, effectiveThinking } = resolveTargetModelForRun(avail, config, cid, opts);
    const sm = existing ? existing.session.sessionManager : SessionManager2.open(this.sessionFileFor(cid), this.paths.sessionsDir, cwd);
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
    const current = this.managed.get(cid);
    if (current && current.cwd === cwd && current.toolsKey === toolsKey && current.skillsFingerprint === skillsSnapshot.fingerprint) {
      await applyModelToSession(current.session, targetModel, effectiveThinking);
      return { cid, cwd, session: current.session, delta, skillsSnapshot };
    }
    if (current) {
      current.session.dispose();
      this.managed.delete(cid);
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
    this.managed.set(cid, {
      session,
      cwd,
      toolsKey,
      skillsFingerprint: skillsSnapshot.fingerprint,
      skillsSnapshot
    });
    return { cid, cwd, session, delta, skillsSnapshot };
  }
  async execute(params) {
    if (params.signal?.aborted) {
      throw new Error("Pi Partner execution was aborted before start.");
    }
    const prelimCid = this.resolveConversationId(params.conversationId);
    const existingPrelim = this.managed.get(prelimCid);
    if (existingPrelim?.session.isStreaming) {
      throw new Error(`Pi Partner already has an active run for conversation ${prelimCid}. Use steer, status, or abort.`);
    }
    const runId = randomUUID().slice(0, 8);
    const logPath = path8.join(this.paths.logsDir, `${runId}.log`);
    const touchedByPi = /* @__PURE__ */ new Set();
    const prevLatest = this.latestRunByConv.get(prelimCid);
    const run = {
      runId,
      conversationId: prelimCid,
      status: "running",
      task: params.task,
      model: params.provider && params.model ? `${params.provider}/${params.model}` : params.model,
      thinkingLevel: params.thinkingLevel,
      startedAt: (/* @__PURE__ */ new Date()).toISOString(),
      syncedSteps: 0,
      translatedMessages: 0,
      toolTrace: [],
      outputText: "",
      modifiedFiles: [],
      logPath
    };
    this.runs.set(runId, run);
    this.latestRunByConv.set(prelimCid, run);
    let cid;
    let cwd;
    let session;
    let delta;
    let skillsSnapshot;
    try {
      ({ cid, cwd, session, delta, skillsSnapshot } = await this.syncAndOpen(params));
    } catch (err) {
      this.runs.delete(runId);
      if (prevLatest) this.latestRunByConv.set(prelimCid, prevLatest);
      else this.latestRunByConv.delete(prelimCid);
      throw err;
    }
    if (cid !== prelimCid) {
      if (prevLatest) this.latestRunByConv.set(prelimCid, prevLatest);
      else this.latestRunByConv.delete(prelimCid);
    }
    run.conversationId = cid;
    run.model = session.model ? `${session.model.provider}/${session.model.id}` : run.model;
    run.thinkingLevel = session.thinkingLevel;
    run.syncedSteps = delta.stats.syncedSteps;
    run.translatedMessages = delta.messages.length;
    this.latestRunByConv.set(cid, run);
    const logStream = fs9.createWriteStream(logPath, { flags: "a" });
    const log = (line) => logStream.write(`[${(/* @__PURE__ */ new Date()).toISOString()}] ${line}
`);
    log(`RUN ${runId} cid=${cid} cwd=${cwd} model=${run.model} syncedSteps=${run.syncedSteps}`);
    let progressStep = 0;
    const emitProgress = (message) => {
      if (!params.onProgress) return;
      try {
        params.onProgress({ progress: progressStep, message });
      } catch {
      }
    };
    emitProgress(`Started Pi Partner run ${runId} (${run.model ?? "default"})`);
    const onSignalAbort = () => {
      log(`SIGNAL_ABORT cid=${cid} runId=${runId}`);
      void this.abort(cid).catch(() => void 0);
    };
    if (params.signal) {
      if (params.signal.aborted) onSignalAbort();
      else params.signal.addEventListener("abort", onSignalAbort, { once: true });
    }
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
        progressStep++;
        emitProgress(`Running ${event.toolName}: ${summarize(args, 120)}`);
        log(`TOOL_START ${event.toolName} ${preview}`);
      } else if (event.type === "tool_execution_end") {
        const item = run.toolTrace.find((t) => t.id === event.toolCallId);
        const resPreview = summarize(event.result, 400);
        if (item) {
          item.status = event.isError ? "error" : "done";
          item.resultPreview = resPreview;
          item.endedAt = (/* @__PURE__ */ new Date()).toISOString();
        }
        emitProgress(`Finished ${event.toolName} (${event.isError ? "error" : "ok"})`);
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
        if (params.signal?.aborted) {
          run.status = "aborted";
        } else {
          const effectivePrompt = expandExplicitSkillPrompt(params.task, skillsSnapshot);
          await session.prompt(effectivePrompt, { expandPromptTemplates: false });
        }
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
        params.signal?.removeEventListener("abort", onSignalAbort);
        run.endedAt = (/* @__PURE__ */ new Date()).toISOString();
        emitProgress(`Completed run ${runId} [${run.status}]`);
        unsub();
        logStream.end();
      }
    })();
    if (params.mode === "async") return structuredClone(run);
    if (params.waitSeconds !== void 0) {
      const waitMs = Math.max(1, params.waitSeconds) * 1e3;
      let timer;
      await Promise.race([
        runPromise,
        new Promise((resolve) => {
          timer = setTimeout(resolve, waitMs);
        })
      ]).finally(() => {
        if (timer !== void 0) clearTimeout(timer);
      });
      return structuredClone(run);
    }
    await runPromise;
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
    if (delivery === "followUp") await entry.session.followUp(message);
    else await entry.session.steer(message);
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
  async listSessions() {
    const bridgeMap = new Map(listBridgeContexts().map((b) => [b.conversationId, b]));
    const ids = /* @__PURE__ */ new Set([...bridgeMap.keys(), ...this.managed.keys()]);
    if (fs9.existsSync(this.paths.sessionsDir)) {
      for (const f of fs9.readdirSync(this.paths.sessionsDir)) {
        if (f.endsWith(".jsonl")) ids.add(f.slice(0, -6));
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
      const file = this.sessionFileFor(cid);
      const active = this.managed.get(cid);
      const bridge = bridgeMap.get(cid);
      let lastSyncedStepIndex = -1;
      if (fs9.existsSync(file)) {
        const sm = active?.session.sessionManager ?? SessionManager2.open(file, this.paths.sessionsDir, bridge?.cwd || process.cwd());
        lastSyncedStepIndex = readSyncCursor(sm).lastSyncedStepIndex;
      }
      const ov = config.sessionOverrides[cid];
      const ovKey = ov ? modelKey(ov.provider, ov.model) : void 0;
      const ovAvailable = ov && ovKey && !disabledSet.has(ovKey) ? avail.find((m) => m.provider === ov.provider && m.id === ov.model) : void 0;
      let model;
      let modelSource;
      let overrideModel;
      let overrideThinkingLevel;
      let thinkingLevel;
      if (ov && ovAvailable) {
        modelSource = "override";
        model = modelKey(ovAvailable.provider, ovAvailable.id);
        overrideModel = model;
        overrideThinkingLevel = ov.thinkingLevel;
        thinkingLevel = clampThinking(
          ovAvailable,
          ov.thinkingLevel ?? config.defaultThinkingLevel ?? (ovAvailable.reasoning ? "medium" : "off")
        );
      } else {
        modelSource = "default";
        model = effectiveDefault.model ? modelKey(effectiveDefault.model.provider, effectiveDefault.model.id) : void 0;
        thinkingLevel = effectiveDefault.thinkingLevel;
      }
      out.push({
        conversationId: cid,
        cwd: active?.cwd || bridge?.cwd || process.cwd(),
        sessionFile: file,
        model,
        modelSource,
        overrideModel,
        overrideThinkingLevel,
        thinkingLevel,
        lastSyncedStepIndex,
        lastRunStatus: this.latestRunByConv.get(cid)?.status,
        updatedAt: bridge?.updatedAt || ov?.updatedAt || (/* @__PURE__ */ new Date()).toISOString()
      });
    }
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  getSkillsSnapshot(opts) {
    const cid = this.resolveConversationId(opts?.conversationId);
    const active = this.managed.get(cid);
    const bridge = readBridgeContext(cid === "default" ? void 0 : cid) ?? readBridgeContext();
    const cwd = opts?.cwd || active?.cwd || bridge?.cwd || process.cwd();
    return resolveSkillsSnapshot(cwd);
  }
  inspectSync(conversationId) {
    const cid = this.resolveConversationId(conversationId);
    const active = this.managed.get(cid);
    const bridge = readBridgeContext(cid === "default" ? void 0 : cid) ?? readBridgeContext();
    const cwd = active?.cwd || bridge?.cwd || process.cwd();
    const skillsSnapshot = resolveSkillsSnapshot(cwd);
    return buildInspectSnapshot({
      cid,
      bridge,
      sessionFile: this.sessionFileFor(cid),
      sessionsDir: this.paths.sessionsDir,
      active,
      skillsSnapshot,
      skillSyncContext: buildSkillSyncContext(skillsSnapshot)
    });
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
    if (fs9.existsSync(file)) fs9.unlinkSync(file);
    this.latestRunByConv.delete(cid);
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
    for (const entry of this.managed.values()) {
      entry.session.dispose();
    }
    this.managed.clear();
  }
};

// src/server.ts
var uiDir = path9.resolve(import.meta.dirname, "ui");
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
      "- `execute` runs automatically as a native Antigravity background task until full completion: omit `mode` and `waitSeconds`, call `monitor` (`mcp_pi-partner_pi_monitor`) once immediately in the same turn to open/refresh the live right-hand Side Panel (`aux_pane`), then end your turn and wait for automatic wakeup. NEVER use timers (`schedule`) or loops to poll `status`.",
      "- Use `steer`, `abort`, or `status` only when the user explicitly asks to redirect, cancel, or inspect an active run.",
      "- Use `monitor`, `models`, or `sessions` (or load the `pi-monitor` skill) when the user asks to open the dashboard, switch local models/thinking levels, inspect synced context, manage sessions, or check plugin updates."
    ].join("\n")
  }
);
function registerHtmlUi(name, uri, file) {
  registerAppResource(server, name, uri, { mimeType: RESOURCE_MIME_TYPE }, async () => ({
    contents: [
      {
        uri,
        mimeType: RESOURCE_MIME_TYPE,
        text: fs10.readFileSync(path9.join(uiDir, file), "utf8")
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
