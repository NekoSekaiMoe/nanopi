/** Built-in `/usage` command: subscription quota report from read-only endpoints. */

import type { ModuleApi } from "../../core/modules/types.ts";
import { formatUsageReport, runUsageChecks } from "./usage-checks.ts";

export function registerUsage(pi: ModuleApi): void {
	pi.registerCommand("usage", {
		description: "Show subscription quota and reset times for configured providers",
		handler: async (_args, ctx) => {
			const results = await runUsageChecks({
				modelRegistry: ctx.modelRegistry,
				signal: ctx.signal,
				agentDir: ctx.getAgentDir(),
			});
			ctx.ui.notify(formatUsageReport(results), "info");
		},
	});
}
