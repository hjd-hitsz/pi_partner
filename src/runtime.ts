import fs from "node:fs";
import path from "node:path";
import type { AuthOperationOptions, Credential, CredentialInfo, CredentialStore } from "@earendil-works/pi-ai";
import { DefaultResourceLoader, ModelRuntime, SettingsManager } from "@earendil-works/pi-coding-agent";
import { getDataDir, getHostPiAgentDir } from "./bridge.js";
import type { SkillsSnapshot } from "./types.js";

export const ANTIGRAVITY_TOOL_ALIAS_HINT = [
	"Tool Compatibility Note for Loaded Antigravity Skills:",
	"Some loaded skills may reference Antigravity host tool names. Execute those instructions using your equivalent Pi built-in tools:",
	"- view_file / read_file -> read",
	"- write_to_file / write_file -> write",
	"- replace_file_content / multi_replace_file_content / edit_file -> edit",
	"- run_command -> bash",
	"- grep_search / search_directory -> grep",
	"- find_by_name / find_file -> find",
	"- list_dir / list_directory -> ls",
].join("\n");

function readJsonRecord<T>(filePath: string): Record<string, T> {
	if (!fs.existsSync(filePath)) return {};
	return JSON.parse(fs.readFileSync(filePath, "utf8")) as Record<string, T>;
}

/**
 * Reads host ~/.pi/agent/auth.json strictly read-only without locking it,
 * and stores all writes/OAuth refreshes in Pi Partner's isolated overlay file.
 */
export class ReadOnlyHostCredentialStore implements CredentialStore {
	private chains = new Map<string, Promise<unknown>>();

	constructor(
		private readonly hostAuthPath: string,
		private readonly overlayAuthPath: string,
	) {}

	private enqueue<T>(providerId: string, fn: () => Promise<T>): Promise<T> {
		const prev = this.chains.get(providerId) ?? Promise.resolve();
		const next = prev.catch(() => undefined).then(fn);
		this.chains.set(providerId, next.catch(() => undefined));
		return next;
	}

	private readMerged(): Record<string, Credential | null> {
		const host = readJsonRecord<Credential>(this.hostAuthPath);
		const overlay = readJsonRecord<Credential | null>(this.overlayAuthPath);
		return { ...host, ...overlay };
	}

	async read(providerId: string, options?: AuthOperationOptions): Promise<Credential | undefined> {
		options?.signal?.throwIfAborted();
		return this.readMerged()[providerId] ?? undefined;
	}

	async list(options?: AuthOperationOptions): Promise<readonly CredentialInfo[]> {
		options?.signal?.throwIfAborted();
		return Object.entries(this.readMerged())
			.filter((entry): entry is [string, Credential] => entry[1] !== null)
			.map(([providerId, cred]) => ({ providerId, type: cred.type }));
	}

	modify(
		providerId: string,
		fn: (current: Credential | undefined) => Promise<Credential | undefined>,
		options?: AuthOperationOptions,
	): Promise<Credential | undefined> {
		return this.enqueue(providerId, async () => {
			options?.signal?.throwIfAborted();
			const current = this.readMerged()[providerId] ?? undefined;
			const next = await fn(current);
			if (next !== undefined) {
				const overlay = readJsonRecord<Credential | null>(this.overlayAuthPath);
				overlay[providerId] = next;
				fs.mkdirSync(path.dirname(this.overlayAuthPath), { recursive: true, mode: 0o700 });
				fs.writeFileSync(this.overlayAuthPath, JSON.stringify(overlay, null, 2), { mode: 0o600 });
			}
			return next ?? current;
		});
	}

	delete(providerId: string, options?: AuthOperationOptions): Promise<void> {
		return this.enqueue(providerId, async () => {
			options?.signal?.throwIfAborted();
			const overlay = readJsonRecord<Credential | null>(this.overlayAuthPath);
			overlay[providerId] = null;
			fs.mkdirSync(path.dirname(this.overlayAuthPath), { recursive: true, mode: 0o700 });
			fs.writeFileSync(this.overlayAuthPath, JSON.stringify(overlay, null, 2), { mode: 0o600 });
		});
	}
}

function resolveModelsPath(agentDir: string, hostDir: string): string {
	const hostModels = path.join(hostDir, "models.json");
	const localModels = path.join(agentDir, "models.json");
	if (fs.existsSync(hostModels) && fs.existsSync(localModels)) {
		const hostCfg = JSON.parse(fs.readFileSync(hostModels, "utf8")) as { providers?: Record<string, unknown> };
		const localCfg = JSON.parse(fs.readFileSync(localModels, "utf8")) as { providers?: Record<string, unknown> };
		const merged = { ...hostCfg, ...localCfg, providers: { ...hostCfg.providers, ...localCfg.providers } };
		const mergedPath = path.join(agentDir, "models.merged.json");
		fs.writeFileSync(mergedPath, JSON.stringify(merged, null, 2));
		return mergedPath;
	}
	return fs.existsSync(localModels) ? localModels : hostModels;
}

function collectAntigravityRules(cwd: string): Array<{ path: string; content: string }> {
	const out: Array<{ path: string; content: string }> = [];
	const geminiMd = path.join(cwd, "GEMINI.md");
	if (fs.existsSync(geminiMd)) {
		out.push({ path: geminiMd, content: fs.readFileSync(geminiMd, "utf8") });
	}
	const rulesDir = path.join(cwd, ".agents", "rules");
	if (fs.existsSync(rulesDir)) {
		for (const file of fs.readdirSync(rulesDir).sort()) {
			if (!file.endsWith(".md")) continue;
			const full = path.join(rulesDir, file);
			const content = fs.readFileSync(full, "utf8");
			const fm = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
			if (!fm || /^trigger:\s*always_on\s*$/m.test(fm[1])) {
				out.push({ path: full, content });
			}
		}
	}
	return out;
}

export interface IsolatedPaths {
	dataDir: string;
	agentDir: string;
	sessionsDir: string;
	logsDir: string;
	hostDir: string;
}

export function getIsolatedPaths(): IsolatedPaths {
	const dataDir = getDataDir();
	const agentDir = path.join(dataDir, "agent");
	const sessionsDir = path.join(dataDir, "sessions");
	const logsDir = path.join(dataDir, "logs");
	for (const d of [agentDir, sessionsDir, logsDir]) {
		fs.mkdirSync(d, { recursive: true });
	}
	return { dataDir, agentDir, sessionsDir, logsDir, hostDir: getHostPiAgentDir() };
}

export function createIsolatedSettingsManager(cwd: string, paths: IsolatedPaths): SettingsManager {
	const localSettings = path.join(paths.agentDir, "settings.json");
	const hostSettings = path.join(paths.hostDir, "settings.json");
	if (!fs.existsSync(localSettings) && fs.existsSync(hostSettings)) {
		const raw = JSON.parse(fs.readFileSync(hostSettings, "utf8")) as Record<string, unknown>;
		const seeded: Record<string, unknown> = {};
		for (const key of ["defaultProvider", "defaultModel", "defaultThinkingLevel"]) {
			if (raw[key] !== undefined) seeded[key] = raw[key];
		}
		fs.writeFileSync(localSettings, JSON.stringify(seeded, null, 2));
	}
	return SettingsManager.create(cwd, paths.agentDir);
}

export async function createIsolatedModelRuntime(paths = getIsolatedPaths()): Promise<ModelRuntime> {
	const credentials = new ReadOnlyHostCredentialStore(
		path.join(paths.hostDir, "auth.json"),
		path.join(paths.agentDir, "auth-overlay.json"),
	);
	return ModelRuntime.create({
		credentials,
		modelsPath: resolveModelsPath(paths.agentDir, paths.hostDir),
		modelsStorePath: path.join(paths.agentDir, "models-store.json"),
	});
}

export async function createIsolatedResourceLoader(
	cwd: string,
	agentDir: string,
	skillsSnapshot?: SkillsSnapshot,
): Promise<DefaultResourceLoader> {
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
			agentsFiles: [...current.agentsFiles, ...extraRules],
		}),
	});
	await loader.reload();
	return loader;
}
