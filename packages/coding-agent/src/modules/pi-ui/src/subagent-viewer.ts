/**
 * Read-only viewer for subagent jobs.
 *
 * Codex's Agent command center is the model: two panes in one overlay, a task
 * list on the left and a detail pane on the right, with Enter opening the
 * selected task's full transcript. The live widget under the editor answers
 * "work is happening"; this overlay answers "what happened, exactly" without
 * touching the transcript or the composer.
 *
 * The component is pure: it takes a theme and callbacks, not a module context.
 * The host owns focus and dispatch; tests render the same lines without a
 * terminal. Every snapshot is read at open time — there is no stream to follow.
 */

import { matchesKey, truncateToWidth, visibleWidth } from "@nanopi/pi-tui";
import type { Component, TuiMouseEvent, TuiMouseEventResult } from "@nanopi/pi-tui";
import type { Theme, ThemeColor } from "@nanopi/pi-coding-agent";
import { type SubagentViewEntry, SUBAGENT_VIEW_CHANNEL } from "../../shared-channels.ts";

const HEADER_ROWS = 5;
const FOOTER_ROWS = 2;

const ANSI_PATTERN = /\x1b\[[0-?]*[ -/]*[@-~]/g;

function stripAnsi(text: string): string {
	return text.replace(ANSI_PATTERN, "");
}

function pad(text: string, width: number): string {
	const size = visibleWidth(text);
	return size >= width ? text : `${text}${" ".repeat(width - size)}`;
}

/** Parse a channel value as a view snapshot. Anything else renders the empty state. */
export function viewEntries(value: unknown): readonly SubagentViewEntry[] {
	if (!SUBAGENT_VIEW_CHANNEL.is(value)) return [];
	return value.jobs;
}

/** Colour for a job status. Pure, so tests and the renderer agree. */
export function statusColor(status: string): ThemeColor {
	if (status === "completed") return "success";
	if (["failed", "killed", "timeout", "blocked", "interrupted"].includes(status)) return "error";
	if (status === "running") return "accent";
	return "muted";
}

export interface SubagentViewerOptions {
	theme: Theme;
	/** Re-render after the selection changes. The host's requestRender is enough. */
	invalidate?: () => void;
	/** Called when Esc is pressed. */
	onClose: () => void;
	/** Called when Enter confirms the selected job. */
	onOpen?: (job: SubagentViewEntry) => void;
}

function divide(width: number): [number, number] {
	const usable = Math.max(2, width);
	const left = Math.max(16, Math.min(48, Math.floor((usable - 1) * 0.42)));
	return [left, Math.max(1, usable - left - 1)];
}

export class SubagentViewerComponent implements Component {
	private readonly theme: Theme;
	private readonly jobs: readonly SubagentViewEntry[];
	private readonly onClose: () => void;
	private readonly onOpen?: (job: SubagentViewEntry) => void;
	private readonly repaint?: () => void;
	private selectedIndex = 0;
	private height = 24;

	constructor(jobs: readonly SubagentViewEntry[], options: SubagentViewerOptions) {
		this.jobs = jobs;
		this.theme = options.theme;
		this.onClose = options.onClose;
		this.onOpen = options.onOpen;
		this.repaint = options.invalidate;
		// The newest job is what the user just saw in the live block.
		if (jobs.length > 1) this.selectedIndex = jobs.length - 1;
	}

	invalidate(): void {
		// No cache: render() reads the theme and selection on every pass.
	}

	/** Index currently selected; exposed for tests and the host. */
	get selected(): number {
		return this.selectedIndex;
	}

	/** Job currently selected; exposed for tests and the host. */
	get selectedJob(): SubagentViewEntry | undefined {
		return this.jobs[this.selectedIndex];
	}

	handleInput(data: string): void {
		if (matchesKey(data, "escape")) {
			this.onClose();
			return;
		}
		if (matchesKey(data, "enter")) {
			const job = this.selectedJob;
			if (job) this.onOpen?.(job);
			return;
		}
		if (matchesKey(data, "up")) {
			this.move(-1);
			return;
		}
		if (matchesKey(data, "down")) {
			this.move(1);
			return;
		}
		if (matchesKey(data, "pageUp")) {
			this.move(-Math.max(1, this.bodyRows()));
			return;
		}
		if (matchesKey(data, "pageDown")) {
			this.move(Math.max(1, this.bodyRows()));
		}
	}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		if (event.type === "wheel") {
			this.move(event.wheelDelta && event.wheelDelta < 0 ? -1 : 1);
			return { handled: true };
		}
		if (event.type === "click" && event.y >= HEADER_ROWS && event.y - HEADER_ROWS < this.jobs.length) {
			this.select(event.y - HEADER_ROWS);
			return { handled: true };
		}
		return undefined;
	}

	private move(direction: number): void {
		if (this.jobs.length === 0) return;
		this.select(Math.max(0, Math.min(this.jobs.length - 1, this.selectedIndex + direction)));
	}

	private select(index: number): void {
		const next = Math.max(0, Math.min(index, this.jobs.length - 1));
		if (next === this.selectedIndex) return;
		this.selectedIndex = next;
		this.repaint?.();
	}

	/** Set the viewport height so short terminals scroll instead of overflowing. */
	setHeight(rows: number): void {
		this.height = Math.max(HEADER_ROWS + FOOTER_ROWS + 1, Math.floor(rows));
	}

	private bodyRows(): number {
		return Math.max(3, this.height - HEADER_ROWS - FOOTER_ROWS);
	}

	render(width: number): string[] {
		const total = Math.max(1, width);
		const rule = this.theme.fg("border", "─".repeat(Math.max(1, total - 2)));
		const lines = [
			rule,
			this.row(` ${this.theme.bold(this.theme.fg("toolTitle", "Agent command center"))}`, total),
			this.row(` ${this.theme.fg("dim", "↑/↓ select · enter open · esc close")}`, total),
			this.row(` ${this.theme.fg("dim", "Tasks")}`, total),
			rule,
		];

		if (this.jobs.length === 0) {
			lines.push(this.row(` ${this.theme.fg("muted", "No subagents in this session.")}`, total), rule);
			return lines;
		}

		const bodyRows = this.bodyRows();
		const scrollTop = Math.max(0, Math.min(this.selectedIndex - bodyRows + 1, this.jobs.length - bodyRows));
		const page = this.jobs.slice(scrollTop, scrollTop + bodyRows);
		const [listWidth, detailWidth] = divide(total);
		const list = page.map((job, offset) => this.jobRow(job, scrollTop + offset, listWidth));
		while (list.length < bodyRows) list.push(" ".repeat(listWidth));
		const detail = detailLines(this.jobs[this.selectedIndex]!, this.theme, detailWidth, bodyRows);

		for (let index = 0; index < bodyRows; index++) {
			lines.push(this.row(` ${list[index]!}${" ".repeat(Math.max(1, total - 1 - listWidth - detailWidth))}${detail[index] ?? ""}`, total));
		}
		lines.push(rule, this.row(` ${this.theme.fg("dim", `${this.selectedIndex + 1}/${this.jobs.length} jobs`)}`, total), rule);
		return lines;
	}

	private jobRow(job: SubagentViewEntry, index: number, width: number): string {
		const selected = index === this.selectedIndex;
		const cursor = selected ? this.theme.fg("accent", "›") : " ";
		const status = this.theme.fg(statusColor(job.status), job.status.slice(0, 12));
		const elapsed = pad(job.elapsed, 5);
		const summaryWidth = Math.max(1, width - 27);
		const summary = truncateToWidth(job.scope || job.id, summaryWidth, "…");
		const line = `${cursor} ${pad(job.id, 6)} ${elapsed} ${pad(status, 12)} ${pad(summary, summaryWidth)}`;
		return truncateToWidth(selected ? this.theme.bg("selectedBg", pad(line, width)) : pad(line, width), width, "…");
	}

	private row(text: string, width: number): string {
		return pad(truncateToWidth(text, width, "…"), width);
	}
}

/** Right-hand pane: the selected job's status, brief and latest report. */
export function detailLines(
	job: SubagentViewEntry,
	theme: Theme,
	width: number,
	rows: number,
): string[] {
	const lines: string[] = [];
	const push = (text: string, color: ThemeColor): void => {
		for (const chunk of wrapPlain(text, Math.max(1, width))) {
			lines.push(pad(theme.fg(color, chunk), width));
		}
	};
	push(job.scope || job.id, "toolTitle");
	push(`${job.status} · ${job.elapsed} · ${job.id}`, statusColor(job.status));
	lines.push("");
	push("Prompt", "dim");
	push(job.scope || "(unnamed)", "toolOutput");
	lines.push("");
	const hasReport = job.report.trim().length > 0;
	push(hasReport ? "Last message" : "Activity", "dim");
	push(hasReport ? job.report : `${job.detail}\n(no report yet; still running or no output)`, "toolOutput");
	return lines.slice(0, Math.max(1, rows));
}

/** Wrap plain text into visible-width chunks, preferring a word boundary. */
function wrapPlain(text: string, width: number): string[] {
	const chunks: string[] = [];
	for (const line of text.split("\n")) {
		if (visibleWidth(line) <= width) {
			chunks.push(line);
			continue;
		}
		let rest = line;
		while (visibleWidth(rest) > width) {
			let cut = 0;
			let size = 0;
			for (const char of rest) {
				const next = size + visibleWidth(char);
				if (next > width) break;
				size = next;
				cut += char.length;
			}
			if (cut === 0) cut = rest.charAt(0).length;
			const head = rest.slice(0, cut);
			const boundary = head.lastIndexOf(" ");
			const take = boundary > Math.floor(width / 2) ? boundary : cut;
			chunks.push(rest.slice(0, take));
			rest = rest.slice(take).trimStart();
		}
		chunks.push(rest);
	}
	return chunks;
}

/** Full-screen read-only report for one job, drawn as a chat-like transcript. */
export class SubagentReportComponent implements Component {
	private readonly job: SubagentViewEntry;
	private readonly theme: Theme;
	private readonly onClose: () => void;
	private scrollTop = 0;
	private height = 24;

	constructor(job: SubagentViewEntry, theme: Theme, onClose: () => void) {
		this.job = job;
		this.theme = theme;
		this.onClose = onClose;
	}

	invalidate(): void {
		// No cache.
	}

	setHeight(rows: number): void {
		this.height = Math.max(8, Math.floor(rows));
	}

	handleInput(data: string): void {
		if (matchesKey(data, "escape")) this.onClose();
		else if (matchesKey(data, "up") || matchesKey(data, "pageUp")) this.scrollTop = Math.max(0, this.scrollTop - 1);
		else if (matchesKey(data, "down") || matchesKey(data, "pageDown")) this.scrollTop += 1;
		else if (matchesKey(data, "home")) this.scrollTop = 0;
	}

	render(width: number): string[] {
		const inner = Math.max(1, width - 2);
		const rule = this.theme.fg("border", "─".repeat(inner));
		const heading = `${this.job.id} · ${this.job.status} · ${this.job.elapsed}`;
		const lines = [
			rule,
			this.pad(` ${this.theme.bold(this.theme.fg("toolTitle", heading))}`, inner),
			this.pad(` ${this.theme.fg("dim", this.job.scope)}`, inner),
			this.pad(` ${this.theme.fg(statusColor(this.job.status), this.job.status)}`, inner),
			rule,
		];
		const body = transcriptLines(this.job, this.theme, inner);
		const rows = Math.max(1, this.height - HEADER_ROWS - FOOTER_ROWS);
		this.scrollTop = Math.min(this.scrollTop, Math.max(0, body.length - rows));
		for (const line of body.slice(this.scrollTop, this.scrollTop + rows)) {
			lines.push(this.pad(` ${line}`, inner));
		}
		lines.push(rule, this.pad(` ${this.theme.fg("dim", "↑/↓ scroll · esc back")}`, inner), rule);
		return lines;
	}

	private pad(text: string, width: number): string {
		return pad(truncateToWidth(text, width, "…"), width);
	}
}

/** A report laid out as user prompt, assistant reply and metadata rows. */
function transcriptLines(job: SubagentViewEntry, theme: Theme, width: number): string[] {
	const lines: string[] = [];
	const push = (text: string, color: ThemeColor): void => {
		for (const chunk of wrapPlain(stripAnsi(text), Math.max(1, width - 6))) {
			lines.push(theme.fg(color, chunk));
		}
	};
	push("User", "accent");
	push(job.scope || "(unnamed)", "toolOutput");
	lines.push("");
	push("Assistant", "success");
	const report = job.report.trim()
		? job.report
		: `${job.detail}\n(no report yet; still running or no output)`;
	push(report, "toolOutput");
	lines.push("");
	push(`Status: ${job.status} · ${job.elapsed}`, "dim");
	push(job.detail, "dim");
	return lines;
}

/**
 * Bridge between raw terminal input and the read-only viewer.
 *
 * The editor owns Down when it has text, so the bridge consumes Down only when
 * the editor is empty. It captures the latest view snapshot through a channel
 * transform, then opens an overlay component owned by the host, which gives
 * Esc and navigation keys to the viewer until `done` closes it.
 */
export interface SubagentViewerBridge {
	onInput(data: string): { consume?: boolean } | undefined;
	open(): void;
	dispose(): void;
}

export interface SubagentViewerBridgeOptions extends SubagentViewerOptions {
	/** Read the current editor text; a non-empty editor keeps Down for the caret. */
	getEditorText(): string;
	/** Open a focused component. The host restores focus to the editor on close. */
	open(factory: (done: (result: void) => void, terminalRows: number) => Component & { dispose?(): void }): void;
	/** Open the selected job's full report after Enter. */
	showReport(job: SubagentViewEntry): void;
	/** Subscribe to view snapshots; returns an unsubscribe function. */
	subscribe(listener: (jobs: readonly SubagentViewEntry[]) => void): () => void;
}

export function createSubagentViewerBridge(options: SubagentViewerBridgeOptions): SubagentViewerBridge {
	let latest: readonly SubagentViewEntry[] = [];
	let open = false;
	const unsubscribe = options.subscribe((jobs) => {
		latest = jobs;
	});

	const show = (): void => {
		if (open) return;
		open = true;
		options.open((done, terminalRows) => {
			const component = new SubagentViewerComponent(latest, {
				theme: options.theme,
				invalidate: () => options.invalidate?.(),
				onClose: () => {
					open = false;
					done();
				},
				onOpen: (job) => {
					open = false;
					done();
					options.showReport(job);
				},
			});
			component.setHeight(terminalRows);
			return component;
		});
	};

	return {
		onInput(data) {
			if (open) return undefined;
			if (!matchesKey(data, "down") || options.getEditorText().length > 0 || latest.length === 0) return undefined;
			show();
			return { consume: true };
		},
		open: show,
		dispose() {
			unsubscribe();
		},
	};
}
