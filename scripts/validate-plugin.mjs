import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const errors = [];
const check = (cond, msg) => {
	if (!cond) errors.push(msg);
};

for (const bad of ["AGENTS.md", "GEMINI.md", ".mcp.json", "mcp.json"]) {
	check(!fs.existsSync(path.join(root, bad)), `Root multi-tool file should not exist: ${bad}`);
}

const manifest = JSON.parse(fs.readFileSync(path.join(root, "plugin.json"), "utf8"));
const allowedManifestKeys = new Set([
	"$schema",
	"name",
	"displayName",
	"description",
	"version",
	"disabled",
	"logo",
	"suggestedPrompts",
	"skills",
	"author",
	"homepage",
	"repository",
	"license",
	"keywords",
	"extensions",
]);
for (const key of Object.keys(manifest)) {
	check(allowedManifestKeys.has(key), `Unexpected key in plugin.json: ${key}`);
}
check(/^[a-z0-9]+(-[a-z0-9]+)*$/.test(manifest.name || ""), "plugin.json name must be kebab-case");
for (const req of ["displayName", "description", "version", "logo", "author"]) {
	check(Boolean(manifest[req]), `plugin.json missing required field: ${req}`);
}
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
check(manifest.version === pkg.version, `plugin.json version (${manifest.version}) must match package.json version (${pkg.version})`);
check(Array.isArray(manifest.suggestedPrompts) && manifest.suggestedPrompts.length <= 3, "suggestedPrompts max 3 items");
check(fs.existsSync(path.join(root, manifest.logo || "")), `Missing logo file: ${manifest.logo}`);

const mcp = JSON.parse(fs.readFileSync(path.join(root, "mcp_config.json"), "utf8"));
check(Boolean(mcp.mcpServers && typeof mcp.mcpServers === "object"), "mcp_config.json missing mcpServers");
for (const [key, cfg] of Object.entries(mcp.mcpServers || {})) {
	check(Boolean(cfg.command || cfg.serverUrl || cfg.url), `mcpServers.${key} missing command or url`);
	check(!("PLUGIN_ROOT" in (cfg.env || {})) && !("PLUGIN_DATA" in (cfg.env || {})), `mcpServers.${key}.env must not duplicate PLUGIN_ROOT/PLUGIN_DATA`);
	for (const [toolName, toolCfg] of Object.entries(cfg.tools || {})) {
		if (toolCfg && typeof toolCfg === "object" && "background" in toolCfg && toolCfg.background !== undefined) {
			check(
				toolCfg.background === "off" || toolCfg.background === "always",
				`mcpServers.${key}.tools.${toolName}.background must be "off" or "always"`,
			);
		}
	}
}

const hooks = JSON.parse(fs.readFileSync(path.join(root, "hooks.json"), "utf8"));
for (const [group, def] of Object.entries(hooks)) {
	for (const ev of ["SessionStart", "PreInvocation", "PostInvocation", "Stop"]) {
		if (def[ev]) check(Array.isArray(def[ev]) && def[ev].every((h) => h.command), `${group}.${ev} must be flat handler array`);
	}
	for (const ev of ["PreToolUse", "PostToolUse"]) {
		if (def[ev]) {
			check(
				Array.isArray(def[ev]) && def[ev].every((m) => "matcher" in m && Array.isArray(m.hooks)),
				`${group}.${ev} must use { matcher, hooks } objects`,
			);
		}
	}
}

const hookMode = fs.statSync(path.join(root, "scripts", "hook-bridge.mjs")).mode & 0o111;
check(hookMode !== 0, "scripts/hook-bridge.mjs must be executable (0755)");

const skillsDir = path.join(root, "skills");
for (const name of fs.readdirSync(skillsDir)) {
	const md = fs.readFileSync(path.join(skillsDir, name, "SKILL.md"), "utf8");
	const m = md.match(/^---\r?\n([\s\S]*?)\r?\n---/);
	check(Boolean(m && new RegExp(`^name:\\s*${name}\\s*$`, "m").test(m[1])), `skills/${name}/SKILL.md frontmatter name must match folder`);
}

const rulesDir = path.join(root, "rules");
for (const file of fs.readdirSync(rulesDir)) {
	if (file === "AGENTS.md" || file === "GEMINI.md") continue;
	const md = fs.readFileSync(path.join(rulesDir, file), "utf8");
	check(/^---\r?\ntrigger:\s*(always_on|model_decision|glob|manual)/m.test(md), `rules/${file} missing valid trigger frontmatter`);
}

const agentsDir = path.join(root, "agents");
if (fs.existsSync(agentsDir)) {
	for (const entry of fs.readdirSync(agentsDir)) {
		if (!entry.endsWith(".md")) continue;
		const base = entry.slice(0, -3);
		const md = fs.readFileSync(path.join(agentsDir, entry), "utf8");
		const m = md.match(/^---\r?\n([\s\S]*?)\r?\n---/);
		check(Boolean(m), `agents/${entry} missing YAML frontmatter`);
		if (m) {
			const fm = m[1];
			check(new RegExp(`^name:\\s*${base}\\s*$`, "m").test(fm), `agents/${entry} frontmatter name must match filename (${base})`);
			check(/^description:\s*\S+/m.test(fm), `agents/${entry} missing non-empty description`);
			const mainMatch = fm.match(/^mainAgent:\s*(.+)$/m);
			if (mainMatch) {
				check(/^(true|false)\s*$/.test(mainMatch[1].trim()), `agents/${entry} mainAgent must be a boolean`);
			}
			const subMatch = fm.match(/^subagent:\s*(.+)$/m);
			if (subMatch) {
				check(/^(true|false)\s*$/.test(subMatch[1].trim()), `agents/${entry} subagent must be a boolean`);
			}
		}
	}
}

for (const built of ["dist/mcp-server.mjs", "dist/ui/run-card.html", "dist/ui/dashboard.html"]) {
	check(fs.existsSync(path.join(root, built)), `Missing built artifact: ${built}`);
}

if (errors.length > 0) {
	console.error("Plugin validation FAILED:\n- " + errors.join("\n- "));
	process.exit(1);
}
console.log("Plugin validation PASSED (0 errors, 0 warnings).");
