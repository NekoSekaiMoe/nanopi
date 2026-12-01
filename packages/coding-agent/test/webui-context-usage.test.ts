import { describe, expect, test } from "vitest";
import { contextUsageOf } from "../src/modes/webui/webui-server.ts";

function usage(input: number, cacheRead = 0) {
	return {
		input,
		output: 100,
		cacheRead,
		cacheWrite: 0,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.01 },
	};
}

function sessionFixture() {
	const messages = [
		{
			role: "system",
			content: "system preamble",
			sections: {
				rules: "<rules>be brief</rules>",
				project_context: "<project_context>project rules</project_context>",
			},
			timestamp: 1,
		},
		{ role: "user", content: [{ type: "text", text: "hello" }], timestamp: 2 },
		{
			role: "assistant",
			content: [{ type: "text", text: "hi" }],
			usage: usage(2000, 500),
			stopReason: "stop",
			timestamp: 3,
		},
	];
	return {
		getContextUsage: () => ({ tokens: 3000, contextWindow: 10000, percent: 30 }),
		getActiveToolNames: () => [],
		settingsManager: {
			getCompactionSettings: () => ({
				enabled: true,
				reserveTokens: 2000,
				keepRecentTokens: 0,
				growthGateTokens: 0,
			}),
		},
		model: { contextWindow: 10000 },
		messageTypes: new Map(),
		sessionManager: { buildSessionProjection: () => ({ messages }) },
	};
}

// Issue #939: the webui context meter must print the rows the TUI /context dialog does.
describe("contextUsageOf", () => {
	test("emits TUI dialog rows and named prompt sections", () => {
		const result = contextUsageOf(sessionFixture() as never);
		expect(result?.tokens).toBe(3000);
		expect(result?.message_count).toBe(3);
		expect(result?.compact_threshold).toBe(8000);
		expect(result?.provider_input).toBe(2500);
		const labels = result?.breakdown?.map((segment) => segment.label);
		expect(labels).toContain("工作区规则");
		expect(labels).toContain("记忆");
		expect(labels).toContain("对话");
		expect(labels).toContain("输出预留");
		expect(labels).toContain("剩余空间");
	});
});
