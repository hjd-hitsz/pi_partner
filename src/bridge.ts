import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { BridgeContext } from "./types.js";

export function getBridgeDir(): string {
	return process.env.PI_PARTNER_BRIDGE_DIR || path.join(os.homedir(), ".pi-partner", "bridge");
}

export function getDataDir(): string {
	return (
		process.env.PI_PARTNER_DATA_DIR ||
		process.env.PLUGIN_DATA ||
		path.join(os.homedir(), ".pi-partner", "data")
	);
}

export function getHostPiAgentDir(): string {
	return process.env.PI_PARTNER_HOST_PI_DIR || path.join(os.homedir(), ".pi", "agent");
}

export function getAntigravityConfigDir(): string {
	return process.env.PI_PARTNER_AGY_CONFIG_DIR || path.join(os.homedir(), ".gemini", "config");
}

export function getPluginRootDir(): string {
	return path.resolve(
		process.env.PI_PARTNER_PLUGIN_ROOT || process.env.PLUGIN_ROOT || path.resolve(import.meta.dirname, ".."),
	);
}

export function readBridgeContext(conversationId?: string): BridgeContext | undefined {
	const dir = getBridgeDir();
	const file = conversationId
		? path.join(dir, "conversations", `${conversationId}.json`)
		: path.join(dir, "latest.json");
	if (!fs.existsSync(file)) return undefined;
	return JSON.parse(fs.readFileSync(file, "utf8")) as BridgeContext;
}

export function listBridgeContexts(): BridgeContext[] {
	const convDir = path.join(getBridgeDir(), "conversations");
	if (!fs.existsSync(convDir)) return [];
	return fs
		.readdirSync(convDir)
		.filter((name) => name.endsWith(".json"))
		.map((name) => JSON.parse(fs.readFileSync(path.join(convDir, name), "utf8")) as BridgeContext)
		.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
