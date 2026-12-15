import fs from "node:fs";
import path from "node:path";
import type { IsolatedPaths } from "./runtime.js";
import type { WorktreeMode } from "./types.js";

export interface RuntimeConfig {
	version: 1;
	worktreeMode: WorktreeMode;
}

export function isWorktreeMode(v: unknown): v is WorktreeMode {
	return v === "smart" || v === "in_place" || v === "always";
}

function readJsonObject(filePath: string): Record<string, unknown> | undefined {
	if (!fs.existsSync(filePath)) return undefined;
	try {
		const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
			return parsed as Record<string, unknown>;
		}
	} catch {
		// Ignore malformed config and fall back to defaults.
	}
	return undefined;
}

function writeJsonAtomic(filePath: string, data: unknown): void {
	fs.mkdirSync(path.dirname(filePath), { recursive: true });
	const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
	try {
		fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
		fs.renameSync(tmp, filePath);
	} catch (err) {
		try {
			if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
		} catch {
			// Best-effort cleanup.
		}
		throw err;
	}
}

export class RuntimeConfigStore {
	private readonly configPath: string;

	constructor(paths: IsolatedPaths) {
		this.configPath = path.join(paths.dataDir, "runtime-config.json");
	}

	read(): RuntimeConfig {
		const raw = readJsonObject(this.configPath);
		const worktreeMode = raw && isWorktreeMode(raw.worktreeMode) ? raw.worktreeMode : "smart";
		return {
			version: 1,
			worktreeMode,
		};
	}

	setWorktreeMode(mode: WorktreeMode): RuntimeConfig {
		if (!isWorktreeMode(mode)) {
			throw new Error(`Invalid worktreeMode: ${String(mode)}. Expected smart, in_place, or always.`);
		}
		const next: RuntimeConfig = {
			version: 1,
			worktreeMode: mode,
		};
		writeJsonAtomic(this.configPath, next);
		return this.read();
	}
}
