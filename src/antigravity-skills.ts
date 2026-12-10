import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getAntigravityConfigDir, getPluginRootDir } from "./bridge.js";
import type { SkillSourceTier } from "./types.js";

export const WORKSPACE_DOT_DIRS = [".agents", ".agent", "_agents", "_agent"] as const;

export interface ParsedSkillMarkdown {
	frontmatter: Record<string, unknown>;
	name?: string;
	description: string;
	disableModelInvocation: boolean;
	body: string;
}

export interface DiscoveredAntigravitySkill {
	name: string;
	description: string;
	filePath: string;
	dirPath: string;
	rawContent: string;
	body: string;
	frontmatter: Record<string, unknown>;
	disableModelInvocation: boolean;
	tier: SkillSourceTier;
	pluginName?: string;
	pluginDir?: string;
	pluginHasMcp?: boolean;
	pluginEnabled?: boolean;
	isSelfPlugin?: boolean;
}

export interface DiscoveryResult {
	cwd: string;
	configDir: string;
	candidates: DiscoveredAntigravitySkill[];
	fingerprint: string;
	warnings: string[];
}

interface JsonFilterRule {
	path: string;
	include_only?: string[];
	exclude?: string[];
}

interface JsonCustomizationConfig {
	inherits?: JsonFilterRule[];
	entries?: JsonFilterRule[];
	exclude?: string[];
}

interface PluginMeta {
	dirName: string;
	pluginDir: string;
	manifestName?: string;
	enabled: boolean;
	hasMcp: boolean;
	isSelfPlugin: boolean;
	skillRoots: string[];
}

function safeRealpath(p: string): string {
	try {
		return fs.realpathSync(p);
	} catch {
		return path.resolve(p);
	}
}

function toPosix(p: string): string {
	return p.split(path.sep).join("/");
}

function stripQuotes(val: string): string {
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

function parseScalarValue(raw: string): unknown {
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

function foldBlockScalar(lines: string[], style: ">" | "|", chomp: "" | "-" | "+"): string {
	// Strip trailing blank lines before computing indent unless keep-chomp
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

	const stripped = active.map((line) => (line.trim() === "" ? "" : line.slice(minIndent)));

	let joined: string;
	if (style === "|") {
		joined = stripped.join("\n");
	} else {
		const paragraphs: string[] = [];
		let current: string[] = [];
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

export function parseSkillMarkdown(raw: string): ParsedSkillMarkdown {
	const clean = raw.replace(/^\uFEFF/, "");
	const match = clean.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n([\s\S]*))?$/);
	if (!match) {
		const emptyMatch = clean.match(/^---\r?\n---(?:\r?\n([\s\S]*))?$/);
		return {
			frontmatter: {},
			description: "",
			disableModelInvocation: false,
			body: (emptyMatch ? (emptyMatch[1] ?? "") : clean).trim(),
		};
	}

	const yamlBlock = match[1];
	const body = (match[2] ?? "").trim();
	const lines = yamlBlock.split(/\r?\n/);
	const frontmatter: Record<string, unknown> = {};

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
			const style = blockMatch[1] as ">" | "|";
			const chomp = (blockMatch[2] || "") as "" | "-" | "+";
			const blockLines: string[] = [];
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
			// Check for YAML list items ("  - foo") on following lines
			const items: unknown[] = [];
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

	const name = typeof frontmatter.name === "string" && frontmatter.name.trim() ? frontmatter.name.trim() : undefined;
	const description = typeof frontmatter.description === "string" ? frontmatter.description.trim() : "";
	const disableModelInvocation = frontmatter["disable-model-invocation"] === true;

	return {
		frontmatter,
		name,
		description,
		disableModelInvocation,
		body,
	};
}

export function findGitRepoRoot(startDir: string): string | undefined {
	let dir = path.resolve(startDir);
	while (true) {
		if (fs.existsSync(path.join(dir, ".git"))) {
			return dir;
		}
		const parent = path.dirname(dir);
		if (parent === dir) return undefined;
		dir = parent;
	}
}

export function getWorkspaceAncestors(cwd: string): string[] {
	const resolvedCwd = path.resolve(cwd);
	const repoRoot = findGitRepoRoot(resolvedCwd);
	if (!repoRoot) return [resolvedCwd];

	const ancestors: string[] = [];
	let dir = resolvedCwd;
	while (true) {
		ancestors.push(dir);
		if (dir === repoRoot) break;
		const parent = path.dirname(dir);
		if (parent === dir) break;
		dir = parent;
	}
	return ancestors;
}

function readJsonSafe(filePath: string, warnings: string[]): unknown | undefined {
	if (!fs.existsSync(filePath)) return undefined;
	try {
		return JSON.parse(fs.readFileSync(filePath, "utf8"));
	} catch (err) {
		warnings.push(`Malformed JSON in ${filePath}: ${err instanceof Error ? err.message : String(err)}`);
		return undefined;
	}
}

function loadGlobalPluginOverrides(configDir: string, warnings: string[], trackPath: (p: string) => void): Map<string, boolean> {
	const overrides = new Map<string, boolean>();
	const cfgPath = path.join(configDir, "config.json");
	if (!fs.existsSync(cfgPath)) return overrides;
	trackPath(cfgPath);
	const raw = readJsonSafe(cfgPath, warnings);
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return overrides;
	const plugins = (raw as { plugins?: unknown }).plugins;
	if (!plugins || typeof plugins !== "object" || Array.isArray(plugins)) return overrides;
	for (const [key, val] of Object.entries(plugins as Record<string, unknown>)) {
		if (val && typeof val === "object" && "enabled" in val && typeof (val as { enabled: unknown }).enabled === "boolean") {
			overrides.set(key, (val as { enabled: boolean }).enabled);
		}
	}
	return overrides;
}

function findPluginManifestPath(pluginDir: string): string | undefined {
	const candidates = [
		path.join(pluginDir, "plugin.json"),
		path.join(pluginDir, ".antigravity-plugin", "plugin.json"),
		path.join(pluginDir, ".gemini-plugin", "plugin.json"),
	];
	for (const c of candidates) {
		if (fs.existsSync(c)) return c;
	}
	return undefined;
}

function inspectPluginDir(
	pluginDir: string,
	pluginOverrides: Map<string, boolean>,
	selfPluginRealpath: string,
	warnings: string[],
	trackPath: (p: string) => void,
): PluginMeta | undefined {
	if (!fs.existsSync(pluginDir)) return undefined;
	try {
		if (!fs.statSync(pluginDir).isDirectory()) return undefined;
	} catch {
		return undefined;
	}

	const manifestPath = findPluginManifestPath(pluginDir);
	if (!manifestPath) return undefined;
	trackPath(manifestPath);

	const raw = readJsonSafe(manifestPath, warnings);
	const manifest = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
	const dirName = path.basename(pluginDir);
	const manifestName = typeof manifest.name === "string" && manifest.name.trim() ? manifest.name.trim() : undefined;

	const cfgOverride = pluginOverrides.get(dirName);
	const manifestDisabled = manifest.disabled === true;
	const enabled = typeof cfgOverride === "boolean" ? cfgOverride : !manifestDisabled;

	const mcpJson = path.join(pluginDir, "mcp.json");
	const mcpConfigJson = path.join(pluginDir, "mcp_config.json");
	if (fs.existsSync(mcpJson)) trackPath(mcpJson);
	if (fs.existsSync(mcpConfigJson)) trackPath(mcpConfigJson);
	const hasMcp = fs.existsSync(mcpJson) || fs.existsSync(mcpConfigJson);

	const isSelfPlugin = manifestName === "pi-partner" || safeRealpath(pluginDir) === selfPluginRealpath;

	const skillRoots: string[] = [];
	const defaultSkillsDir = path.join(pluginDir, "skills");
	if (fs.existsSync(defaultSkillsDir)) {
		skillRoots.push(defaultSkillsDir);
	}
	if (typeof manifest.skills === "string" && manifest.skills.trim()) {
		const extra = path.resolve(pluginDir, manifest.skills.trim());
		if (fs.existsSync(extra) && !skillRoots.includes(extra)) skillRoots.push(extra);
	} else if (Array.isArray(manifest.skills)) {
		for (const item of manifest.skills) {
			if (typeof item !== "string" || !item.trim()) continue;
			const resolved = path.resolve(pluginDir, item.trim());
			if (fs.existsSync(resolved) && !skillRoots.includes(resolved)) skillRoots.push(resolved);
		}
	}

	return {
		dirName,
		pluginDir,
		manifestName,
		enabled,
		hasMcp,
		isSelfPlugin,
		skillRoots,
	};
}

function matchesLiteralFilter(itemDir: string, entryRoot: string, pattern: string, isEntryIncludeOnly: boolean): boolean {
	const trimmed = pattern.trim();
	if (!trimmed) return false;

	if (isEntryIncludeOnly && (trimmed.startsWith("/") || trimmed.includes(".."))) {
		return false;
	}

	if (!trimmed.includes("/")) {
		return path.basename(itemDir) === trimmed;
	}

	const normalizedPattern = toPosix(trimmed);
	if (isEntryIncludeOnly) {
		const rel = toPosix(path.relative(entryRoot, itemDir));
		return rel === normalizedPattern;
	}

	const normalizedItem = `/${toPosix(path.resolve(itemDir))}`;
	if (normalizedPattern.startsWith("/")) {
		return normalizedItem.endsWith(normalizedPattern);
	}
	return normalizedItem.endsWith(normalizedPattern);
}

function passesEntryFilters(
	itemDir: string,
	entryRoot: string,
	includeOnly: string[] | undefined,
	exclude: string[] | undefined,
	isEntryIncludeOnly: boolean,
): boolean {
	if (exclude && exclude.some((pat) => matchesLiteralFilter(itemDir, entryRoot, pat, false))) {
		return false;
	}
	if (includeOnly && includeOnly.length > 0) {
		return includeOnly.some((pat) => matchesLiteralFilter(itemDir, entryRoot, pat, isEntryIncludeOnly));
	}
	return true;
}

function resolveConfiguredPath(rawPath: string, baseDir: string, repoRoot?: string): string {
	const trimmed = rawPath.trim();
	if (trimmed === "~") return os.homedir();
	if (trimmed.startsWith("~/")) return path.join(os.homedir(), trimmed.slice(2));
	if (path.isAbsolute(trimmed)) return path.resolve(trimmed);

	const fromBase = path.resolve(baseDir, trimmed);
	if (fs.existsSync(fromBase) || !repoRoot) return fromBase;
	const fromRepo = path.resolve(repoRoot, trimmed);
	return fs.existsSync(fromRepo) ? fromRepo : fromBase;
}

function readCandidateFromSkillFile(
	skillFile: string,
	tier: SkillSourceTier,
	plugin: PluginMeta | undefined,
	warnings: string[],
	trackPath: (p: string) => void,
): DiscoveredAntigravitySkill | undefined {
	if (!fs.existsSync(skillFile)) return undefined;
	try {
		if (!fs.statSync(skillFile).isFile()) return undefined;
	} catch {
		return undefined;
	}

	trackPath(skillFile);
	let rawContent = "";
	try {
		rawContent = fs.readFileSync(skillFile, "utf8");
	} catch (err) {
		warnings.push(`Failed to read skill ${skillFile}: ${err instanceof Error ? err.message : String(err)}`);
		return undefined;
	}

	const parsed = parseSkillMarkdown(rawContent);
	const dirPath = path.dirname(skillFile);
	const name = parsed.name || path.basename(dirPath);
	if (!parsed.description) {
		warnings.push(`Skipped skill without description: ${skillFile}`);
		return undefined;
	}

	return {
		name,
		description: parsed.description,
		filePath: path.resolve(skillFile),
		dirPath: path.resolve(dirPath),
		rawContent,
		body: parsed.body,
		frontmatter: parsed.frontmatter,
		disableModelInvocation: parsed.disableModelInvocation,
		tier,
		...(plugin
			? {
					pluginName: plugin.manifestName || plugin.dirName,
					pluginDir: plugin.pluginDir,
					pluginHasMcp: plugin.hasMcp,
					pluginEnabled: plugin.enabled,
					isSelfPlugin: plugin.isSelfPlugin,
				}
			: {}),
	};
}

function scanSkillsDirectory(
	skillsDir: string,
	tier: SkillSourceTier,
	plugin: PluginMeta | undefined,
	warnings: string[],
	trackPath: (p: string) => void,
	filter?: { entryRoot: string; includeOnly?: string[]; exclude?: string[]; isEntryIncludeOnly: boolean },
): DiscoveredAntigravitySkill[] {
	if (!fs.existsSync(skillsDir)) return [];
	try {
		if (!fs.statSync(skillsDir).isDirectory()) return [];
	} catch {
		return [];
	}
	trackPath(skillsDir);

	// Direct skill folder passed as entry (e.g. plugin.json pointing directly to skills/my-skill or SKILL.md inside)
	const directSkill = path.join(skillsDir, "SKILL.md");
	if (fs.existsSync(directSkill)) {
		if (!filter || passesEntryFilters(skillsDir, filter.entryRoot, filter.includeOnly, filter.exclude, filter.isEntryIncludeOnly)) {
			const item = readCandidateFromSkillFile(directSkill, tier, plugin, warnings, trackPath);
			return item ? [item] : [];
		}
		return [];
	}

	const out: DiscoveredAntigravitySkill[] = [];
	let entries: fs.Dirent[];
	try {
		entries = fs.readdirSync(skillsDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
	} catch {
		return [];
	}

	for (const entry of entries) {
		if (entry.name.startsWith(".")) continue;
		const subDir = path.join(skillsDir, entry.name);
		let isDir = entry.isDirectory();
		if (entry.isSymbolicLink()) {
			try {
				isDir = fs.statSync(subDir).isDirectory();
			} catch {
				continue;
			}
		}
		if (!isDir) continue;
		if (filter && !passesEntryFilters(subDir, filter.entryRoot, filter.includeOnly, filter.exclude, filter.isEntryIncludeOnly)) {
			continue;
		}
		const skillFile = path.join(subDir, "SKILL.md");
		const candidate = readCandidateFromSkillFile(skillFile, tier, plugin, warnings, trackPath);
		if (candidate) out.push(candidate);
	}
	return out;
}

function scanPluginSkills(
	plugin: PluginMeta,
	tier: SkillSourceTier,
	warnings: string[],
	trackPath: (p: string) => void,
): DiscoveredAntigravitySkill[] {
	const out: DiscoveredAntigravitySkill[] = [];
	for (const root of plugin.skillRoots) {
		out.push(...scanSkillsDirectory(root, tier, plugin, warnings, trackPath));
	}
	return out;
}

function scanPluginsDirectory(
	pluginsDir: string,
	tier: SkillSourceTier,
	pluginOverrides: Map<string, boolean>,
	selfPluginRealpath: string,
	warnings: string[],
	trackPath: (p: string) => void,
	filter?: { entryRoot: string; includeOnly?: string[]; exclude?: string[]; isEntryIncludeOnly: boolean },
): DiscoveredAntigravitySkill[] {
	if (!fs.existsSync(pluginsDir)) return [];
	try {
		if (!fs.statSync(pluginsDir).isDirectory()) return [];
	} catch {
		return [];
	}
	trackPath(pluginsDir);

	// Check if entry itself is directly a single plugin root
	if (findPluginManifestPath(pluginsDir)) {
		if (filter && !passesEntryFilters(pluginsDir, filter.entryRoot, filter.includeOnly, filter.exclude, filter.isEntryIncludeOnly)) {
			return [];
		}
		const meta = inspectPluginDir(pluginsDir, pluginOverrides, selfPluginRealpath, warnings, trackPath);
		return meta ? scanPluginSkills(meta, tier, warnings, trackPath) : [];
	}

	let entries: fs.Dirent[];
	try {
		entries = fs.readdirSync(pluginsDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
	} catch {
		return [];
	}

	const out: DiscoveredAntigravitySkill[] = [];
	for (const entry of entries) {
		if (entry.name.startsWith(".")) continue;
		const pluginDir = path.join(pluginsDir, entry.name);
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

function resolveJsonConfigFile(opts: {
	kind: "skills" | "plugins";
	configPath: string;
	baseDir: string;
	repoRoot?: string;
	tier: SkillSourceTier;
	pluginOverrides: Map<string, boolean>;
	selfPluginRealpath: string;
	visitedConfigs: Set<string>;
	warnings: string[];
	trackPath: (p: string) => void;
}): DiscoveredAntigravitySkill[] {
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
		trackPath,
	} = opts;
	if (!fs.existsSync(configPath)) return [];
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
	const cfg = parsed as JsonCustomizationConfig;
	const topExcludes = Array.isArray(cfg.exclude) ? cfg.exclude.filter((x): x is string => typeof x === "string") : [];
	const collected: DiscoveredAntigravitySkill[] = [];

	if (Array.isArray(cfg.inherits)) {
		for (const inh of cfg.inherits) {
			if (!inh || typeof inh.path !== "string" || !inh.path.trim()) continue;
			const inheritedFile = resolveConfiguredPath(inh.path, baseDir, repoRoot);
			if (!fs.existsSync(inheritedFile)) {
				warnings.push(`Missing inherited ${kind}.json path: ${inheritedFile}`);
				continue;
			}
			const childItems = resolveJsonConfigFile({
				kind,
				configPath: inheritedFile,
				baseDir: path.dirname(inheritedFile),
				repoRoot,
				tier,
				pluginOverrides,
				selfPluginRealpath,
				visitedConfigs,
				warnings,
				trackPath,
			});
			const inc = Array.isArray(inh.include_only) ? inh.include_only : undefined;
			const exc = Array.isArray(inh.exclude) ? inh.exclude : undefined;
			for (const item of childItems) {
				const targetDir = kind === "plugins" && item.pluginDir ? item.pluginDir : item.dirPath;
				if (passesEntryFilters(targetDir, path.dirname(targetDir), inc, exc, false)) {
					collected.push(item);
				}
			}
		}
	}

	if (Array.isArray(cfg.entries)) {
		for (const entry of cfg.entries) {
			if (!entry || typeof entry.path !== "string" || !entry.path.trim()) continue;
			const entryDir = resolveConfiguredPath(entry.path, baseDir, repoRoot);
			if (!fs.existsSync(entryDir)) {
				warnings.push(`Configured ${kind}.json entry path does not exist: ${entryDir}`);
				continue;
			}
			const inc = Array.isArray(entry.include_only) ? entry.include_only : undefined;
			const exc = Array.isArray(entry.exclude) ? entry.exclude : undefined;
			if (kind === "skills") {
				collected.push(
					...scanSkillsDirectory(entryDir, tier, undefined, warnings, trackPath, {
						entryRoot: entryDir,
						includeOnly: inc,
						exclude: exc,
						isEntryIncludeOnly: true,
					}),
				);
			} else {
				collected.push(
					...scanPluginsDirectory(entryDir, tier, pluginOverrides, selfPluginRealpath, warnings, trackPath, {
						entryRoot: entryDir,
						includeOnly: inc,
						exclude: exc,
						isEntryIncludeOnly: true,
					}),
				);
			}
		}
	}

	if (topExcludes.length === 0) return collected;
	return collected.filter((item) => {
		const targetDir = kind === "plugins" && item.pluginDir ? item.pluginDir : item.dirPath;
		return passesEntryFilters(targetDir, path.dirname(targetDir), undefined, topExcludes, false);
	});
}

function computeFingerprint(cwd: string, configDir: string, trackedPaths: Iterable<string>): string {
	const hash = crypto.createHash("sha256");
	hash.update(`cwd=${path.resolve(cwd)}\nconfigDir=${path.resolve(configDir)}\n`);
	const uniqueSorted = [...new Set([...trackedPaths].map((p) => path.resolve(p)))].sort();
	for (const filePath of uniqueSorted) {
		try {
			const stat = fs.statSync(filePath);
			hash.update(`${filePath}:${stat.size}:${Math.trunc(stat.mtimeMs)}\n`);
		} catch {
			hash.update(`${filePath}:missing\n`);
		}
	}
	return hash.digest("hex");
}

export function discoverAntigravitySkills(options: {
	cwd: string;
	configDir?: string;
	selfPluginRoot?: string;
	extraFingerprintFiles?: string[];
}): DiscoveryResult {
	const cwd = path.resolve(options.cwd);
	const configDir = path.resolve(options.configDir || getAntigravityConfigDir());
	const selfPluginRealpath = safeRealpath(options.selfPluginRoot || getPluginRootDir());
	const warnings: string[] = [];
	const trackedPaths = new Set<string>(options.extraFingerprintFiles ?? []);
	const trackPath = (p: string) => trackedPaths.add(p);

	const pluginOverrides = loadGlobalPluginOverrides(configDir, warnings, trackPath);
	const repoRoot = findGitRepoRoot(cwd);
	const ancestors = getWorkspaceAncestors(cwd);
	const candidates: DiscoveredAntigravitySkill[] = [];

	// Tier 1: Workspace Hierarchical Discovery (skills/ + plugins/*/skills/)
	for (const ancestor of ancestors) {
		for (const dotDir of WORKSPACE_DOT_DIRS) {
			const root = path.join(ancestor, dotDir);
			if (!fs.existsSync(root)) continue;
			candidates.push(...scanSkillsDirectory(path.join(root, "skills"), "workspace-dir", undefined, warnings, trackPath));
			candidates.push(
				...scanPluginsDirectory(
					path.join(root, "plugins"),
					"workspace-plugin",
					pluginOverrides,
					selfPluginRealpath,
					warnings,
					trackPath,
				),
			);
		}
	}

	// Tier 2: Workspace Declared JSON Configs (skills.json + plugins.json)
	const visitedWorkspaceConfigs = new Set<string>();
	for (const ancestor of ancestors) {
		for (const dotDir of WORKSPACE_DOT_DIRS) {
			const root = path.join(ancestor, dotDir);
			if (!fs.existsSync(root)) continue;
			candidates.push(
				...resolveJsonConfigFile({
					kind: "skills",
					configPath: path.join(root, "skills.json"),
					baseDir: ancestor,
					repoRoot,
					tier: "workspace-config",
					pluginOverrides,
					selfPluginRealpath,
					visitedConfigs: visitedWorkspaceConfigs,
					warnings,
					trackPath,
				}),
			);
			candidates.push(
				...resolveJsonConfigFile({
					kind: "plugins",
					configPath: path.join(root, "plugins.json"),
					baseDir: ancestor,
					repoRoot,
					tier: "workspace-config",
					pluginOverrides,
					selfPluginRealpath,
					visitedConfigs: visitedWorkspaceConfigs,
					warnings,
					trackPath,
				}),
			);
		}
	}

	// Tier 3: Global Discovery (~/.gemini/config/skills & ~/.gemini/config/plugins)
	candidates.push(...scanSkillsDirectory(path.join(configDir, "skills"), "global-dir", undefined, warnings, trackPath));
	candidates.push(
		...scanPluginsDirectory(
			path.join(configDir, "plugins"),
			"global-plugin",
			pluginOverrides,
			selfPluginRealpath,
			warnings,
			trackPath,
		),
	);

	// Tier 4: Antigravity Built-in Skills (/opt/antigravity/builtin/skills/) -> intentionally skipped!

	// Tier 5: Global Declared JSON Configs (~/.gemini/config/skills.json & plugins.json)
	const visitedGlobalConfigs = new Set<string>();
	candidates.push(
		...resolveJsonConfigFile({
			kind: "skills",
			configPath: path.join(configDir, "skills.json"),
			baseDir: configDir,
			repoRoot,
			tier: "global-config",
			pluginOverrides,
			selfPluginRealpath,
			visitedConfigs: visitedGlobalConfigs,
			warnings,
			trackPath,
		}),
	);
	candidates.push(
		...resolveJsonConfigFile({
			kind: "plugins",
			configPath: path.join(configDir, "plugins.json"),
			baseDir: configDir,
			repoRoot,
			tier: "global-config",
			pluginOverrides,
			selfPluginRealpath,
			visitedConfigs: visitedGlobalConfigs,
			warnings,
			trackPath,
		}),
	);

	const fingerprint = computeFingerprint(cwd, configDir, trackedPaths);
	return {
		cwd,
		configDir,
		candidates,
		fingerprint,
		warnings,
	};
}
