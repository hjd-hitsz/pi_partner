export function parseModelKey(key: string): { provider: string; model: string } | undefined {
	const idx = key.indexOf("/");
	if (idx <= 0 || idx >= key.length - 1) return undefined;
	return { provider: key.slice(0, idx), model: key.slice(idx + 1) };
}

export function splitModelLabel(modelKey: string | undefined): { provider?: string; name: string } {
	if (!modelKey) return { name: "—" };
	const idx = modelKey.indexOf("/");
	if (idx === -1) return { name: modelKey };
	return { provider: modelKey.slice(0, idx), name: modelKey.slice(idx + 1) };
}

export function workspaceName(cwd?: string): string {
	if (!cwd) return "workspace";
	const parts = cwd.split("/").filter(Boolean);
	return parts.at(-1) || cwd;
}

export function parseModifiedFile(raw: string): { badge?: string; badgeClass?: string; file: string } {
	const m = /^(M|A|D|R|C|U|\?\?|[MADRCU]{2})\s+(.+)$/.exec(raw.trim());
	if (!m) return { file: raw };
	const code = m[1];
	const badgeClass = code.includes("A") || code === "??" ? "add" : code.includes("D") ? "del" : "";
	return { badge: code, badgeClass, file: m[2] };
}
