/** Repository exploration history and the independent live subagent tree. */
import type { MessageRenderer, ModuleApi, ModuleUIContext, Theme, ThemeColor } from "@nanopi/pi-coding-agent";
import { Text, truncateToWidth } from "@nanopi/pi-tui";
import { SUBAGENT_CHANNEL } from "../../shared-channels.ts";
import { subagentProgressRows } from "./subagent-presentation.ts";
import { type ExploreCall, exploreCallFor } from "./tools.ts";

export const EXPLORING_MESSAGE_TYPE = "pi-ui-exploring";

export function exploringHeader(theme: Theme, active: boolean): string {
	const dot = theme.fg((active ? "accent" : "dim") as ThemeColor, "•");
	return `${dot} ${theme.bold(theme.fg("toolTitle", active ? "Exploring" : "Explored"))}`;
}

function groupExploredCalls(calls: readonly ExploreCall[]): ExploreCall[] {
	const grouped: ExploreCall[] = [];
	for (const call of calls) {
		const previous = grouped[grouped.length - 1];
		if (previous && previous.action === "Read" && call.action === "Read") previous.detail = `${previous.detail}, ${call.detail}`;
		else grouped.push({ ...call });
	}
	return grouped;
}

function actionRow(call: ExploreCall, first: boolean, theme: Theme, width: number): string {
	const branch = theme.fg("dim", first ? "  └ " : "    ");
	const body = `${theme.fg("accent", call.action)}${call.detail ? ` ${theme.fg("toolOutput", call.detail)}` : ""}`;
	return truncateToWidth(`${branch}${body}`, Math.max(1, width), "…");
}

export function exploringRows(calls: readonly ExploreCall[], theme: Theme, width: number): string[] {
	if (calls.length === 0) return [];
	return [
		truncateToWidth(exploringHeader(theme, true), Math.max(1, width), "…"),
		...groupExploredCalls(calls).map((call, index) => actionRow(call, index === 0, theme, width)),
	];
}

export const exploringHistoryRenderer: MessageRenderer = (message, options) => {
	const content = typeof message.content === "string"
		? message.content
		: message.content
			.filter((part): part is { type: "text"; text: string } => part.type === "text" && typeof part.text === "string")
			.map((part) => part.text)
			.join("\n");
	return new Text(content, options.outputPad, 0);
};

const skinnedContexts = new WeakSet<object>();

/** Pending jobs stay visible even when the parent turn settles or receives another report. */
export function skinSubagentWidget(ui: ModuleUIContext): void {
	if (skinnedContexts.has(ui)) return;
	skinnedContexts.add(ui);
	ui.channel(SUBAGENT_CHANNEL).transform((content) => ({
		component: (tui, theme) => ({
			invalidate() {},
			render: (width) => subagentProgressRows(content.jobs, theme, width, Math.max(3, Math.floor(tui.terminal.rows / 2))),
		}),
	}));
}

function exploreDetail(name: string, input: Record<string, unknown>): string {
	const first = (value: unknown): string => typeof value === "string" ? value : "";
	if (name === "read" || name === "ls") return first(input.path);
	if (name === "grep" || name === "ffgrep" || name === "find" || name === "fffind") {
		const pattern = first(input.pattern);
		const path = first(input.path);
		return name === "grep" || name === "ffgrep" ? (path ? `${pattern} in ${path}` : pattern) : pattern;
	}
	return "";
}

/** Child tool calls belong to their agent, never to the parent's exploration history. */
export function installExploringBlock(pi: ModuleApi): void {
	pi.on("tool_result", (event, ctx) => {
		const name = event.toolName;
		if (!["ls", "grep", "find", "ffgrep", "fffind"].includes(name) || event.isError) return;
		// Reads already have an inline row; replaying them would land in the next prompt (#931).
		const width = Math.max(1, (process.stdout.columns || 80) - 1);
		const call = exploreCallFor(name, exploreDetail(name, event.input));
		void pi.sendMessage(
			{ customType: EXPLORING_MESSAGE_TYPE, content: actionRow(call, false, ctx.ui.theme, width), display: true },
			{ deliverAs: "nextTurn" },
		);
	});
}
