import { App, applyDocumentTheme, applyHostStyleVariables } from "@modelcontextprotocol/ext-apps";
import type { RunState } from "../src/types.js";

const root = document.getElementById("app")!;
const app = new App({ name: "pi-partner-card", version: "0.1.0" });

let currentRun: RunState | undefined;
let polling = false;
let timer: number | undefined;

const esc = (s: unknown) =>
	String(s ?? "")
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;");

function applyHostTheme(ctx?: ReturnType<App["getHostContext"]>) {
	if (!ctx) return;
	if (ctx.theme) applyDocumentTheme(ctx.theme);
	if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
}

function render() {
	if (!currentRun) {
		root.innerHTML = `<div class="card"><span class="muted">Waiting for Pi Partner execution...</span></div>`;
		return;
	}
	const r = currentRun;
	const elapsed = r.endedAt
		? `${((Date.parse(r.endedAt) - Date.parse(r.startedAt)) / 1000).toFixed(1)}s`
		: "live";

	root.innerHTML = `
		<div class="card">
			<div class="row between">
				<div class="row">
					<span class="badge ${esc(r.status)}">${esc(r.status.toUpperCase())}</span>
					<strong>Pi Partner</strong>
					<span class="chip">${esc(r.model ?? "default")}</span>
					<span class="chip">thinking: ${esc(r.thinkingLevel ?? "off")}</span>
				</div>
				<span class="muted">${esc(elapsed)} · synced ${r.syncedSteps} step(s)</span>
			</div>
			${r.usage ? `<div class="muted" style="margin-top:4px">Tokens: in ${r.usage.input} · out ${r.usage.output} · cache ${r.usage.cacheRead}</div>` : ""}
			${r.modifiedFiles.length ? `<div style="margin-top:6px">${r.modifiedFiles.map((f) => `<span class="chip">${esc(f)}</span>`).join("")}</div>` : ""}
			${
				r.toolTrace.length
					? `<details style="margin-top:8px" ${r.status === "running" ? "open" : ""}>
						<summary class="muted">Tool calls (${r.toolTrace.length})</summary>
						<div style="margin-top:4px">${r.toolTrace
							.map(
								(t) =>
									`<div class="tool-item"><span class="chip">${esc(t.name)}</span> <span class="badge ${t.status === "error" ? "failed" : t.status === "done" ? "completed" : "running"}">${esc(t.status)}</span> <span class="mono muted">${esc(t.argsPreview)}</span></div>`,
							)
							.join("")}</div>
					</details>`
					: ""
			}
			${r.error ? `<pre style="color:var(--err)">${esc(r.error)}</pre>` : ""}
			${r.outputText ? `<pre>${esc(r.outputText)}</pre>` : ""}
			${
				r.status === "running"
					? `<form id="steer-form" class="row" style="margin-top:8px">
						<input id="steer-input" type="text" placeholder="Steer Pi mid-run..." />
						<button type="submit" class="primary">Steer</button>
						<button type="button" id="abort-btn" class="danger">Abort</button>
					</form>`
					: ""
			}
		</div>
	`;

	const form = document.getElementById("steer-form") as HTMLFormElement | null;
	if (form) {
		form.onsubmit = async (e) => {
			e.preventDefault();
			const input = document.getElementById("steer-input") as HTMLInputElement;
			const msg = input.value.trim();
			if (!msg || !currentRun) return;
			input.value = "";
			await app.callServerTool({
				name: "steer",
				arguments: { conversationId: currentRun.conversationId, message: msg, delivery: "steer" },
			});
		};
		document.getElementById("abort-btn")!.onclick = async () => {
			if (!currentRun) return;
			await app.callServerTool({ name: "abort", arguments: { conversationId: currentRun.conversationId } });
			await pollOnce();
		};
	}
}

async function pollOnce() {
	if (polling || !currentRun) return;
	polling = true;
	try {
		const res = await app.callServerTool({ name: "status", arguments: { runId: currentRun.runId } });
		if (res.structuredContent && "status" in res.structuredContent) {
			currentRun = res.structuredContent as unknown as RunState;
			render();
		}
	} finally {
		polling = false;
		if (currentRun?.status !== "running" && timer !== undefined) {
			clearInterval(timer);
			timer = undefined;
		}
	}
}

app.onhostcontextchanged = applyHostTheme;
app.ontoolresult = (result) => {
	if (result.structuredContent && "runId" in result.structuredContent) {
		currentRun = result.structuredContent as unknown as RunState;
		render();
		if (currentRun.status === "running" && timer === undefined) {
			timer = window.setInterval(pollOnce, 2000);
		}
	}
};

void (async () => {
	render();
	await app.connect();
	applyHostTheme(app.getHostContext());
})();
