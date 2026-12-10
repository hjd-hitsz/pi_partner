import fs from "node:fs";
import path from "node:path";
import * as esbuild from "esbuild";

const root = path.resolve(import.meta.dirname, "..");
const pluginManifest = JSON.parse(fs.readFileSync(path.join(root, "plugin.json"), "utf8"));
const pluginVersion = typeof pluginManifest.version === "string" ? pluginManifest.version : "0.0.0";

fs.mkdirSync(path.join(root, "dist", "ui"), { recursive: true });

await esbuild.build({
	entryPoints: [path.join(root, "src", "server.ts")],
	outfile: path.join(root, "dist", "mcp-server.mjs"),
	bundle: true,
	platform: "node",
	target: "node22",
	format: "esm",
	packages: "external",
	banner: { js: "#!/usr/bin/env node" },
});

fs.chmodSync(path.join(root, "dist", "mcp-server.mjs"), 0o755);

const cssResult = await esbuild.build({
	entryPoints: [path.join(root, "ui", "styles", "index.css")],
	bundle: true,
	minify: true,
	write: false,
});
const sharedCss = cssResult.outputFiles[0].text;

async function buildUi(entry, title, outFile, bodyClass) {
	const result = await esbuild.build({
		entryPoints: [path.join(root, "ui", entry)],
		bundle: true,
		write: false,
		platform: "browser",
		target: "es2022",
		format: "iife",
		charset: "utf8",
		minify: true,
		define: {
			__PI_PARTNER_VERSION__: JSON.stringify(pluginVersion),
		},
	});
	const js = result.outputFiles[0].text;
	const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${title}</title>
<style>${sharedCss}</style>
</head>
<body class="${bodyClass}">
<div id="app"></div>
<script>${js}</script>
</body>
</html>`;
	fs.writeFileSync(path.join(root, "dist", "ui", outFile), html, "utf8");
}

await buildUi("run-card.ts", "Pi Partner Run", "run-card.html", "page-card");
await buildUi("dashboard.ts", "Pi Partner", "dashboard.html", "page-dashboard");
console.log("Built dist/mcp-server.mjs, dist/ui/run-card.html, dist/ui/dashboard.html");
