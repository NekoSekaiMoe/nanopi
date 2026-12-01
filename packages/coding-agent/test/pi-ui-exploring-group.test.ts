import { describe, expect, test } from "vitest";
import type { CustomMessage } from "../src/core/messages.ts";
import type { Theme } from "../src/modes/interactive/theme/theme.ts";
import {
	EXPLORING_MESSAGE_TYPE,
	exploringHeader,
	exploringHistoryRenderer,
	exploringRows,
	isSkillRead,
} from "../src/modules/pi-ui/src/subagent-widget.ts";
import { exploreCallFor, exploringCalls } from "../src/modules/pi-ui/src/tools.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

/** Plain theme: no ANSI wrapping, so the output is the visible text. */
const theme = {
	getFgAnsi: () => "",
	fg: (_color: string, text: string) => text,
	bold: (text: string) => text,
} as unknown as Theme;

describe("pi-ui exploring group", () => {
	test("header reads Exploring while open, Explored once settled", () => {
		expect(stripAnsi(exploringHeader(theme, true))).toBe("• Exploring");
		expect(stripAnsi(exploringHeader(theme, false))).toBe("• Explored");
	});

	test("renders nothing without actions, so no empty group is left behind", () => {
		expect(exploringRows([], theme, 80)).toEqual([]);
	});

	test("groups consecutive reads and mirrors Codex's action vocabulary", () => {
		const rows = exploringRows(
			[
				exploreCallFor("read", "AGENTS.md"),
				exploreCallFor("read", "README.md"),
				exploreCallFor("grep", "spawnJob in src"),
				exploreCallFor("ls", "packages"),
			],
			theme,
			80,
		).map(stripAnsi);
		expect(rows).toEqual([
			"• Exploring",
			"  └ Read AGENTS.md, README.md",
			"    Search spawnJob in src",
			"    List packages",
		]);
	});

	test("a subagent contributes the tool calls its child made", () => {
		const calls = exploringCalls(
			{
				content: [],
				details: {
					results: [
						{
							messages: [
								{
									content: [
										{ type: "toolCall", name: "read", arguments: { path: "src/index.ts" } },
										{ type: "toolCall", name: "grep", arguments: { pattern: "spawn" } },
									],
								},
							],
						},
					],
				},
			} as never,
			false,
		);
		expect(calls).toEqual([
			{ action: "Read", detail: "src/index.ts" },
			{ action: "Search", detail: "spawn" },
		]);
	});

	test("isSkillRead matches SKILL.md on both path spellings", () => {
		// Regression for #931: skill loads must not leave a Read row in the transcript.
		expect(isSkillRead({ path: "/home/user/.agents/skills/review-it/SKILL.md" })).toBe(true);
		expect(isSkillRead({ file_path: "C:\\agents\\skills\\review-it\\SKILL.md" })).toBe(true);
		expect(isSkillRead({ path: "/home/user/.agents/skills/review-it/skill.md.bak" })).toBe(false);
	});

	test("history rows render as flat rows, not the labeled [pi-ui-exploring] panel", () => {
		const row = stripAnsi(exploringRows([exploreCallFor("read", "AGENTS.md")], theme, 80)[1] ?? "");
		const message: CustomMessage = {
			role: "custom",
			customType: EXPLORING_MESSAGE_TYPE,
			content: row,
			display: true,
			timestamp: 0,
		};
		const component = exploringHistoryRenderer(message, { expanded: false, outputPad: 1 }, theme);
		const lines = (component?.render(60) ?? []).map((line) => stripAnsi(line).trimEnd());
		// One flat row at the transcript's outputPad: no box, no `[pi-ui-exploring]`
		// label, no extra blank line around it.
		expect(lines).toEqual([` ${row}`]);
	});
});
