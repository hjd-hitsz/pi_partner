import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	assertAllowedDownloadUrl,
	checkForUpdate,
	compareSemver,
	detectInstallEligibility,
	installUpdate,
	parseSha256Sums,
	resetUpdaterStateForTest,
} from "../src/updater.js";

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
		close: () => new Promise<void>((resolve) => server.close(() => resolve())),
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
