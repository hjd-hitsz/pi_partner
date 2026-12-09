import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REQUIRED_BUILT_FILES = [
	"dist/mcp-server.mjs",
	"dist/ui/dashboard.html",
	"dist/ui/run-card.html",
	"scripts/hook-bridge.mjs",
];

const RUNTIME_FILES = ["plugin.json", "mcp_config.json", "hooks.json", "package.json", "README.md", "README.zh-CN.md"];
const RUNTIME_DIRS = ["assets", "rules", "skills", "dist"];
const OPTIONAL_RUNTIME_DIRS = ["agents"];

function removeSymlinksSafely(stageDir) {
	const realStage = fs.realpathSync(stageDir);
	const stack = [stageDir];
	while (stack.length > 0) {
		const dir = stack.pop();
		for (const entry of fs.readdirSync(dir)) {
			const fullPath = path.join(dir, entry);
			const stat = fs.lstatSync(fullPath);
			if (stat.isSymbolicLink()) {
				const resolved = fs.realpathSync(fullPath);
				const rel = path.relative(realStage, resolved);
				if (rel.startsWith("..") || path.isAbsolute(rel)) {
					throw new Error(`Refusing symlink escaping release bundle: ${fullPath} -> ${resolved}`);
				}
				const targetStat = fs.statSync(resolved);
				fs.unlinkSync(fullPath);
				if (targetStat.isDirectory()) {
					fs.cpSync(resolved, fullPath, { recursive: true, dereference: true });
					stack.push(fullPath);
				} else {
					fs.copyFileSync(resolved, fullPath);
				}
			} else if (stat.isDirectory()) {
				stack.push(fullPath);
			}
		}
	}
}

function copyNodeModulesSafely(srcDir, destDir, realAllowedRoot) {
	fs.mkdirSync(destDir, { recursive: true });
	for (const entry of fs.readdirSync(srcDir)) {
		if (entry === ".bin") continue;
		const srcFull = path.join(srcDir, entry);
		const destFull = path.join(destDir, entry);
		const stat = fs.lstatSync(srcFull);
		if (stat.isSymbolicLink()) {
			const resolved = fs.realpathSync(srcFull);
			const rel = path.relative(realAllowedRoot, resolved);
			if (rel.startsWith("..") || path.isAbsolute(rel)) {
				throw new Error(`Refusing symlink escaping source root: ${srcFull} -> ${resolved}`);
			}
			const targetStat = fs.statSync(resolved);
			if (targetStat.isDirectory()) {
				copyNodeModulesSafely(resolved, destFull, realAllowedRoot);
			} else if (targetStat.isFile()) {
				fs.copyFileSync(resolved, destFull);
				if (process.platform !== "win32") fs.chmodSync(destFull, targetStat.mode);
			}
		} else if (stat.isDirectory()) {
			copyNodeModulesSafely(srcFull, destFull, realAllowedRoot);
		} else if (stat.isFile()) {
			fs.copyFileSync(srcFull, destFull);
			if (process.platform !== "win32") fs.chmodSync(destFull, stat.mode);
		}
	}
}

export async function packageRelease(options = {}) {
	const root = path.resolve(options.root ?? path.resolve(import.meta.dirname, ".."));
	const outDir = path.resolve(options.outDir ?? path.join(root, ".tmp", "release"));
	const useExistingNodeModules = Boolean(options.useExistingNodeModules);
	const expectTag = options.expectTag;

	const manifest = JSON.parse(fs.readFileSync(path.join(root, "plugin.json"), "utf8"));
	const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));

	if (!manifest.version || !pkg.version) {
		throw new Error("Both plugin.json and package.json must define a version.");
	}
	if (manifest.version !== pkg.version) {
		throw new Error(`Version mismatch: plugin.json (${manifest.version}) !== package.json (${pkg.version})`);
	}
	if (expectTag) {
		const normalizedTag = expectTag.replace(/^v/i, "");
		if (manifest.version !== normalizedTag) {
			throw new Error(`Tag mismatch: expected ${expectTag}, found version ${manifest.version}`);
		}
	}

	for (const rel of REQUIRED_BUILT_FILES) {
		const full = path.join(root, rel);
		if (!fs.existsSync(full)) {
			throw new Error(`Missing required built artifact: ${rel}. Run npm run build first.`);
		}
	}

	const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "pi-partner-release-"));
	try {
		const stageDir = path.join(tmpBase, "pi-partner");
		fs.mkdirSync(stageDir, { recursive: true });

		for (const file of RUNTIME_FILES) {
			const src = path.join(root, file);
			if (!fs.existsSync(src)) {
				throw new Error(`Missing required runtime file: ${file}`);
			}
			fs.copyFileSync(src, path.join(stageDir, file));
		}

		const licenseSrc = path.join(root, "LICENSE");
		if (fs.existsSync(licenseSrc)) {
			fs.copyFileSync(licenseSrc, path.join(stageDir, "LICENSE"));
		}

		for (const dir of RUNTIME_DIRS) {
			const src = path.join(root, dir);
			if (!fs.existsSync(src)) {
				throw new Error(`Missing required runtime directory: ${dir}`);
			}
			fs.cpSync(src, path.join(stageDir, dir), { recursive: true });
		}

		for (const dir of OPTIONAL_RUNTIME_DIRS) {
			const src = path.join(root, dir);
			if (fs.existsSync(src)) {
				fs.cpSync(src, path.join(stageDir, dir), { recursive: true });
			}
		}

		fs.mkdirSync(path.join(stageDir, "scripts"), { recursive: true });
		fs.copyFileSync(path.join(root, "scripts", "hook-bridge.mjs"), path.join(stageDir, "scripts", "hook-bridge.mjs"));

		if (useExistingNodeModules) {
			const nmSrc = path.join(root, "node_modules");
			if (fs.existsSync(nmSrc)) {
				copyNodeModulesSafely(nmSrc, path.join(stageDir, "node_modules"), fs.realpathSync(root));
			}
		} else {
			const lockSrc = path.join(root, "package-lock.json");
			if (!fs.existsSync(lockSrc)) {
				throw new Error("Missing package-lock.json for production dependency installation.");
			}
			const lockDest = path.join(stageDir, "package-lock.json");
			fs.copyFileSync(lockSrc, lockDest);
			execFileSync("npm", ["ci", "--omit=dev"], { cwd: stageDir, stdio: "inherit" });
			fs.rmSync(lockDest, { force: true });
		}

		fs.rmSync(path.join(stageDir, "node_modules", ".bin"), { recursive: true, force: true });
		removeSymlinksSafely(stageDir);

		if (process.platform !== "win32") {
			fs.chmodSync(path.join(stageDir, "dist", "mcp-server.mjs"), 0o755);
			fs.chmodSync(path.join(stageDir, "scripts", "hook-bridge.mjs"), 0o755);
		}

		fs.mkdirSync(outDir, { recursive: true });
		const archiveName = `pi-partner-v${manifest.version}.tar.gz`;
		const archivePath = path.join(outDir, archiveName);
		execFileSync("tar", ["-czf", archivePath, "-C", tmpBase, "pi-partner"]);

		const sha256 = crypto.createHash("sha256").update(fs.readFileSync(archivePath)).digest("hex");
		const sha256Path = path.join(outDir, "SHA256SUMS.txt");
		fs.writeFileSync(sha256Path, `${sha256}  ${archiveName}\n`, "utf8");

		return { version: manifest.version, archiveName, archivePath, sha256, sha256Path };
	} finally {
		fs.rmSync(tmpBase, { recursive: true, force: true });
	}
}

function parseArgs(argv) {
	const opts = {};
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "--out-dir") opts.outDir = argv[++i];
		else if (arg === "--root") opts.root = argv[++i];
		else if (arg === "--use-existing-node-modules") opts.useExistingNodeModules = true;
		else if (arg === "--expect-tag") opts.expectTag = argv[++i];
		else throw new Error(`Unknown option: ${arg}`);
	}
	return opts;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const result = await packageRelease(parseArgs(process.argv.slice(2)));
	console.log(`Packaged ${result.archivePath} (sha256: ${result.sha256})`);
}
