import { App, applyDocumentTheme, applyHostStyleVariables } from "@modelcontextprotocol/ext-apps";
import type { RunState, SessionSummary } from "../src/types.js";

interface ModelItem {
	provider: string;
	id: string;
	name: string;
	reasoning: boolean;
}

interface InspectInfo {
	conversationId: string;
	cursor: { lastSyncedStepIndex: number };
	persistedMessageCount: number;
	persistedPreview: Array<{ role: string; summary: string }>;
	pendingDeltaStats: { syncedSteps: number; mappedToolCalls: number; skippedEchoCalls: number; externalNotes: number; syncedArtifacts: number };
	pendingPreview: Array<{ role: string; summary: string }>;
}

const root = document.getElementById("app")!;
const app = new App({ name: "pi-partner-dashboard", version: "0.1.0" });

let sessions: SessionSummary[] = [];
let models: ModelItem[] = [];
let selectedCid: string | undefined;
let activeRun: RunState | undefined;
let inspectData: InspectInfo | undefined;
let tab: "live" | "context" = "live";
let polling = false;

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
	const currentSession = sessions.find((s) => s.conversationId === selectedCid);
	const currentModelKey = activeRun?.model ?? currentSession?.model ?? "";
	const currentThinking = activeRun?.thinkingLevel ?? currentSession?.thinkingLevel ?? "medium";

	root.innerHTML = `
		<div class="card">
			<div class="row between">
				<div class="row">
					<strong>Pi Partner Control Center</strong>
					<select id="session-select">
						${sessions.length ? sessions.map((s) => `<option value="${esc(s.conversationId)}" ${s.conversationId === selectedCid ? "selected" : ""}>${esc(s.conversationId.slice(0, 8))} · ${esc(s.cwd.split("/").pop() || s.cwd)}</option>`).join("") : `<option value="">No sessions yet</option>`}
					</select>
				</div>
				<div class="row">
					<button id="refresh-btn">Refresh</button>
					<button id="compact-btn" ${!selectedCid ? "disabled" : ""}>Compact</button>
					<button id="reset-btn" class="danger" ${!selectedCid ? "disabled" : ""}>Reset</button>
				</div>
			</div>
			<div class="row" style="margin-top:8px">
				<select id="model-select" ${!models.length ? "disabled" : ""}>
					${models.length ? models.map((m) => { const k = `${m.provider}/${m.id}`; return `<option value="${esc(k)}" ${k === currentModelKey ? "selected" : ""}>${esc(k)}</option>`; }).join("") : `<option value="">No models configured</option>`}
				</select>
				<select id="thinking-select">
					${["off", "minimal", "low", "medium", "high", "xhigh"].map((lvl) => `<option value="${lvl}" ${lvl === currentThinking ? "selected" : ""}>thinking: ${lvl}</option>`).join("")}
				</select>
				<button id="apply-model-btn" class="primary" ${!models.length ? "disabled" : ""}>Apply Model</button>
			</div>
		</div>

		<div class="tabs">
			<button id="tab-live" class="tab ${tab === "live" ? "active" : ""}">Live Execution</button>
			<button id="tab-context" class="tab ${tab === "context" ? "active" : ""}">Context Sync</button>
		</div>

		${tab === "live" ? renderLiveTab() : renderContextTab()}
	`;

	document.getElementById("session-select")!.onchange = async (e) => {
		selectedCid = (e.target as HTMLSelectElement).value || undefined;
		await refreshCurrent();
	};
	document.getElementById("refresh-btn")!.onclick = () => refreshAll();
	document.getElementById("tab-live")!.onclick = () => {
		tab = "live";
		render();
	};
	document.getElementById("tab-context")!.onclick = async () => {
		tab = "context";
		await loadInspect();
		render();
	};
	document.getElementById("apply-model-btn")!.onclick = async () => {
		const modelVal = (document.getElementById("model-select") as HTMLSelectElement).value;
		const thinking = (document.getElementById("thinking-select") as HTMLSelectElement).value;
		const [provider, ...rest] = modelVal.split("/");
		const model = rest.join("/");
		if (!provider || !model) return;
		await app.callServerTool({
			name: "models",
			arguments: { action: "set", conversationId: selectedCid, provider, model, thinkingLevel: thinking },
		});
		await refreshAll();
	};
	document.getElementById("compact-btn")!.onclick = async () => {
		if (!selectedCid) return;
		await app.callServerTool({ name: "sessions", arguments: { action: "compact", conversationId: selectedCid } });
		await refreshAll();
	};
	document.getElementById("reset-btn")!.onclick = async () => {
		if (!selectedCid) return;
		await app.callServerTool({ name: "sessions", arguments: { action: "reset", conversationId: selectedCid } });
		activeRun = undefined;
		await refreshAll();
	};

	const steerForm = document.getElementById("dash-steer-form") as HTMLFormElement | null;
	if (steerForm) {
		steerForm.onsubmit = async (e) => {
			e.preventDefault();
			const input = document.getElementById("dash-steer-input") as HTMLInputElement;
			const delivery = (document.getElementById("dash-delivery") as HTMLSelectElement).value;
			const msg = input.value.trim();
			if (!msg || !selectedCid) return;
			input.value = "";
			await app.callServerTool({
				name: "steer",
				arguments: { conversationId: selectedCid, message: msg, delivery },
			});
			await refreshCurrent();
		};
		const abortBtn = document.getElementById("dash-abort-btn");
		if (abortBtn) {
			abortBtn.onclick = async () => {
				await app.callServerTool({ name: "abort", arguments: { conversationId: selectedCid } });
				await refreshCurrent();
			};
		}
	}
}

function renderLiveTab(): string {
	if (!activeRun) {
		return `<div class="card"><span class="muted">No Pi runs recorded for this conversation yet.</span></div>`;
	}
	const r = activeRun;
	return `
		<div class="card">
			<div class="row between">
				<div class="row">
					<span class="badge ${esc(r.status)}">${esc(r.status.toUpperCase())}</span>
					<span class="mono">${esc(r.runId)}</span>
					<span class="chip">${esc(r.model ?? "default")}</span>
				</div>
				<span class="muted">Synced steps: ${r.syncedSteps}</span>
			</div>
			<div class="muted" style="margin-top:6px">Task: ${esc(r.task)}</div>
			${r.modifiedFiles.length ? `<div style="margin-top:6px">${r.modifiedFiles.map((f) => `<span class="chip">${esc(f)}</span>`).join("")}</div>` : ""}
			${r.error ? `<pre style="color:var(--err)">${esc(r.error)}</pre>` : ""}
			${r.outputText ? `<pre>${esc(r.outputText)}</pre>` : ""}
			<form id="dash-steer-form" class="row" style="margin-top:8px">
				<select id="dash-delivery">
					<option value="steer">Steer</option>
					<option value="followUp">Follow-up</option>
				</select>
				<input id="dash-steer-input" type="text" placeholder="Send guidance to Pi session..." />
				<button type="submit" class="primary">Send</button>
				${r.status === "running" ? `<button type="button" id="dash-abort-btn" class="danger">Abort</button>` : ""}
			</form>
		</div>
		${
			r.toolTrace.length
				? `<div class="card"><strong>Tool Trace (${r.toolTrace.length})</strong>${r.toolTrace
						.map(
							(t) =>
								`<div class="tool-item"><span class="chip">${esc(t.name)}</span> <span class="badge ${t.status === "error" ? "failed" : t.status === "done" ? "completed" : "running"}">${esc(t.status)}</span> <span class="mono muted">${esc(t.argsPreview)}</span></div>`,
						)
						.join("")}</div>`
				: ""
		}
	`;
}

function renderContextTab(): string {
	if (!inspectData) {
		return `<div class="card"><span class="muted">Loading synced context...</span></div>`;
	}
	const d = inspectData;
	return `
		<div class="card">
			<div class="row between">
				<strong>Sync Cursor: step ${d.cursor.lastSyncedStepIndex}</strong>
				<span class="muted">Persisted: ${d.persistedMessageCount} · Pending: ${d.pendingPreview.length}</span>
			</div>
			<div class="muted" style="margin-top:4px">Pending stats: steps=${d.pendingDeltaStats.syncedSteps}, mappedTools=${d.pendingDeltaStats.mappedToolCalls}, skippedEcho=${d.pendingDeltaStats.skippedEchoCalls}, artifacts=${d.pendingDeltaStats.syncedArtifacts}</div>
		</div>
		<div class="card">
			<strong>Persisted Pi Messages (tail)</strong>
			${d.persistedPreview.map((m) => `<div class="tool-item"><span class="chip">${esc(m.role)}</span> <span class="mono">${esc(m.summary)}</span></div>`).join("") || `<div class="muted">None yet</div>`}
		</div>
		${
			d.pendingPreview.length
				? `<div class="card"><strong>Pending Delta To Sync</strong>${d.pendingPreview
						.map((m) => `<div class="tool-item"><span class="chip">${esc(m.role)}</span> <span class="mono">${esc(m.summary)}</span></div>`)
						.join("")}</div>`
				: ""
		}
	`;
}

async function loadInspect() {
	const res = await app.callServerTool({ name: "sessions", arguments: { action: "inspect", conversationId: selectedCid } });
	if (res.structuredContent) inspectData = res.structuredContent as unknown as InspectInfo;
}

async function refreshCurrent() {
	if (polling) return;
	polling = true;
	try {
		const res = await app.callServerTool({ name: "status", arguments: { conversationId: selectedCid } });
		activeRun = res.structuredContent && "runId" in res.structuredContent ? (res.structuredContent as unknown as RunState) : undefined;
		if (tab === "context") await loadInspect();
		render();
	} finally {
		polling = false;
	}
}

async function refreshAll() {
	const [sessRes, modRes] = await Promise.all([
		app.callServerTool({ name: "sessions", arguments: { action: "list" } }),
		app.callServerTool({ name: "models", arguments: { action: "list" } }),
	]);
	if (sessRes.structuredContent && "sessions" in sessRes.structuredContent) {
		sessions = sessRes.structuredContent.sessions as SessionSummary[];
		if (!selectedCid && sessions[0]) selectedCid = sessions[0].conversationId;
	}
	if (modRes.structuredContent && "models" in modRes.structuredContent) {
		models = modRes.structuredContent.models as ModelItem[];
	}
	await refreshCurrent();
}

app.onhostcontextchanged = applyHostTheme;
app.ontoolresult = (result) => {
	if (result.structuredContent) {
		if ("sessions" in result.structuredContent) sessions = result.structuredContent.sessions as SessionSummary[];
		if ("active" in result.structuredContent && result.structuredContent.active) {
			activeRun = result.structuredContent.active as RunState;
			selectedCid = activeRun.conversationId;
		}
		render();
	}
};

void (async () => {
	render();
	await app.connect();
	applyHostTheme(app.getHostContext());
	await refreshAll();
	window.setInterval(() => {
		if (activeRun?.status === "running") void refreshCurrent();
	}, 2000);
})();
