#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const raw = fs.readFileSync(0, "utf8").trim();
if (!raw) {
	process.stdout.write("{}\n");
	process.exit(0);
}

const payload = JSON.parse(raw);
const cid = payload.conversationId;
const bridgeDir = process.env.PI_PARTNER_BRIDGE_DIR || path.join(os.homedir(), ".pi-partner", "bridge");

function writeAtomic(target, data) {
	fs.mkdirSync(path.dirname(target), { recursive: true });
	const tmp = `${target}.${process.pid}.tmp`;
	fs.writeFileSync(tmp, JSON.stringify(data));
	fs.renameSync(tmp, target);
}

function parsePositiveInt(rawValue, fallback) {
	const parsed = Number.parseInt(rawValue ?? "", 10);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

const EDIT_THRESHOLD = parsePositiveInt(process.env.PI_PARTNER_NUDGE_EDIT_THRESHOLD, 4);
const LOOP_THRESHOLD = parsePositiveInt(process.env.PI_PARTNER_NUDGE_LOOP_THRESHOLD, 2);
const EDIT_TOOLS = new Set([
	"write_file",
	"edit_file",
	"write_to_file",
	"replace_file_content",
	"multi_replace_file_content",
]);

function defaultTurnState() {
	return {
		editCount: 0,
		filesTouched: [],
		hadEditSinceLastCmd: false,
		fixLoops: 0,
		nudgeSent: false,
		delegatedThisTurn: false,
	};
}

function turnStatePath(conversationId) {
	return path.join(bridgeDir, "turn-state", `${conversationId}.json`);
}

function loadTurnState(conversationId) {
	try {
		const content = fs.readFileSync(turnStatePath(conversationId), "utf8");
		const parsed = JSON.parse(content);
		return {
			editCount: typeof parsed.editCount === "number" ? parsed.editCount : 0,
			filesTouched: Array.isArray(parsed.filesTouched)
				? parsed.filesTouched.filter((v) => typeof v === "string")
				: [],
			hadEditSinceLastCmd: Boolean(parsed.hadEditSinceLastCmd),
			fixLoops: typeof parsed.fixLoops === "number" ? parsed.fixLoops : 0,
			nudgeSent: Boolean(parsed.nudgeSent),
			delegatedThisTurn: Boolean(parsed.delegatedThisTurn),
		};
	} catch {
		return defaultTurnState();
	}
}

function saveTurnState(conversationId, state) {
	writeAtomic(turnStatePath(conversationId), state);
}

function isPiExecuteCall(name, args) {
	if (name === "mcp_pi-partner_pi_execute") return true;
	if (name === "call_mcp_tool") {
		const serverName = String(args?.ServerName ?? args?.serverName ?? "");
		const toolName = String(args?.ToolName ?? args?.toolName ?? "");
		return serverName.startsWith("pi-partner_") && toolName === "execute";
	}
	return false;
}

function extractTargetPath(args) {
	return String(
		args?.TargetFile ?? args?.Path ?? args?.path ?? args?.file_path ?? args?.filePath ?? args?.AbsolutePath ?? "",
	).trim();
}

function isInsideDir(filePath, dirPath, cwd) {
	if (!filePath || !dirPath) return false;
	const resolvedDir = path.resolve(dirPath);
	const resolvedFile = path.isAbsolute(filePath)
		? path.resolve(filePath)
		: path.resolve(cwd || process.cwd(), filePath);
	const rel = path.relative(resolvedDir, resolvedFile);
	return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

if (cid) {
	const convDir = path.join(bridgeDir, "conversations");
	const record = {
		conversationId: cid,
		transcriptPath: payload.transcriptPath,
		artifactDirectoryPath: payload.artifactDirectoryPath,
		workspacePaths: payload.workspacePaths || [],
		cwd: payload.cwd || payload.workspacePaths?.[0] || "",
		modelName: payload.modelName,
		lastUserInput: payload.lastUserInput,
		stepIdx: payload.stepIdx,
		updatedAt: new Date().toISOString(),
	};

	writeAtomic(path.join(convDir, `${cid}.json`), record);
	writeAtomic(path.join(bridgeDir, "latest.json"), record);
}

const eventName = payload.hookEventName;

if (eventName === "SessionStart") {
	if (cid) {
		saveTurnState(cid, defaultTurnState());
	}
	process.stdout.write("{}\n");
} else if (eventName === "PreToolUse") {
	const name = payload.toolCall?.name || "";
	const args = payload.toolCall?.args || {};
	if (cid && isPiExecuteCall(name, args)) {
		saveTurnState(cid, {
			...defaultTurnState(),
			delegatedThisTurn: true,
			nudgeSent: true,
		});
	}
	const hasCid = Boolean(args.conversationId);
	if (name.startsWith("mcp_pi-partner_") && !name.endsWith("_update") && !hasCid && cid) {
		process.stdout.write(JSON.stringify({ decision: "allow", overwrite: { conversationId: cid } }) + "\n");
	} else {
		process.stdout.write(JSON.stringify({ decision: "allow" }) + "\n");
	}
} else if (eventName === "PostToolUse") {
	if (cid) {
		const name = payload.toolCall?.name || "";
		const args = payload.toolCall?.args || {};
		if (isPiExecuteCall(name, args)) {
			saveTurnState(cid, {
				...defaultTurnState(),
				delegatedThisTurn: true,
				nudgeSent: true,
			});
		} else if (EDIT_TOOLS.has(name) && !payload.error) {
			const targetPath = extractTargetPath(args);
			const isArtifactWrite = Boolean(
				payload.artifactDirectoryPath &&
					targetPath &&
					isInsideDir(targetPath, payload.artifactDirectoryPath, payload.cwd),
			);
			if (!isArtifactWrite) {
				const state = loadTurnState(cid);
				state.editCount += 1;
				if (targetPath && !state.filesTouched.includes(targetPath)) {
					state.filesTouched.push(targetPath);
				}
				state.hadEditSinceLastCmd = true;
				saveTurnState(cid, state);
			}
		} else if (name === "run_command") {
			const state = loadTurnState(cid);
			if (Boolean(payload.error)) {
				if (state.hadEditSinceLastCmd) {
					state.fixLoops += 1;
					state.hadEditSinceLastCmd = false;
					saveTurnState(cid, state);
				}
			} else if (state.hadEditSinceLastCmd) {
				state.hadEditSinceLastCmd = false;
				saveTurnState(cid, state);
			}
		}
	}
	process.stdout.write("{}\n");
} else if (eventName === "PreInvocation") {
	if (cid && payload.invocationNum === 0) {
		saveTurnState(cid, defaultTurnState());
		process.stdout.write("{}\n");
	} else if (cid && typeof payload.invocationNum === "number" && payload.invocationNum > 0) {
		const state = loadTurnState(cid);
		if (
			!state.nudgeSent &&
			!state.delegatedThisTurn &&
			(state.editCount >= EDIT_THRESHOLD || state.fixLoops >= LOOP_THRESHOLD)
		) {
			state.nudgeSent = true;
			saveTurnState(cid, state);
			const signals = [];
			if (state.editCount >= EDIT_THRESHOLD) {
				const fileCount = state.filesTouched.length;
				signals.push(
					fileCount > 0
						? `${state.editCount} direct edits across ${fileCount} file(s)`
						: `${state.editCount} direct edits`,
				);
			}
			if (state.fixLoops >= LOOP_THRESHOLD) {
				signals.push(`${state.fixLoops} edit-verify-fail loop(s)`);
			}
			const hint = `[Pi Partner Hint] Detected ${signals.join(" and ")} in this turn. If you are just finishing a final quick edit, continue directly. If substantial multi-file implementation, refactoring, or test-fix iteration remains, consider delegating the remaining goal, constraints, and verification command to \`mcp_pi-partner_pi_execute\`.`;
			process.stdout.write(
				JSON.stringify({
					injectSteps: [
						{
							systemMessage: {
								systemMessage: hint,
							},
						},
					],
				}) + "\n",
			);
		} else {
			process.stdout.write("{}\n");
		}
	} else {
		process.stdout.write("{}\n");
	}
} else {
	process.stdout.write("{}\n");
}
