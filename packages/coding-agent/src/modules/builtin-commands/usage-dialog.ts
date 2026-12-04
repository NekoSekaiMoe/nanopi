import { stripVTControlCharacters } from "node:util";
import { clampScrollOffset, pageScrollOffset, Text, truncateToWidth } from "@nanopi/pi-tui";
import type { ModuleUIContext } from "../../core/modules/types.ts";
import { formatKeyText } from "../../modes/interactive/components/keybinding-hints.ts";

/** Show the report while it loads, in the same bottom-docked overlay as /context. */
export async function showUsageDialog(
	ctx: { ui: Pick<ModuleUIContext, "custom">; signal: AbortSignal | undefined },
	load: (signal: AbortSignal) => Promise<string>,
): Promise<void> {
	const hostSignal = ctx.signal;
	if (hostSignal?.aborted) return;

	const controller = new AbortController();
	const signal = hostSignal ? AbortSignal.any([hostSignal, controller.signal]) : controller.signal;
	try {
		await ctx.ui.custom<void>(
			(tui, theme, keybindings, done) => {
				const report = new Text("Checking subscription quotas…", 1, 0);
				const setReport = (text: string) => {
					if (signal.aborted) return;
					report.setText(stripVTControlCharacters(text).replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, ""));
					tui.requestRender();
				};
				// A queued factory can run after its host signal has aborted.
				if (signal.aborted) {
					done();
				} else {
					hostSignal?.addEventListener("abort", () => done(), { once: true, signal: controller.signal });
					void load(signal).then(setReport, (error) => {
						setReport(`Could not check usage: ${error instanceof Error ? error.message : String(error)}`);
					});
				}

				let offset = 0;
				let pageRows = 1;
				let totalRows = 0;
				return {
					invalidate: () => report.invalidate(),
					handleInput(input) {
						if (keybindings.matches(input, "tui.select.cancel")) {
							done();
							return;
						}
						const previous = offset;
						if (keybindings.matches(input, "tui.select.up"))
							offset = clampScrollOffset(offset - 1, totalRows, pageRows);
						else if (keybindings.matches(input, "tui.select.down"))
							offset = clampScrollOffset(offset + 1, totalRows, pageRows);
						else if (keybindings.matches(input, "tui.select.pageUp"))
							offset = pageScrollOffset(offset, totalRows, pageRows, -1);
						else if (keybindings.matches(input, "tui.select.pageDown"))
							offset = pageScrollOffset(offset, totalRows, pageRows, 1);
						if (offset !== previous) tui.requestRender();
					},
					render(width) {
						const rows = Math.max(1, tui.terminal.rows);
						const body = report.render(width);
						const drawRules = rows > 4;
						pageRows = Math.max(1, Math.min(body.length, rows - (drawRules ? 4 : 2)));
						totalRows = body.length;
						offset = clampScrollOffset(offset, totalRows, pageRows);
						const view = body.slice(offset, offset + pageRows);
						const header = theme.fg("accent", theme.bold(truncateToWidth(" Subscription Usage", width)));
						const keys = formatKeyText(keybindings.getKeys("tui.select.cancel").join("/"), { capitalize: true });
						const overflow = offset > 0 || offset + pageRows < totalRows ? " · Scroll for more" : "";
						const hint = theme.fg("dim", truncateToWidth(` ${keys} to close${overflow}`, width));
						const rule = theme.fg("accent", "─".repeat(width));
						return drawRules ? [rule, header, ...view, rule, hint] : [header, ...view, hint].slice(0, rows);
					},
				};
			},
			{ overlay: true, overlayOptions: { anchor: "bottom-center", width: "100%", maxHeight: "100%" } },
		);
	} finally {
		controller.abort();
	}
}
