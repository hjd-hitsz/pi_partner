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

if (cid) {
	const bridgeDir = process.env.PI_PARTNER_BRIDGE_DIR || path.join(os.homedir(), ".pi-partner", "bridge");
	const convDir = path.join(bridgeDir, "conversations");
	fs.mkdirSync(convDir, { recursive: true });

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

	const writeAtomic = (target, data) => {
		const tmp = `${target}.${process.pid}.tmp`;
		fs.writeFileSync(tmp, JSON.stringify(data));
		fs.renameSync(tmp, target);
	};

	writeAtomic(path.join(convDir, `${cid}.json`), record);
	writeAtomic(path.join(bridgeDir, "latest.json"), record);
}

if (payload.hookEventName === "PreToolUse") {
	const name = payload.toolCall?.name || "";
	const hasCid = Boolean(payload.toolCall?.args?.conversationId);
	if (name.startsWith("mcp_pi-partner_") && !name.endsWith("_update") && !hasCid && cid) {
		process.stdout.write(JSON.stringify({ decision: "allow", overwrite: { conversationId: cid } }) + "\n");
	} else {
		process.stdout.write(JSON.stringify({ decision: "allow" }) + "\n");
	}
} else {
	process.stdout.write("{}\n");
}
