const svg = (size: number, body: string, className = "") =>
	`<svg class="icon ${className}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

export const icons = {
	brandMark: (size = 20) =>
		`<svg class="brand-svg" width="${size}" height="${size}" viewBox="0 0 32 32" fill="none" aria-hidden="true">
			<rect x="2" y="2" width="28" height="28" rx="8" fill="var(--brand-bg)" stroke="var(--brand-border)" stroke-width="1.25"/>
			<path d="M9.5 11.5H22.5M13.25 11.5V21M18.75 11.5V18.5C18.75 20.1 19.8 21 21.3 21" stroke="var(--brand-fg)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
			<circle cx="22.5" cy="11.5" r="1.8" fill="var(--accent)"/>
		</svg>`,

	refresh: (spinning = false) =>
		svg(
			14,
			`<path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/><path d="M16 16h5v5"/>`,
			spinning ? "is-spinning" : "",
		),

	compact: () =>
		svg(
			14,
			`<polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" y1="10" x2="21" y2="3"/><line x1="3" y1="21" x2="10" y2="14"/>`,
		),

	reset: () =>
		svg(
			14,
			`<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>`,
		),

	check: () => svg(14, `<polyline points="20 6 9 17 4 12"/>`),

	chevronDown: () => svg(13, `<polyline points="6 9 12 15 18 9"/>`, "chevron-icon"),

	chevronRight: () => svg(13, `<polyline points="9 18 15 12 9 6"/>`, "chevron-icon"),

	activity: () => svg(14, `<polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/>`),

	layers: () =>
		svg(
			14,
			`<polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/>`,
		),

	cpu: () =>
		svg(
			14,
			`<rect x="4" y="4" width="16" height="16" rx="2"/><rect x="9" y="9" width="6" height="6"/><path d="M9 1v3M15 1v3M9 20v3M15 20v3M20 9h3M20 14h3M1 9h3M1 14h3"/>`,
		),

	folder: () =>
		svg(14, `<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>`),

	fileDiff: () =>
		svg(
			14,
			`<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><path d="M9 15h6"/><path d="M12 12v6"/>`,
		),

	terminal: () => svg(14, `<polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/>`),

	fileText: () =>
		svg(
			14,
			`<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/>`,
		),

	search: () => svg(14, `<circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>`),

	edit: () =>
		svg(
			14,
			`<path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>`,
		),

	send: () => svg(14, `<line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/>`),

	stop: () => svg(14, `<rect x="6" y="6" width="12" height="12" rx="2"/>`),

	copy: () =>
		svg(
			13,
			`<rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>`,
		),

	alertCircle: () =>
		svg(14, `<circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/>`),

	sparkles: () =>
		svg(
			14,
			`<path d="M12 3l1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9L12 3z"/><path d="M5 19l.9 2.1L8 22l-2.1.9L5 25l-.9-2.1L2 22l2.1-.9L5 19z" transform="translate(0 -3)"/>`,
		),

	clock: () => svg(13, `<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>`),

	playEmblem: () =>
		svg(
			22,
			`<rect x="3" y="3" width="18" height="18" rx="5"/><path d="M9.5 8.5h5M11.2 8.5v7M14.3 8.5v5.3c0 .9.5 1.7 1.3 1.7"/>`,
		),

	download: () =>
		svg(
			14,
			`<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>`,
		),

	externalLink: () =>
		svg(
			13,
			`<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/>`,
		),

	x: () => svg(14, `<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>`),

	star: (filled = false) =>
		svg(
			13,
			`<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"${filled ? ` fill="currentColor"` : ""}/>`,
		),

	sliders: () =>
		svg(
			14,
			`<line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/>`,
		),
	moreHorizontal: () =>
		svg(
			14,
			`<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>`,
		),
	arrowRight: () =>
		svg(
			14,
			`<line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/>`,
		),
	gitBranch: () =>
		svg(
			14,
			`<line x1="6" y1="3" x2="6" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/>`,
		),
	gitMerge: () =>
		svg(
			14,
			`<circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><path d="M6 21V9a9 9 0 0 0 9 9"/>`,
		),
	trash: () =>
		svg(
			13,
			`<polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>`,
		),
	gauge: () =>
		svg(
			14,
			`<path d="m12 14 4-4"/><path d="M3.34 19a10 10 0 1 1 17.32 0"/>`,
		),
};

export function toolIcon(name: string): string {
	const key = name.toLowerCase();
	if (key === "bash" || key.includes("command") || key.includes("exec")) return icons.terminal();
	if (key === "read" || key.includes("view") || key.includes("file")) return icons.fileText();
	if (key === "edit" || key === "write" || key.includes("replace")) return icons.edit();
	if (key === "grep" || key === "find" || key.includes("search")) return icons.search();
	if (key === "ls" || key.includes("dir")) return icons.folder();
	return icons.cpu();
}
