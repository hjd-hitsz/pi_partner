import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import tls from "node:tls";
import type { App } from "@modelcontextprotocol/ext-apps";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { registerManagementTools } from "../src/mcp/management-tools.js";
import type { SessionHub } from "../src/session-hub.js";
import { httpGet, resolveProxyForUrl, shouldBypassProxy } from "../src/updater-http.js";
import {
	assertAllowedDownloadUrl,
	checkForUpdate,
	compareSemver,
	detectInstallEligibility,
	installUpdate,
	parseSha256Sums,
	resetUpdaterStateForTest,
} from "../src/updater.js";
import {
	createDashboardActions,
	UPDATE_INSTALL_MAX_TOTAL_TIMEOUT_MS,
	UPDATE_INSTALL_TIMEOUT_MS,
} from "../ui/dashboard/actions.js";
import { createDashboardState } from "../ui/dashboard/state.js";
import { renderUpdateDrawer } from "../ui/dashboard/views/topbar.js";

function createValidPluginFiles(dir: string, version: string, marker = "original") {
	fs.mkdirSync(path.join(dir, "dist", "ui"), { recursive: true });
	fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
	fs.mkdirSync(path.join(dir, "assets"), { recursive: true });
	fs.mkdirSync(path.join(dir, "rules"), { recursive: true });
	fs.mkdirSync(path.join(dir, "agents"), { recursive: true });
	fs.mkdirSync(path.join(dir, "skills", "pi-monitor"), { recursive: true });

	fs.writeFileSync(
		path.join(dir, "plugin.json"),
		JSON.stringify({
			name: "pi-partner",
			displayName: "Pi Partner",
			version,
			description: "Test plugin",
			logo: "assets/logo.svg",
			author: { name: "hjd-hitsz", url: "https://github.com/hjd-hitsz" },
			repository: "https://github.com/hjd-hitsz/pi_partner",
		}),
	);
	fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "pi-partner", version }));
	fs.writeFileSync(path.join(dir, "mcp_config.json"), JSON.stringify({ mcpServers: {} }));
	fs.writeFileSync(path.join(dir, "hooks.json"), JSON.stringify({}));
	fs.writeFileSync(path.join(dir, "README.md"), `# ${marker}\n`);
	fs.writeFileSync(path.join(dir, "README.zh-CN.md"), `# ${marker}\n`);
	fs.writeFileSync(path.join(dir, "assets", "logo.svg"), "<svg></svg>");
	fs.writeFileSync(path.join(dir, "rules", "AGENTS.md"), "# Protocol\n");
	fs.writeFileSync(path.join(dir, "agents", "pi-partner.md"), "---\nname: pi-partner\ndescription: d\n---\n");
	fs.writeFileSync(path.join(dir, "skills", "pi-monitor", "SKILL.md"), "---\nname: pi-monitor\ndescription: d\n---\n");
	fs.writeFileSync(path.join(dir, "dist", "mcp-server.mjs"), `// ${marker}\n`);
	fs.writeFileSync(path.join(dir, "dist", "ui", "dashboard.html"), `<!doctype html><!-- ${marker} -->`);
	fs.writeFileSync(path.join(dir, "dist", "ui", "run-card.html"), `<!doctype html><!-- ${marker} -->`);
	fs.writeFileSync(path.join(dir, "scripts", "hook-bridge.mjs"), `#!/usr/bin/env node\n// ${marker}\n`);
}

function buildArchiveTarGz(version: string, marker = "upgraded"): { buf: Buffer; sha256: string } {
	const stage = fs.mkdtempSync(path.join(os.tmpdir(), "pi-partner-tar-src-"));
	try {
		const pluginDir = path.join(stage, "pi-partner");
		createValidPluginFiles(pluginDir, version, marker);
		const outTar = path.join(stage, `pi-partner-v${version}.tar.gz`);
		execFileSync("tar", ["-czf", outTar, "-C", stage, "pi-partner"]);
		const buf = fs.readFileSync(outTar);
		const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
		return { buf, sha256 };
	} finally {
		fs.rmSync(stage, { recursive: true, force: true });
	}
}

function buildMaliciousTraversalTarGz(): { buf: Buffer; sha256: string } {
	const stage = fs.mkdtempSync(path.join(os.tmpdir(), "pi-partner-bad-tar-"));
	try {
		const sub = path.join(stage, "nested");
		fs.mkdirSync(sub, { recursive: true });
		fs.writeFileSync(path.join(stage, "escape.txt"), "bad");
		const outTar = path.join(stage, "bad.tar.gz");
		execFileSync("tar", ["-Pczf", outTar, "-C", sub, "../escape.txt"]);
		const buf = fs.readFileSync(outTar);
		const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
		return { buf, sha256 };
	} finally {
		fs.rmSync(stage, { recursive: true, force: true });
	}
}

async function startMockReleaseServer(handler: http.RequestListener) {
	const server = http.createServer(handler);
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
	const addr = server.address() as { port: number };
	return {
		baseUrl: `http://127.0.0.1:${addr.port}`,
		close: () => {
			server.closeAllConnections?.();
			return new Promise<void>((resolve) => server.close(() => resolve()));
		},
	};
}

describe("compareSemver and parsing helpers", () => {
	it("compares SemVer versions including v prefix, numeric minor/patch, and prereleases", () => {
		expect(compareSemver("0.10.0", "0.2.0")).toBe(1);
		expect(compareSemver("v0.2.0", "0.2.0")).toBe(0);
		expect(compareSemver("1.0.0", "1.0.0-rc.1")).toBe(1);
		expect(compareSemver("1.0.0-rc.1", "1.0.0")).toBe(-1);
		expect(compareSemver("1.0.0-alpha.1", "1.0.0-alpha")).toBe(1);
		expect(compareSemver("1.0.0-1", "1.0.0-alpha")).toBe(-1);
		expect(compareSemver("1.0.0+build1", "1.0.0+build2")).toBe(0);
		expect(compareSemver("0.1.0", "0.2.0")).toBe(-1);
	});

	it("parses SHA256SUMS.txt lines and enforces GitHub download allowlist", () => {
		const hex = "a".repeat(64);
		const sums = `# comment\n${hex}  dist/pi-partner-v0.2.0.tar.gz\n`;
		expect(parseSha256Sums(sums, "pi-partner-v0.2.0.tar.gz")).toBe(hex);
		expect(parseSha256Sums(sums, "other.tar.gz")).toBeUndefined();

		const savedApiBase = process.env.PI_PARTNER_UPDATE_API_BASE;
		delete process.env.PI_PARTNER_UPDATE_API_BASE;
		try {
			expect(() =>
				assertAllowedDownloadUrl(
					"https://github.com/hjd-hitsz/pi_partner/releases/download/v0.2.0/pi-partner-v0.2.0.tar.gz",
					"hjd-hitsz/pi_partner",
					"initial",
				),
			).not.toThrow();
			expect(() =>
				assertAllowedDownloadUrl("https://evil.example.com/pi-partner-v0.2.0.tar.gz", "hjd-hitsz/pi_partner", "initial"),
			).toThrow(/untrusted/i);
			expect(() =>
				assertAllowedDownloadUrl(
					"http://github.com/hjd-hitsz/pi_partner/releases/download/v0.2.0/a.tar.gz",
					"hjd-hitsz/pi_partner",
					"initial",
				),
			).toThrow(/non-HTTPS/i);
			expect(() =>
				assertAllowedDownloadUrl(
					"https://objects.githubusercontent.com/github-production-release-asset/123",
					"hjd-hitsz/pi_partner",
					"redirect",
				),
			).not.toThrow();
		} finally {
			if (savedApiBase !== undefined) process.env.PI_PARTNER_UPDATE_API_BASE = savedApiBase;
		}
	});
});

describe("checkForUpdate and installUpdate", () => {
	let savedEnv: NodeJS.ProcessEnv;
	let tempRoot: string;
	let pluginRoot: string;
	let dataDir: string;

	beforeEach(() => {
		savedEnv = { ...process.env };
		for (const key of [
			"http_proxy",
			"HTTP_PROXY",
			"https_proxy",
			"HTTPS_PROXY",
			"all_proxy",
			"ALL_PROXY",
			"no_proxy",
			"NO_PROXY",
		]) {
			delete process.env[key];
		}
		resetUpdaterStateForTest();
		tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pi-partner-updater-"));
		pluginRoot = path.join(tempRoot, "plugins", "pi-partner");
		dataDir = path.join(tempRoot, "data");
		createValidPluginFiles(pluginRoot, "0.1.0", "v010");
		fs.mkdirSync(dataDir, { recursive: true });
		process.env.PI_PARTNER_PLUGIN_ROOT = pluginRoot;
		process.env.PI_PARTNER_DATA_DIR = dataDir;
		process.env.PI_PARTNER_DISABLE_AGY_CLI = "1";
	});

	afterEach(() => {
		process.env = savedEnv;
		resetUpdaterStateForTest();
		fs.rmSync(tempRoot, { recursive: true, force: true });
	});

	it("detects newer release, caches for 5 minutes, and bypasses cache when force=true", async () => {
		let hits = 0;
		const server = await startMockReleaseServer((req, res) => {
			if (req.url === "/repos/hjd-hitsz/pi_partner/releases/latest") {
				hits++;
				res.writeHead(200, { "Content-Type": "application/json" });
				res.end(
					JSON.stringify({
						tag_name: "v0.2.0",
						name: "v0.2.0",
						body: "Added updater",
						html_url: "https://github.com/hjd-hitsz/pi_partner/releases/tag/v0.2.0",
						assets: [
							{
								name: "pi-partner-v0.2.0.tar.gz",
								browser_download_url: `${server.baseUrl}/download/pi-partner-v0.2.0.tar.gz`,
							},
							{
								name: "SHA256SUMS.txt",
								browser_download_url: `${server.baseUrl}/download/SHA256SUMS.txt`,
							},
						],
					}),
				);
				return;
			}
			res.writeHead(404).end();
		});

		try {
			process.env.PI_PARTNER_UPDATE_API_BASE = server.baseUrl;
			const first = await checkForUpdate({ runningVersion: "0.1.0" });
			expect(first.hasUpdate).toBe(true);
			expect(first.latestVersion).toBe("0.2.0");
			expect(first.cached).toBe(false);
			expect(first.installKind).toBe("installed-plugin");
			expect(first.canAutoInstall).toBe(true);
			expect(hits).toBe(1);

			const second = await checkForUpdate({ runningVersion: "0.1.0" });
			expect(second.cached).toBe(true);
			expect(second.hasUpdate).toBe(true);
			expect(hits).toBe(1);

			const forced = await checkForUpdate({ force: true, runningVersion: "0.1.0" });
			expect(forced.cached).toBe(false);
			expect(hits).toBe(2);
		} finally {
			await server.close();
		}
	});

	it("handles 404 releases, network errors, dev-repo (.git), and pendingRestartVersion cleanly", async () => {
		const server404 = await startMockReleaseServer((_req, res) => {
			res.writeHead(404).end();
		});
		try {
			process.env.PI_PARTNER_UPDATE_API_BASE = server404.baseUrl;
			const noRel = await checkForUpdate({ force: true, runningVersion: "0.1.0" });
			expect(noRel.hasUpdate).toBe(false);
			expect(noRel.error).toBeUndefined();
			expect(noRel.latestVersion).toBeUndefined();

			// On-disk version (0.1.0) newer than runningVersion (0.0.9) => pendingRestartVersion
			const pending = await checkForUpdate({ force: true, runningVersion: "0.0.9" });
			expect(pending.pendingRestartVersion).toBe("0.1.0");
			expect(pending.hasUpdate).toBe(false);
		} finally {
			await server404.close();
		}

		// Network failure does not throw
		const deadServer = await startMockReleaseServer((_req, res) => res.end());
		await deadServer.close();
		process.env.PI_PARTNER_UPDATE_API_BASE = deadServer.baseUrl;
		const netErr = await checkForUpdate({ force: true, runningVersion: "0.1.0" });
		expect(netErr.hasUpdate).toBe(false);
		expect(netErr.error).toContain("Update check failed");

		// .git checkout detection
		fs.mkdirSync(path.join(pluginRoot, ".git"));
		expect(detectInstallEligibility(pluginRoot)).toMatchObject({
			installKind: "dev-repo",
			canAutoInstall: false,
		});
	});

	it("refuses upgrade when active runs exist, checksum mismatches, path traversal exists, untrusted host, or .git repo", async () => {
		const good = buildArchiveTarGz("0.2.0", "v020");
		const badTar = buildMaliciousTraversalTarGz();
		let mode: "bad-sha" | "traversal" | "evil-host" | "good" = "good";

		const server = await startMockReleaseServer((req, res) => {
			if (req.url === "/repos/hjd-hitsz/pi_partner/releases/latest") {
				const assetUrl =
					mode === "evil-host"
						? "https://evil.example.com/pi-partner-v0.2.0.tar.gz"
						: `${server.baseUrl}/download/pi-partner-v0.2.0.tar.gz`;
				res.writeHead(200, { "Content-Type": "application/json" });
				res.end(
					JSON.stringify({
						tag_name: "v0.2.0",
						assets: [
							{ name: "pi-partner-v0.2.0.tar.gz", browser_download_url: assetUrl },
							{ name: "SHA256SUMS.txt", browser_download_url: `${server.baseUrl}/download/SHA256SUMS.txt` },
						],
					}),
				);
				return;
			}
			if (req.url === "/download/SHA256SUMS.txt") {
				res.writeHead(200, { "Content-Type": "text/plain" });
				const hash = mode === "bad-sha" ? "0".repeat(64) : mode === "traversal" ? badTar.sha256 : good.sha256;
				res.end(`${hash}  pi-partner-v0.2.0.tar.gz\n`);
				return;
			}
			if (req.url === "/download/pi-partner-v0.2.0.tar.gz") {
				res.writeHead(200, { "Content-Type": "application/gzip" });
				res.end(mode === "traversal" ? badTar.buf : good.buf);
				return;
			}
			res.writeHead(404).end();
		});

		try {
			process.env.PI_PARTNER_UPDATE_API_BASE = server.baseUrl;

			await expect(installUpdate({ runningVersion: "0.1.0", hasActiveRuns: () => true })).rejects.toThrow(
				/running/i,
			);

			mode = "bad-sha";
			await expect(installUpdate({ runningVersion: "0.1.0" })).rejects.toThrow(/checksum mismatch/i);
			expect(fs.readFileSync(path.join(pluginRoot, "README.md"), "utf8")).toContain("v010");

			mode = "traversal";
			await expect(installUpdate({ runningVersion: "0.1.0" })).rejects.toThrow(/path traversal/i);

			mode = "evil-host";
			await expect(installUpdate({ runningVersion: "0.1.0" })).rejects.toThrow(/untrusted/i);

			mode = "good";
			fs.mkdirSync(path.join(pluginRoot, ".git"));
			await expect(installUpdate({ runningVersion: "0.1.0" })).rejects.toThrow(/Git repository checkout/i);
		} finally {
			await server.close();
		}
	});

	it("upgrades via mock agy CLI when available, and falls back to atomic direct-swap while preserving data dir", async () => {
		const archive = buildArchiveTarGz("0.2.0", "upgraded-v020");
		const server = await startMockReleaseServer((req, res) => {
			if (req.url === "/repos/hjd-hitsz/pi_partner/releases/latest") {
				res.writeHead(200, { "Content-Type": "application/json" });
				res.end(
					JSON.stringify({
						tag_name: "v0.2.0",
						html_url: "https://github.com/hjd-hitsz/pi_partner/releases/tag/v0.2.0",
						assets: [
							{
								name: "pi-partner-v0.2.0.tar.gz",
								browser_download_url: `${server.baseUrl}/download/pi-partner-v0.2.0.tar.gz`,
							},
							{
								name: "SHA256SUMS.txt",
								browser_download_url: `${server.baseUrl}/download/SHA256SUMS.txt`,
							},
						],
					}),
				);
				return;
			}
			if (req.url === "/download/SHA256SUMS.txt") {
				res.writeHead(200, { "Content-Type": "text/plain" });
				res.end(`${archive.sha256}  pi-partner-v0.2.0.tar.gz\n`);
				return;
			}
			if (req.url === "/download/pi-partner-v0.2.0.tar.gz") {
				res.writeHead(200, { "Content-Type": "application/gzip" });
				res.end(archive.buf);
				return;
			}
			res.writeHead(404).end();
		});

		try {
			process.env.PI_PARTNER_UPDATE_API_BASE = server.baseUrl;

			// 1. Test mock agy CLI path
			const agyMockPath = path.join(tempRoot, "mock-agy.mjs");
			const agyCapturePath = path.join(tempRoot, "agy-captured.json");
			fs.writeFileSync(
				agyMockPath,
				`#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
const args = process.argv.slice(2);
if (args[0] === "--version") { console.log("1.5.25"); process.exit(0); }
if (args[0] === "plugin" && args[1] === "install") {
  const staged = args[2];
  const manifest = JSON.parse(fs.readFileSync(path.join(staged, "plugin.json"), "utf8"));
  const hasServer = fs.existsSync(path.join(staged, "dist", "mcp-server.mjs"));
  fs.writeFileSync(${JSON.stringify(agyCapturePath)}, JSON.stringify({ args, version: manifest.version, hasServer }));
  process.exit(0);
}
process.exit(1);
`,
				{ mode: 0o755 },
			);
			delete process.env.PI_PARTNER_DISABLE_AGY_CLI;
			process.env.PI_PARTNER_AGY_BIN = agyMockPath;

			const cliRes = await installUpdate({ runningVersion: "0.1.0" });
			expect(cliRes.upgraded).toBe(true);
			expect(cliRes.method).toBe("agy-cli");
			expect(cliRes.installedVersion).toBe("0.2.0");
			expect(cliRes.restartRequired).toBe(true);
			const captured = JSON.parse(fs.readFileSync(agyCapturePath, "utf8"));
			expect(captured.version).toBe("0.2.0");
			expect(captured.hasServer).toBe(true);

			// 2. Test direct-swap fallback while preserving ${PLUGIN_DATA}
			const sessionMarker = path.join(dataDir, "sessions", "conv-keep.jsonl");
			fs.mkdirSync(path.dirname(sessionMarker), { recursive: true });
			fs.writeFileSync(sessionMarker, '{"keep":true}\n');
			process.env.PI_PARTNER_DISABLE_AGY_CLI = "1";

			const swapRes = await installUpdate({ runningVersion: "0.1.0" });
			expect(swapRes.upgraded).toBe(true);
			expect(swapRes.method).toBe("direct-swap");
			expect(swapRes.installedVersion).toBe("0.2.0");
			expect(JSON.parse(fs.readFileSync(path.join(pluginRoot, "plugin.json"), "utf8")).version).toBe("0.2.0");
			expect(fs.readFileSync(path.join(pluginRoot, "README.md"), "utf8")).toContain("upgraded-v020");
			expect(fs.readFileSync(sessionMarker, "utf8")).toBe('{"keep":true}\n');

			const siblings = fs.readdirSync(path.dirname(pluginRoot));
			expect(siblings.filter((n) => n.startsWith(".pi-partner-"))).toEqual([]);
		} finally {
			await server.close();
		}
	});

	it("routes checkForUpdate and installUpdate through HTTP_PROXY with Proxy-Authorization, follows redirects, and honors NO_PROXY", async () => {
		const archive = buildArchiveTarGz("0.2.0", "proxied-v020");
		const directHits: string[] = [];
		const proxiedHits: string[] = [];
		const expectedAuth = `Basic ${Buffer.from("alice:s3cr3t").toString("base64")}`;

		const releaseServer = await startMockReleaseServer((req, res) => {
			directHits.push(req.url || "");
			if (req.url === "/repos/hjd-hitsz/pi_partner/releases/latest") {
				res.writeHead(200, { "Content-Type": "application/json" });
				res.end(
					JSON.stringify({
						tag_name: "v0.2.0",
						assets: [
							{
								name: "pi-partner-v0.2.0.tar.gz",
								browser_download_url: `${releaseServer.baseUrl}/download/pi-partner-v0.2.0.tar.gz`,
								size: archive.buf.byteLength,
							},
							{
								name: "SHA256SUMS.txt",
								browser_download_url: `${releaseServer.baseUrl}/download/SHA256SUMS.txt`,
							},
						],
					}),
				);
				return;
			}
			if (req.url === "/download/SHA256SUMS.txt") {
				res.writeHead(200, { "Content-Type": "text/plain" });
				res.end(`${archive.sha256}  pi-partner-v0.2.0.tar.gz\n`);
				return;
			}
			if (req.url === "/download/pi-partner-v0.2.0.tar.gz") {
				res.writeHead(302, { Location: `${releaseServer.baseUrl}/cdn/pi-partner-v0.2.0.tar.gz` });
				res.end();
				return;
			}
			if (req.url === "/cdn/pi-partner-v0.2.0.tar.gz") {
				res.writeHead(200, { "Content-Type": "application/gzip", "Content-Length": String(archive.buf.byteLength) });
				res.end(archive.buf);
				return;
			}
			res.writeHead(404).end();
		});

		const proxyServer = http.createServer((req, res) => {
			if (req.headers["proxy-authorization"] !== expectedAuth) {
				res.writeHead(407, { "Proxy-Authenticate": 'Basic realm="proxy"' });
				res.end("Proxy auth required");
				return;
			}
			proxiedHits.push(req.url || "");
			const target = new URL(req.url || "");
			const forwardReq = http.request(
				{
					host: target.hostname,
					port: Number(target.port) || 80,
					path: `${target.pathname}${target.search}`,
					method: req.method,
					headers: { ...req.headers, host: target.host },
				},
				(targetRes) => {
					res.writeHead(targetRes.statusCode ?? 502, targetRes.headers);
					targetRes.pipe(res);
				},
			);
			forwardReq.on("error", (err) => {
				res.writeHead(502);
				res.end(err.message);
			});
			req.pipe(forwardReq);
		});
		await new Promise<void>((resolve) => proxyServer.listen(0, "127.0.0.1", () => resolve()));
		const proxyAddr = proxyServer.address() as { port: number };

		try {
			process.env.PI_PARTNER_UPDATE_API_BASE = releaseServer.baseUrl;
			process.env.HTTP_PROXY = `http://alice:s3cr3t@127.0.0.1:${proxyAddr.port}`;

			const checked = await checkForUpdate({ force: true, runningVersion: "0.1.0" });
			expect(checked.hasUpdate).toBe(true);
			expect(proxiedHits).toEqual([`${releaseServer.baseUrl}/repos/hjd-hitsz/pi_partner/releases/latest`]);

			const installed = await installUpdate({ runningVersion: "0.1.0" });
			expect(installed.upgraded).toBe(true);
			expect(installed.installedVersion).toBe("0.2.0");
			expect(proxiedHits).toContain(`${releaseServer.baseUrl}/download/SHA256SUMS.txt`);
			expect(proxiedHits).toContain(`${releaseServer.baseUrl}/download/pi-partner-v0.2.0.tar.gz`);
			expect(proxiedHits).toContain(`${releaseServer.baseUrl}/cdn/pi-partner-v0.2.0.tar.gz`);
			expect(fs.readFileSync(path.join(pluginRoot, "README.md"), "utf8")).toContain("proxied-v020");

			// Verify NO_PROXY bypasses the proxy server cleanly
			proxiedHits.length = 0;
			directHits.length = 0;
			process.env.NO_PROXY = "127.0.0.1";
			const directCheck = await checkForUpdate({ force: true, runningVersion: "0.2.0" });
			expect(directCheck.hasUpdate).toBe(false);
			expect(proxiedHits).toEqual([]);
			expect(directHits).toEqual(["/repos/hjd-hitsz/pi_partner/releases/latest"]);
		} finally {
			proxyServer.closeAllConnections?.();
			await new Promise<void>((resolve) => proxyServer.close(() => resolve()));
			await releaseServer.close();
		}
	});

	it("emits staged progress notifications and handles AbortSignal cancellation cleanly without leaking install lock", async () => {
		const archive = buildArchiveTarGz("0.2.0", "progress-v020");
		const ac = new AbortController();
		let holdFirstArchive = true;
		let releaseHeldResponse: (() => void) | undefined;

		const server = await startMockReleaseServer((req, res) => {
			if (req.url === "/repos/hjd-hitsz/pi_partner/releases/latest") {
				res.writeHead(200, { "Content-Type": "application/json" });
				res.end(
					JSON.stringify({
						tag_name: "v0.2.0",
						assets: [
							{
								name: "pi-partner-v0.2.0.tar.gz",
								browser_download_url: `${server.baseUrl}/download/pi-partner-v0.2.0.tar.gz`,
								size: archive.buf.byteLength,
							},
							{
								name: "SHA256SUMS.txt",
								browser_download_url: `${server.baseUrl}/download/SHA256SUMS.txt`,
							},
						],
					}),
				);
				return;
			}
			if (req.url === "/download/SHA256SUMS.txt") {
				res.writeHead(200, { "Content-Type": "text/plain" });
				res.end(`${archive.sha256}  pi-partner-v0.2.0.tar.gz\n`);
				return;
			}
			if (req.url === "/download/pi-partner-v0.2.0.tar.gz") {
				res.writeHead(200, { "Content-Type": "application/gzip", "Content-Length": String(archive.buf.byteLength) });
				if (holdFirstArchive) {
					holdFirstArchive = false;
					res.write(archive.buf.subarray(0, 64));
					const abortTimer = setTimeout(() => ac.abort(new Error("user cancelled upgrade")), 25);
					const timer = setTimeout(() => {
						if (!res.writableEnded) res.end(archive.buf.subarray(64));
					}, 10_000);
					releaseHeldResponse = () => {
						clearTimeout(abortTimer);
						clearTimeout(timer);
						if (!res.writableEnded) res.destroy();
					};
					res.on("close", () => {
						clearTimeout(abortTimer);
						clearTimeout(timer);
					});
					return;
				}
				res.end(archive.buf);
				return;
			}
			res.writeHead(404).end();
		});

		try {
			process.env.PI_PARTNER_UPDATE_API_BASE = server.baseUrl;

			// 1. Abort mid-download via AbortSignal
			const abortedProgress: Array<{ progress: number; message: string }> = [];
			await expect(
				installUpdate({
					runningVersion: "0.1.0",
					signal: ac.signal,
					onProgress: (p) => {
						abortedProgress.push({ progress: p.progress, message: p.message });
					},
				}),
			).rejects.toThrow(/user cancelled upgrade/i);
			releaseHeldResponse?.();
			expect(holdFirstArchive).toBe(false);
			expect(abortedProgress.some((p) => p.progress === 5)).toBe(true);
			expect(abortedProgress.some((p) => p.progress >= 15 && p.message.includes("Downloading pi-partner"))).toBe(true);
			expect(fs.readFileSync(path.join(pluginRoot, "README.md"), "utf8")).toContain("v010");

			// 2. Verify installInProgress lock was released and full milestones fire on retry
			const stages: Array<{ progress: number; total: number; message: string }> = [];
			const res = await installUpdate({
				runningVersion: "0.1.0",
				onProgress: (p) => stages.push(p),
			});
			expect(res.upgraded).toBe(true);
			expect(res.installedVersion).toBe("0.2.0");
			expect(stages.map((s) => s.progress)).toEqual(expect.arrayContaining([5, 10, 15, 78, 84, 92, 100]));
			expect(stages.every((s) => s.total === 100)).toBe(true);
			expect(stages.at(-1)?.message).toContain("0.2.0");
		} finally {
			releaseHeldResponse?.();
			await server.close();
		}
	});

	it("streams MCP progress notifications for update install via InMemoryTransport", async () => {
		const archive = buildArchiveTarGz("9.9.9", "mcp-progress-v999");
		const releaseServer = await startMockReleaseServer((req, res) => {
			if (req.url === "/repos/hjd-hitsz/pi_partner/releases/latest") {
				res.writeHead(200, { "Content-Type": "application/json" });
				res.end(
					JSON.stringify({
						tag_name: "v9.9.9",
						assets: [
							{
								name: "pi-partner-v9.9.9.tar.gz",
								browser_download_url: `${releaseServer.baseUrl}/download/pi-partner-v9.9.9.tar.gz`,
								size: archive.buf.byteLength,
							},
							{
								name: "SHA256SUMS.txt",
								browser_download_url: `${releaseServer.baseUrl}/download/SHA256SUMS.txt`,
							},
						],
					}),
				);
				return;
			}
			if (req.url === "/download/SHA256SUMS.txt") {
				res.writeHead(200, { "Content-Type": "text/plain" });
				res.end(`${archive.sha256}  pi-partner-v9.9.9.tar.gz\n`);
				return;
			}
			if (req.url === "/download/pi-partner-v9.9.9.tar.gz") {
				res.writeHead(200, { "Content-Type": "application/gzip", "Content-Length": String(archive.buf.byteLength) });
				res.end(archive.buf);
				return;
			}
			res.writeHead(404).end();
		});

		const mcpServer = new McpServer({ name: "pi-partner-test", version: "0.1.0" });
		registerManagementTools(mcpServer, { hasActiveRuns: () => false } as unknown as SessionHub);
		const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
		const client = new Client({ name: "update-progress-client", version: "0.1.0" });

		await mcpServer.connect(serverTransport);
		await client.connect(clientTransport);

		try {
			process.env.PI_PARTNER_UPDATE_API_BASE = releaseServer.baseUrl;
			const mcpProgress: Array<{ progress: number; total?: number; message?: string }> = [];
			const res = await client.callTool(
				{ name: "update", arguments: { action: "install" } },
				undefined,
				{
					onprogress: (p) => {
						mcpProgress.push({ progress: p.progress, total: p.total, message: p.message });
					},
				},
			);
			expect(res.structuredContent).toMatchObject({
				upgraded: true,
				installedVersion: "9.9.9",
				method: "direct-swap",
			});
			expect(mcpProgress.length).toBeGreaterThanOrEqual(5);
			expect(mcpProgress.some((p) => (p.message ?? "").includes("Downloading pi-partner-v9.9.9.tar.gz"))).toBe(true);
			expect(mcpProgress.some((p) => (p.message ?? "").includes("Verifying SHA-256"))).toBe(true);
			expect(mcpProgress.at(-1)).toMatchObject({ progress: 100, total: 100 });
		} finally {
			await client.close();
			await mcpServer.close();
			await releaseServer.close();
		}
	});
});

describe("updater proxy resolution, HTTPS CONNECT tunneling, and idle timeouts", () => {
	it("resolves proxy variables by precedence, skips unsupported schemes, and matches NO_PROXY rules accurately", () => {
		const httpsTarget = new URL("https://api.github.com/repos/hjd-hitsz/pi_partner/releases/latest");
		const httpTarget = new URL("http://example.com:8080/file");

		// Lowercase precedes uppercase, https_proxy precedes http_proxy and all_proxy
		expect(
			resolveProxyForUrl(httpsTarget, {
				https_proxy: "http://lower:8001",
				HTTPS_PROXY: "http://upper:8002",
				HTTP_PROXY: "http://http-upper:8003",
			})?.toString(),
		).toBe("http://lower:8001/");

		// HTTPS falls back to HTTP_PROXY when HTTPS_PROXY is absent
		expect(resolveProxyForUrl(httpsTarget, { HTTP_PROXY: "http://127.0.0.1:7890" })?.toString()).toBe(
			"http://127.0.0.1:7890/",
		);

		// HTTP ignores HTTPS_PROXY and accepts scheme-less host:port
		expect(
			resolveProxyForUrl(httpTarget, {
				HTTPS_PROXY: "http://should-ignore:9999",
				HTTP_PROXY: "127.0.0.1:7890",
			})?.toString(),
		).toBe("http://127.0.0.1:7890/");

		// Unsupported schemes like socks5:// are skipped gracefully and fall through
		expect(resolveProxyForUrl(httpsTarget, { ALL_PROXY: "socks5://127.0.0.1:1080" })).toBeUndefined();
		expect(
			resolveProxyForUrl(httpsTarget, {
				HTTPS_PROXY: "socks5://127.0.0.1:1080",
				HTTP_PROXY: "http://127.0.0.1:7890",
			})?.toString(),
		).toBe("http://127.0.0.1:7890/");

		// no_proxy precedes NO_PROXY (including explicit empty string)
		expect(resolveProxyForUrl(httpsTarget, { HTTPS_PROXY: "http://127.0.0.1:7890", NO_PROXY: "*", no_proxy: "" })?.toString()).toBe(
			"http://127.0.0.1:7890/",
		);
		expect(resolveProxyForUrl(httpsTarget, { HTTPS_PROXY: "http://127.0.0.1:7890", NO_PROXY: ".github.com" })).toBeUndefined();

		// NO_PROXY matching rules
		expect(shouldBypassProxy(httpsTarget, "*")).toBe(true);
		expect(shouldBypassProxy(httpsTarget, "localhost, GITHUB.COM")).toBe(true);
		expect(shouldBypassProxy(httpsTarget, ".github.com")).toBe(true);
		expect(shouldBypassProxy(httpsTarget, "*.github.com")).toBe(true);
		expect(shouldBypassProxy(new URL("https://github.com/"), "*.github.com")).toBe(false);
		expect(shouldBypassProxy(new URL("https://github.com/"), ".github.com")).toBe(true);
		expect(shouldBypassProxy(new URL("https://notgithub.com/"), "github.com")).toBe(false);
		expect(shouldBypassProxy(new URL("https://api.github.com:443/"), "api.github.com:443")).toBe(true);
		expect(shouldBypassProxy(new URL("https://api.github.com:8443/"), "api.github.com:443")).toBe(false);
		expect(shouldBypassProxy(new URL("http://[::1]:8080/"), "[::1]:8080")).toBe(true);
		expect(shouldBypassProxy(new URL("http://[::1]:8080/"), "[::1]")).toBe(true);
		expect(shouldBypassProxy(new URL("http://[::1]:8080/"), "[::1]:9090")).toBe(false);
		expect(shouldBypassProxy(new URL("http://192.168.1.1/"), "1.1")).toBe(false);
		expect(shouldBypassProxy(new URL("http://127.0.0.1:3000/"), "127.0.0.1")).toBe(true);
	});

	it("tunnels HTTPS requests through CONNECT proxies with TLS verification, Proxy-Authorization, and 407 reporting", async () => {
		const certDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-partner-tls-"));
		const keyPath = path.join(certDir, "key.pem");
		const certPath = path.join(certDir, "cert.pem");
		execFileSync(
			"openssl",
			[
				"req",
				"-x509",
				"-newkey",
				"rsa:2048",
				"-nodes",
				"-keyout",
				keyPath,
				"-out",
				certPath,
				"-days",
				"1",
				"-subj",
				"/CN=127.0.0.1",
				"-addext",
				"subjectAltName=IP:127.0.0.1",
			],
			{ stdio: "pipe" },
		);
		const keyPem = fs.readFileSync(keyPath);
		const certPem = fs.readFileSync(certPath);

		const httpsServer = https.createServer({ key: keyPem, cert: certPem }, (_req, res) => {
			res.writeHead(200, { "Content-Type": "text/plain" });
			res.end("hello-over-connect-tunnel");
		});
		await new Promise<void>((resolve) => httpsServer.listen(0, "127.0.0.1", () => resolve()));
		const httpsPort = (httpsServer.address() as { port: number }).port;

		const connectTargets: string[] = [];
		const tunnelSockets = new Set<net.Socket>();
		const expectedAuth = `Basic ${Buffer.from("tunneluser:tunnelpass").toString("base64")}`;
		const connectProxy = http.createServer((_req, res) => {
			res.writeHead(405).end();
		});
		connectProxy.on("connect", (req, clientSocket, head) => {
			const cSock = clientSocket as net.Socket;
			tunnelSockets.add(cSock);
			cSock.once("close", () => tunnelSockets.delete(cSock));

			if (req.headers["proxy-authorization"] !== expectedAuth) {
				cSock.write("HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic\r\n\r\n");
				cSock.destroy();
				return;
			}
			connectTargets.push(req.url || "");
			const lastColon = (req.url || "").lastIndexOf(":");
			const targetHost = (req.url || "").slice(0, lastColon);
			const targetPort = Number((req.url || "").slice(lastColon + 1));
			const upstream = net.connect(targetPort, targetHost, () => {
				cSock.write("HTTP/1.1 200 Connection Established\r\n\r\n");
				if (head.length > 0) upstream.write(head);
				upstream.pipe(cSock);
				cSock.pipe(upstream);
			});
			tunnelSockets.add(upstream);
			upstream.once("close", () => tunnelSockets.delete(upstream));
			const closeBoth = () => {
				upstream.destroy();
				cSock.destroy();
			};
			upstream.on("error", closeBoth);
			cSock.on("error", closeBoth);
			upstream.on("close", () => cSock.destroy());
			cSock.on("close", () => upstream.destroy());
		});
		await new Promise<void>((resolve) => connectProxy.listen(0, "127.0.0.1", () => resolve()));
		const proxyPort = (connectProxy.address() as { port: number }).port;

		try {
			const okRes = await httpGet(`https://127.0.0.1:${httpsPort}/hello`, {
				timeoutMs: 10_000,
				maxBytes: 1024 * 1024,
				tlsCa: certPem,
				env: { HTTPS_PROXY: `http://tunneluser:tunnelpass@127.0.0.1:${proxyPort}` },
			});
			expect(okRes.status).toBe(200);
			expect(okRes.body.toString("utf8")).toBe("hello-over-connect-tunnel");
			expect(connectTargets).toEqual([`127.0.0.1:${httpsPort}`]);

			// TLS verification must reject untrusted certs even through a proxy tunnel
			await expect(
				httpGet(`https://127.0.0.1:${httpsPort}/hello`, {
					timeoutMs: 10_000,
					maxBytes: 1024 * 1024,
					env: { HTTPS_PROXY: `http://tunneluser:tunnelpass@127.0.0.1:${proxyPort}` },
				}),
			).rejects.toThrow();

			// Non-200 CONNECT response (407) fails cleanly with status details
			await expect(
				httpGet(`https://127.0.0.1:${httpsPort}/hello`, {
					timeoutMs: 10_000,
					maxBytes: 1024 * 1024,
					tlsCa: certPem,
					env: { HTTPS_PROXY: `http://bad:creds@127.0.0.1:${proxyPort}` },
				}),
			).rejects.toThrow(/407/);
		} finally {
			for (const sock of tunnelSockets) {
				sock.destroy();
			}
			tunnelSockets.clear();
			connectProxy.closeAllConnections?.();
			httpsServer.closeAllConnections?.();
			await new Promise<void>((resolve) => connectProxy.close(() => resolve()));
			await new Promise<void>((resolve) => httpsServer.close(() => resolve()));
			fs.rmSync(certDir, { recursive: true, force: true });
		}
	});

	it("sends canonical Host header without :80 and uses the CONNECT tunnel for default-port HTTPS URLs", async () => {
		const certDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-partner-tls-host-"));
		const keyPath = path.join(certDir, "key.pem");
		const certPath = path.join(certDir, "cert.pem");
		execFileSync(
			"openssl",
			[
				"req",
				"-x509",
				"-newkey",
				"rsa:2048",
				"-nodes",
				"-keyout",
				keyPath,
				"-out",
				certPath,
				"-days",
				"1",
				"-subj",
				"/CN=api.github.test",
				"-addext",
				"subjectAltName=DNS:api.github.test,IP:127.0.0.1",
			],
			{ stdio: "pipe" },
		);
		const keyPem = fs.readFileSync(keyPath);
		const certPem = fs.readFileSync(certPath);

		const receivedRequests: Array<{ url: string | undefined; host: string | undefined; servername: string | false | null | undefined }> = [];
		const httpsServer = https.createServer({ key: keyPem, cert: certPem }, (req, res) => {
			const tlsSock = req.socket as tls.TLSSocket;
			receivedRequests.push({
				url: req.url,
				host: req.headers.host,
				servername: tlsSock.servername,
			});
			if (req.url?.startsWith("/repos/") && req.headers.host !== "api.github.test") {
				res.writeHead(400, { "Content-Type": "text/plain" });
				res.end("Bad request");
				return;
			}
			res.writeHead(200, { "Content-Type": "application/json" });
			res.end(JSON.stringify({ ok: true, host: req.headers.host }));
		});
		await new Promise<void>((resolve) => httpsServer.listen(0, "127.0.0.1", () => resolve()));
		const httpsPort = (httpsServer.address() as { port: number }).port;

		const connectTargets: string[] = [];
		const tunnelSockets = new Set<net.Socket>();
		const connectProxy = http.createServer((_req, res) => {
			res.writeHead(405).end();
		});
		connectProxy.on("connect", (req, clientSocket, head) => {
			const cSock = clientSocket as net.Socket;
			tunnelSockets.add(cSock);
			cSock.once("close", () => tunnelSockets.delete(cSock));

			const authority = req.url || "";
			connectTargets.push(authority);
			if (authority !== "api.github.test:443" && authority !== `127.0.0.1:${httpsPort}`) {
				cSock.write("HTTP/1.1 403 Forbidden\r\n\r\n");
				cSock.destroy();
				return;
			}

			const upstream = net.connect(httpsPort, "127.0.0.1", () => {
				cSock.write("HTTP/1.1 200 Connection Established\r\n\r\n");
				if (head.length > 0) upstream.write(head);
				upstream.pipe(cSock);
				cSock.pipe(upstream);
			});
			tunnelSockets.add(upstream);
			upstream.once("close", () => tunnelSockets.delete(upstream));
			const closeBoth = () => {
				upstream.destroy();
				cSock.destroy();
			};
			upstream.on("error", closeBoth);
			cSock.on("error", closeBoth);
			upstream.on("close", () => cSock.destroy());
			cSock.on("close", () => upstream.destroy());
		});
		await new Promise<void>((resolve) => connectProxy.listen(0, "127.0.0.1", () => resolve()));
		const proxyPort = (connectProxy.address() as { port: number }).port;

		try {
			const proxyEnv = { HTTPS_PROXY: `http://127.0.0.1:${proxyPort}` };

			// 1. Default HTTPS port (omitted in URL) must send Host: api.github.test (not :80) and go via CONNECT
			const resDefault = await httpGet("https://api.github.test/repos/hjd-hitsz/pi_partner/releases/latest", {
				timeoutMs: 10_000,
				maxBytes: 1024 * 1024,
				tlsCa: certPem,
				env: proxyEnv,
			});
			expect(resDefault.status).toBe(200);
			expect(JSON.parse(resDefault.body.toString("utf8"))).toEqual({ ok: true, host: "api.github.test" });
			expect(connectTargets[0]).toBe("api.github.test:443");
			expect(receivedRequests[0]).toEqual({
				url: "/repos/hjd-hitsz/pi_partner/releases/latest",
				host: "api.github.test",
				servername: "api.github.test",
			});

			// 2. Explicit :443 port must also omit :443 in Host header
			const resExplicit443 = await httpGet("https://api.github.test:443/repos/hjd-hitsz/pi_partner/releases/latest", {
				timeoutMs: 10_000,
				maxBytes: 1024 * 1024,
				tlsCa: certPem,
				env: proxyEnv,
			});
			expect(resExplicit443.status).toBe(200);
			expect(JSON.parse(resExplicit443.body.toString("utf8"))).toEqual({ ok: true, host: "api.github.test" });
			expect(connectTargets[1]).toBe("api.github.test:443");
			expect(receivedRequests[1]).toEqual({
				url: "/repos/hjd-hitsz/pi_partner/releases/latest",
				host: "api.github.test",
				servername: "api.github.test",
			});

			// 3. Explicit non-default port must retain :port in Host header
			const resCustomPort = await httpGet(`https://127.0.0.1:${httpsPort}/hello`, {
				timeoutMs: 10_000,
				maxBytes: 1024 * 1024,
				tlsCa: certPem,
				env: proxyEnv,
			});
			expect(resCustomPort.status).toBe(200);
			expect(JSON.parse(resCustomPort.body.toString("utf8"))).toEqual({ ok: true, host: `127.0.0.1:${httpsPort}` });
			expect(connectTargets[2]).toBe(`127.0.0.1:${httpsPort}`);
			expect(receivedRequests[2]).toMatchObject({
				url: "/hello",
				host: `127.0.0.1:${httpsPort}`,
			});
		} finally {
			for (const sock of tunnelSockets) {
				sock.destroy();
			}
			tunnelSockets.clear();
			connectProxy.closeAllConnections?.();
			httpsServer.closeAllConnections?.();
			await new Promise<void>((resolve) => connectProxy.close(() => resolve()));
			await new Promise<void>((resolve) => httpsServer.close(() => resolve()));
			fs.rmSync(certDir, { recursive: true, force: true });
		}
	});

	it("enforces idleTimeoutMs on stalled streams while resetting on trickled chunks", async () => {
		const server = await startMockReleaseServer((req, res) => {
			if (req.url === "/stall") {
				res.writeHead(200, { "Content-Type": "text/plain" });
				res.write("partial-");
				const timer = setTimeout(() => {
					if (!res.writableEnded) res.end("never");
				}, 5000);
				res.on("close", () => clearTimeout(timer));
				return;
			}
			if (req.url === "/trickle") {
				res.writeHead(200, { "Content-Type": "text/plain" });
				let count = 0;
				const iv = setInterval(() => {
					if (res.writableEnded) {
						clearInterval(iv);
						return;
					}
					count++;
					res.write(`c${count}-`);
					if (count >= 4) {
						clearInterval(iv);
						res.end("done");
					}
				}, 55);
				res.on("close", () => clearInterval(iv));
				return;
			}
			res.writeHead(404).end();
		});

		try {
			await expect(
				httpGet(`${server.baseUrl}/stall`, {
					timeoutMs: 5000,
					idleTimeoutMs: 120,
					maxBytes: 1024 * 1024,
					env: {},
				}),
			).rejects.toThrow(/stalled/i);

			const trickleRes = await httpGet(`${server.baseUrl}/trickle`, {
				timeoutMs: 5000,
				idleTimeoutMs: 140,
				maxBytes: 1024 * 1024,
				env: {},
			});
			expect(trickleRes.status).toBe(200);
			expect(trickleRes.body.toString("utf8")).toBe("c1-c2-c3-c4-done");
		} finally {
			await server.close();
		}
	});
});

describe("dashboard runUpgrade options and progress rendering", () => {
	it("passes extended timeouts and progress handler to callServerTool and renders live progress in update drawer", async () => {
		const state = createDashboardState("0.1.0");
		state.updateInfo = {
			currentVersion: "0.1.0",
			onDiskVersion: "0.1.0",
			hasUpdate: true,
			latestVersion: "0.2.0",
			repo: "hjd-hitsz/pi_partner",
			pluginRoot: "/tmp/plugins/pi-partner",
			installKind: "installed-plugin",
			canAutoInstall: true,
			checkedAt: new Date().toISOString(),
			cached: false,
		};

		let capturedParams: unknown;
		let capturedOptions: Record<string, unknown> | undefined;
		const drawerSnapshots: string[] = [];

		const mockApp = {
			callServerTool: async (params: unknown, options?: Record<string, unknown>) => {
				capturedParams = params;
				capturedOptions = options;
				const onprogress = options?.onprogress as ((p: { progress: number; total?: number; message?: string }) => void) | undefined;
				onprogress?.({
					progress: 42,
					total: 100,
					message: "Downloading pi-partner-v0.2.0.tar.gz (14.0 / 31.7 MB, 44%)...",
				});
				return {
					structuredContent: {
						upgraded: true,
						previousVersion: "0.1.0",
						installedVersion: "0.2.0",
						method: "direct-swap",
						pluginRoot: "/tmp/plugins/pi-partner",
						releaseTag: "v0.2.0",
						restartRequired: true,
						restartHint: "Restart Antigravity",
					},
				};
			},
		} as unknown as App;

		const actions = createDashboardActions({
			app: mockApp,
			state,
			render: () => {
				drawerSnapshots.push(renderUpdateDrawer(state));
			},
			toast: {
				ensureHost: () => {},
				render: () => {},
				show: () => {},
				dismiss: () => {},
				hasError: () => false,
			},
		});

		await actions.runUpgrade();

		expect(capturedParams).toEqual({ name: "update", arguments: { action: "install" } });
		expect(capturedOptions).toMatchObject({
			timeout: UPDATE_INSTALL_TIMEOUT_MS,
			resetTimeoutOnProgress: true,
			maxTotalTimeout: UPDATE_INSTALL_MAX_TOTAL_TIMEOUT_MS,
		});
		expect(UPDATE_INSTALL_TIMEOUT_MS).toBe(8 * 60 * 1000);
		expect(UPDATE_INSTALL_MAX_TOTAL_TIMEOUT_MS).toBe(10 * 60 * 1000);
		expect(drawerSnapshots.some((html) => html.includes("Downloading pi-partner-v0.2.0.tar.gz (14.0 / 31.7 MB, 44%)..."))).toBe(
			true,
		);
		expect(state.installingUpdate).toBe(false);
		expect(state.installProgressMessage).toBeUndefined();
		expect(renderUpdateDrawer(state)).toContain("Updated to v0.2.0");
	});
});

describe("package-release.mjs", () => {
	it("creates a symlink-free tarball with SHA256SUMS.txt and rejects version mismatches", () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-partner-pkg-"));
		const packageScript = path.resolve(import.meta.dirname, "..", "scripts", "package-release.mjs");
		try {
			const fixture = path.join(tmp, "fixture");
			const outDir = path.join(tmp, "out");
			createValidPluginFiles(fixture, "0.2.0", "pkg-test");

			// Create dummy node_modules with .bin symlink and an internal symlink
			const depDir = path.join(fixture, "node_modules", "example-dep");
			const binDir = path.join(fixture, "node_modules", ".bin");
			fs.mkdirSync(depDir, { recursive: true });
			fs.mkdirSync(binDir, { recursive: true });
			fs.writeFileSync(path.join(depDir, "index.js"), "export const x = 1;\n");
			fs.symlinkSync("../example-dep/index.js", path.join(binDir, "example-cli"));
			fs.symlinkSync("./index.js", path.join(depDir, "alias.js"));

			execFileSync(
				"node",
				[packageScript, "--root", fixture, "--out-dir", outDir, "--use-existing-node-modules", "--expect-tag", "v0.2.0"],
				{ encoding: "utf8" },
			);

			const archivePath = path.join(outDir, "pi-partner-v0.2.0.tar.gz");
			const sumsPath = path.join(outDir, "SHA256SUMS.txt");
			expect(fs.existsSync(archivePath)).toBe(true);
			expect(fs.existsSync(sumsPath)).toBe(true);

			const expectedSha = crypto.createHash("sha256").update(fs.readFileSync(archivePath)).digest("hex");
			expect(parseSha256Sums(fs.readFileSync(sumsPath, "utf8"), "pi-partner-v0.2.0.tar.gz")).toBe(expectedSha);

			const verboseList = execFileSync("tar", ["-tvzf", archivePath], { encoding: "utf8" });
			const lines = verboseList.trim().split("\n");
			expect(lines.some((l) => l.startsWith("l"))).toBe(false);
			expect(lines.some((l) => l.includes("node_modules/.bin"))).toBe(false);
			expect(lines.some((l) => l.includes("node_modules/example-dep/alias.js"))).toBe(true);
			expect(lines.some((l) => l.includes("pi-partner/agents/pi-partner.md"))).toBe(true);
			expect(lines.some((l) => l.includes("pi-partner/rules/AGENTS.md"))).toBe(true);

			// Version mismatch rejection
			fs.writeFileSync(path.join(fixture, "package.json"), JSON.stringify({ name: "pi-partner", version: "0.3.0" }));
			expect(() =>
				execFileSync("node", [packageScript, "--root", fixture, "--out-dir", outDir, "--use-existing-node-modules"], {
					stdio: "pipe",
				}),
			).toThrow();
		} finally {
			fs.rmSync(tmp, { recursive: true, force: true });
		}
	});
});
