import fs from "node:fs";
import type { DiscoveredAntigravitySkill, DiscoveryResult } from "./antigravity-skills.js";
import type {
	SkillAuditItem,
	SkillDecisionReason,
	SkillsSnapshot,
} from "./types.js";

const BUILTIN_HOST_SKILL_NAMES = new Set([
	"generative_ui",
	"generative-ui",
	"agy-customizations",
	"antigravity-guide",
	"antigravity_guide",
	"migrate-workflows",
	"run-workflow",
]);

interface SignalRule {
	label: string;
	pattern: RegExp;
}

const BALANCED_HOST_SIGNALS: readonly SignalRule[] = [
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
	{ label: "swarm", pattern: /(?:`swarm`|\bswarm\s+tool\b)/i },
];

function safeRealpath(filePath: string): string {
	try {
		return fs.realpathSync(filePath);
	} catch {
		return filePath;
	}
}

function collectMatchedSignals(
	candidate: DiscoveredAntigravitySkill,
	rules: readonly SignalRule[],
): string[] {
	const text = `${candidate.description}\n${candidate.body}`;
	const matched: string[] = [];
	for (const rule of rules) {
		if (rule.pattern.test(text)) {
			matched.push(rule.label);
		}
	}
	return matched;
}

function parseFrontmatterDirective(fm: Record<string, unknown>): "allow" | "exclude" | undefined {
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
	return undefined;
}

function toAuditItem(
	candidate: DiscoveredAntigravitySkill,
	opts: {
		eligible: boolean;
		decisionLayer: 0 | 1 | 2 | 3;
		reason: SkillDecisionReason;
		matchedSignals?: string[];
		shadowedBy?: string;
	},
): SkillAuditItem {
	return {
		name: candidate.name,
		description: candidate.description,
		filePath: candidate.filePath,
		dirPath: candidate.dirPath,
		tier: candidate.tier,
		...(candidate.pluginName ? { pluginName: candidate.pluginName } : {}),
		...(candidate.pluginHasMcp !== undefined ? { pluginHasMcp: candidate.pluginHasMcp } : {}),
		eligible: opts.eligible,
		decisionLayer: opts.decisionLayer,
		reason: opts.reason,
		matchedSignals: opts.matchedSignals ?? [],
		...(opts.shadowedBy ? { shadowedBy: opts.shadowedBy } : {}),
	};
}

function evaluateCandidate(candidate: DiscoveredAntigravitySkill): SkillAuditItem {
	const balancedSignals = collectMatchedSignals(candidate, BALANCED_HOST_SIGNALS);

	// Layer 0: Explicit Frontmatter Directives
	const fmDirective = parseFrontmatterDirective(candidate.frontmatter);
	if (fmDirective === "exclude") {
		return toAuditItem(candidate, {
			eligible: false,
			decisionLayer: 0,
			reason: "frontmatter-exclude",
			matchedSignals: balancedSignals,
		});
	}
	if (fmDirective === "allow") {
		return toAuditItem(candidate, {
			eligible: true,
			decisionLayer: 0,
			reason: "frontmatter-allow",
			matchedSignals: balancedSignals,
		});
	}

	// Layer 1: Structural Hard Blocks
	if (candidate.isSelfPlugin) {
		return toAuditItem(candidate, {
			eligible: false,
			decisionLayer: 1,
			reason: "self-plugin",
			matchedSignals: balancedSignals,
		});
	}
	if (BUILTIN_HOST_SKILL_NAMES.has(candidate.name.toLowerCase())) {
		return toAuditItem(candidate, {
			eligible: false,
			decisionLayer: 1,
			reason: "builtin-host-skill",
			matchedSignals: balancedSignals,
		});
	}
	if (candidate.pluginName && candidate.pluginHasMcp) {
		return toAuditItem(candidate, {
			eligible: false,
			decisionLayer: 1,
			reason: "plugin-requires-mcp",
			matchedSignals: balancedSignals,
		});
	}

	// Layer 2: Static Host-Tool / Planner-Only Signal Audit
	if (balancedSignals.length > 0) {
		return toAuditItem(candidate, {
			eligible: false,
			decisionLayer: 2,
			reason: "host-tool-dependency",
			matchedSignals: balancedSignals,
		});
	}

	// Passive auto-invocation opt-out (reached only after passing Layers 1 & 2, so compatible for explicit /skill:<name>)
	if (candidate.disableModelInvocation) {
		return toAuditItem(candidate, {
			eligible: false,
			decisionLayer: 0,
			reason: "disable-model-invocation",
			matchedSignals: [],
		});
	}

	// Layer 3: Anti-false-positive guarantee & pass (protects generic Antigravity file/shell tool names)
	return toAuditItem(candidate, {
		eligible: true,
		decisionLayer: 3,
		reason: "allowed",
		matchedSignals: [],
	});
}

export function evaluateAntigravitySkills(discovery: DiscoveryResult): SkillsSnapshot {
	const seenRealPaths = new Set<string>();
	const winnerByName = new Map<string, SkillAuditItem>();
	const loaded: SkillAuditItem[] = [];
	const excluded: SkillAuditItem[] = [];

	for (const candidate of discovery.candidates) {
		const real = safeRealpath(candidate.filePath);
		if (seenRealPaths.has(real)) {
			continue;
		}
		seenRealPaths.add(real);

		// Disabled plugin candidates are recorded as excluded and MUST NOT shadow active lower-priority skills.
		if (candidate.pluginName && candidate.pluginEnabled === false) {
			excluded.push(
				toAuditItem(candidate, {
					eligible: false,
					decisionLayer: 1,
					reason: "plugin-disabled",
				}),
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
					shadowedBy: existingWinner.filePath,
				}),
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
		warnings: [...discovery.warnings],
	};
}
