import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { discoverAntigravitySkills, parseSkillMarkdown } from "../src/antigravity-skills.js";
import { evaluateAntigravitySkills } from "../src/skill-filter.js";

function makeTempDir(prefix: string): string {
	return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeSkill(dir: string, name: string, content: string): string {
	const skillDir = path.join(dir, name);
	fs.mkdirSync(skillDir, { recursive: true });
	const file = path.join(skillDir, "SKILL.md");
	fs.writeFileSync(file, content, "utf8");
	return file;
}

describe("parseSkillMarkdown", () => {
	it("parses folded (>-, >), literal (|, |-), quoted strings, booleans, and inline arrays", () => {
		const raw = [
			"---",
			"name: multi-line-skill",
			"description: >-",
			"  First line of description",
			"  second line folded.",
			"notes: |",
			"  Line one",
			"  Line two",
			"disable-model-invocation: true",
			"pi-partner: false",
			"tags: [alpha, beta]",
			"---",
			"# Body Heading",
			"Body content here.",
		].join("\n");

		const parsed = parseSkillMarkdown(raw);
		expect(parsed.name).toBe("multi-line-skill");
		expect(parsed.description).toBe("First line of description second line folded.");
		expect(parsed.frontmatter.notes).toBe("Line one\nLine two");
		expect(parsed.disableModelInvocation).toBe(true);
		expect(parsed.frontmatter["pi-partner"]).toBe(false);
		expect(parsed.frontmatter.tags).toEqual(["alpha", "beta"]);
		expect(parsed.body).toBe("# Body Heading\nBody content here.");
	});

	it("handles quoted descriptions and single-quote escaping", () => {
		const raw = [
			"---",
			"name: quoted-skill",
			"description: 'It''s a quoted: description'",
			"---",
			"Body",
		].join("\n");

		const parsed = parseSkillMarkdown(raw);
		expect(parsed.name).toBe("quoted-skill");
		expect(parsed.description).toBe("It's a quoted: description");
	});
});

describe("discoverAntigravitySkills 5-tier precedence & JSON manifests", () => {
	it("walks cwd to .git root across all 4 dot-dirs and prioritizes closer workspace > parent > config > global", () => {
		const root = makeTempDir("pi-agy-tiers-");
		const repo = path.join(root, "repo");
		const sub = path.join(repo, "packages", "web");
		const configDir = path.join(root, "gemini-config");
		fs.mkdirSync(path.join(repo, ".git"), { recursive: true });
		fs.mkdirSync(sub, { recursive: true });
		fs.mkdirSync(configDir, { recursive: true });

		// Tier 1: closer ancestor wins over repo root
		const closerShared = writeSkill(
			path.join(sub, ".agent", "skills"),
			"shared-skill",
			"---\nname: shared-skill\ndescription: Closer subproject skill\n---\nCloser body",
		);
		writeSkill(
			path.join(repo, ".agents", "skills"),
			"shared-skill",
			"---\nname: shared-skill\ndescription: Repo root skill\n---\nRepo body",
		);
		// Check _agents and _agent dot-dirs too
		const underscoreA = writeSkill(
			path.join(repo, "_agents", "skills"),
			"underscore-a",
			"---\nname: underscore-a\ndescription: From _agents\n---\nBody",
		);
		const underscoreB = writeSkill(
			path.join(repo, "_agent", "skills"),
			"underscore-b",
			"---\nname: underscore-b\ndescription: From _agent\n---\nBody",
		);
		// Global tier
		writeSkill(
			path.join(configDir, "skills"),
			"shared-skill",
			"---\nname: shared-skill\ndescription: Global skill\n---\nGlobal body",
		);
		const globalOnly = writeSkill(
			path.join(configDir, "skills"),
			"global-only",
			"---\nname: global-only\ndescription: Only in global config\n---\nGlobal only",
		);

		// Create native Pi directories that MUST NOT be scanned by discoverAntigravitySkills
		writeSkill(
			path.join(sub, ".pi", "skills"),
			"pi-native-local",
			"---\nname: pi-native-local\ndescription: Should never load\n---\nNope",
		);

		const discovery = discoverAntigravitySkills({ cwd: sub, configDir, selfPluginRoot: path.join(root, "self") });
		const snap = evaluateAntigravitySkills(discovery);

		const loadedNames = snap.loaded.map((s) => s.name);
		expect(loadedNames).toEqual(["shared-skill", "underscore-a", "underscore-b", "global-only"]);
		expect(loadedNames).not.toContain("pi-native-local");
		expect(snap.loaded.find((s) => s.name === "shared-skill")?.filePath).toBe(closerShared);
		expect(snap.loaded.find((s) => s.name === "underscore-a")?.filePath).toBe(underscoreA);
		expect(snap.loaded.find((s) => s.name === "underscore-b")?.filePath).toBe(underscoreB);
		expect(snap.loaded.find((s) => s.name === "global-only")?.filePath).toBe(globalOnly);
		expect(snap.excluded.filter((s) => s.reason === "duplicate-shadowed")).toHaveLength(2);
	});

	it("resolves skills.json and plugins.json entries, inherits recursion, cycle detection, and literal filters", () => {
		const root = makeTempDir("pi-agy-json-");
		const repo = path.join(root, "repo");
		const configDir = path.join(root, "gemini-config");
		const sharedPack = path.join(root, "shared-pack");
		const teamDir = path.join(repo, "tools", "team-skills");
		fs.mkdirSync(path.join(repo, ".git"), { recursive: true });
		fs.mkdirSync(path.join(repo, ".agents"), { recursive: true });
		fs.mkdirSync(configDir, { recursive: true });

		writeSkill(sharedPack, "keep-inherited", "---\nname: keep-inherited\ndescription: Inherited skill\n---\nOK");
		writeSkill(sharedPack, "drop-inherited", "---\nname: drop-inherited\ndescription: Excluded skill\n---\nNO");
		writeSkill(teamDir, "alpha-skill", "---\nname: alpha-skill\ndescription: Alpha\n---\nAlpha");
		writeSkill(teamDir, "beta-skill", "---\nname: beta-skill\ndescription: Beta\n---\nBeta");

		// Cyclic inherits between two json files
		const baseJson = path.join(sharedPack, "skills.json");
		const loopJson = path.join(sharedPack, "loop.json");
		fs.writeFileSync(
			baseJson,
			JSON.stringify({
				inherits: [{ path: loopJson }],
				entries: [{ path: sharedPack, exclude: ["drop-inherited"] }],
			}),
		);
		fs.writeFileSync(loopJson, JSON.stringify({ inherits: [{ path: baseJson }] }));

		fs.writeFileSync(
			path.join(repo, ".agents", "skills.json"),
			JSON.stringify({
				inherits: [{ path: baseJson, include_only: ["/keep-inherited"] }],
				entries: [{ path: "tools/team-skills", include_only: ["alpha-skill"] }],
			}),
		);

		const discovery = discoverAntigravitySkills({ cwd: repo, configDir, selfPluginRoot: path.join(root, "self") });
		const snap = evaluateAntigravitySkills(discovery);

		expect(snap.loaded.map((s) => s.name)).toEqual(["keep-inherited", "alpha-skill"]);
		expect(snap.warnings.some((w) => w.includes("cyclic skills.json"))).toBe(true);
	});

	it("honors config.json plugin overrides over plugin.json disabled and prevents disabled plugins from shadowing", () => {
		const root = makeTempDir("pi-agy-plugins-");
		const repo = path.join(root, "repo");
		const configDir = path.join(root, "gemini-config");
		fs.mkdirSync(path.join(repo, ".git"), { recursive: true });
		fs.mkdirSync(configDir, { recursive: true });

		// Workspace plugin disabled via plugin.json, shares skill name "deploy-check" with global dir
		const wsDisabledPlugin = path.join(repo, ".agents", "plugins", "ws-off");
		fs.mkdirSync(wsDisabledPlugin, { recursive: true });
		fs.writeFileSync(path.join(wsDisabledPlugin, "plugin.json"), JSON.stringify({ name: "ws-off", disabled: true }));
		writeSkill(
			path.join(wsDisabledPlugin, "skills"),
			"deploy-check",
			"---\nname: deploy-check\ndescription: From disabled plugin\n---\nDisabled",
		);

		// Global skill with same name should NOT be shadowed by disabled workspace plugin
		const globalWinner = writeSkill(
			path.join(configDir, "skills"),
			"deploy-check",
			"---\nname: deploy-check\ndescription: Global active winner\n---\nActive",
		);

		// Global plugin ships disabled: true in plugin.json, but config.json enables it
		const globalEnabledPlugin = path.join(configDir, "plugins", "revived-plugin");
		fs.mkdirSync(globalEnabledPlugin, { recursive: true });
		fs.writeFileSync(
			path.join(globalEnabledPlugin, "plugin.json"),
			JSON.stringify({ name: "revived-plugin", disabled: true }),
		);
		writeSkill(
			path.join(globalEnabledPlugin, "skills"),
			"revived-skill",
			"---\nname: revived-skill\ndescription: Enabled by config.json\n---\nRevived",
		);
		fs.writeFileSync(
			path.join(configDir, "config.json"),
			JSON.stringify({ plugins: { "revived-plugin": { enabled: true } } }),
		);

		const discovery = discoverAntigravitySkills({ cwd: repo, configDir, selfPluginRoot: path.join(root, "self") });
		const snap = evaluateAntigravitySkills(discovery);

		expect(snap.loaded.map((s) => s.name)).toEqual(["deploy-check", "revived-skill"]);
		expect(snap.loaded.find((s) => s.name === "deploy-check")?.filePath).toBe(globalWinner);
		expect(snap.excluded.find((s) => s.name === "deploy-check")?.reason).toBe("plugin-disabled");
	});
});

describe("Zero-config 4-layer compatibility filter", () => {
	it("enforces Layer 0-2 exclusions while protecting generic Antigravity tool names in Layer 3", () => {
		const root = makeTempDir("pi-agy-filter-");
		const repo = path.join(root, "repo");
		const configDir = path.join(root, "gemini-config");
		const selfRoot = path.join(root, "self-pi-partner");
		fs.mkdirSync(path.join(repo, ".git"), { recursive: true });
		fs.mkdirSync(configDir, { recursive: true });
		fs.mkdirSync(selfRoot, { recursive: true });

		// Self plugin in global plugins (e.g. pi-delegate)
		const selfPluginDir = path.join(configDir, "plugins", "pi-partner");
		fs.mkdirSync(selfPluginDir, { recursive: true });
		fs.writeFileSync(path.join(selfPluginDir, "plugin.json"), JSON.stringify({ name: "pi-partner" }));
		writeSkill(
			path.join(selfPluginDir, "skills"),
			"pi-delegate",
			"---\nname: pi-delegate\ndescription: Delegate to mcp_pi-partner_pi_execute\n---\nCall mcp_pi-partner_pi_execute",
		);

		// MCP plugin (has mcp_config.json)
		const figmaDir = path.join(configDir, "plugins", "figma");
		fs.mkdirSync(figmaDir, { recursive: true });
		fs.writeFileSync(path.join(figmaDir, "plugin.json"), JSON.stringify({ name: "figma" }));
		fs.writeFileSync(path.join(figmaDir, "mcp_config.json"), JSON.stringify({ mcpServers: {} }));
		writeSkill(
			path.join(figmaDir, "skills"),
			"implement-design",
			"---\nname: implement-design\ndescription: Build Figma components\n---\nUse Figma MCP",
		);

		// Pure-skill plugin: one incompatible (invoke_subagent), one compatible
		const purePlugin = path.join(configDir, "plugins", "superpowers");
		fs.mkdirSync(purePlugin, { recursive: true });
		fs.writeFileSync(path.join(purePlugin, "plugin.json"), JSON.stringify({ name: "superpowers" }));
		writeSkill(
			path.join(purePlugin, "skills"),
			"subagent-orchestrator",
			"---\nname: subagent-orchestrator\ndescription: Dispatch subagents\n---\nCall invoke_subagent to spawn workers.",
		);
		writeSkill(
			path.join(purePlugin, "skills"),
			"systematic-debugging",
			"---\nname: systematic-debugging\ndescription: Root cause debugging workflow\n---\nReproduce bug and run tests.",
		);

		// Built-in host skill copied into workspace
		writeSkill(
			path.join(repo, ".agents", "skills"),
			"generative_ui",
			"---\nname: generative_ui\ndescription: Render inline widgets\n---\nUse <agent-embed> and ArtifactMetadata.",
		);

		// Frontmatter directives & disable-model-invocation
		writeSkill(
			path.join(repo, ".agents", "skills"),
			"planner-only",
			"---\nname: planner-only\ndescription: Planner note\npi-partner: false\n---\nJust planner",
		);
		writeSkill(
			path.join(repo, ".agents", "skills"),
			"hidden-cmd",
			"---\nname: hidden-cmd\ndescription: Manual slash only\ndisable-model-invocation: true\n---\nManual",
		);
		writeSkill(
			path.join(repo, ".agents", "skills"),
			"web-research",
			"---\nname: web-research\ndescription: Lookup web docs\n---\nUse search_web to check docs.",
		);

		// Layer 3 anti-false-positive: skill using Antigravity standard file/shell tool names MUST pass!
		writeSkill(
			path.join(repo, ".agent", "skills"),
			"agy-standard-coding",
			[
				"---",
				"name: agy-standard-coding",
				"description: Standard refactoring workflow",
				"---",
				"Inspect files with view_file, edit via replace_file_content or write_to_file, search via grep_search/find_by_name/list_dir, and verify with run_command.",
			].join("\n"),
		);

		const discovery = discoverAntigravitySkills({ cwd: repo, configDir, selfPluginRoot: selfRoot });
		const snap = evaluateAntigravitySkills(discovery);

		expect(snap.loaded.map((s) => s.name)).toEqual([
			"web-research",
			"agy-standard-coding",
			"systematic-debugging",
		]);
		expect(snap.excluded.find((s) => s.name === "pi-delegate")?.reason).toBe("self-plugin");
		expect(snap.excluded.find((s) => s.name === "implement-design")?.reason).toBe("plugin-requires-mcp");
		expect(snap.excluded.find((s) => s.name === "subagent-orchestrator")).toMatchObject({
			reason: "host-tool-dependency",
			matchedSignals: ["invoke_subagent"],
		});
		expect(snap.excluded.find((s) => s.name === "generative_ui")?.reason).toBe("builtin-host-skill");
		expect(snap.excluded.find((s) => s.name === "planner-only")?.reason).toBe("frontmatter-exclude");
		expect(snap.excluded.find((s) => s.name === "hidden-cmd")).toMatchObject({
			reason: "disable-model-invocation",
			matchedSignals: [],
		});
	});

	it("discovers real repository .agents/skills without false-positive exclusions", () => {
		const repoRoot = path.resolve(import.meta.dirname, "..");
		const isolatedConfigDir = makeTempDir("pi-agy-empty-cfg-");
		const discovery = discoverAntigravitySkills({
			cwd: repoRoot,
			configDir: isolatedConfigDir,
			selfPluginRoot: repoRoot,
		});
		const snap = evaluateAntigravitySkills(discovery);

		expect(snap.loaded.map((s) => s.name)).toEqual([
			"better-accessibility",
			"better-colors",
			"better-interface",
			"better-layout",
			"better-motion",
			"better-typography",
			"better-ui",
			"better-writing",
		]);

		for (const manualOnlyName of ["interface-review", "state-machine", "viewport-audit"]) {
			expect(snap.excluded.find((s) => s.name === manualOnlyName)).toMatchObject({
				reason: "disable-model-invocation",
				matchedSignals: [],
			});
		}
	});
});
