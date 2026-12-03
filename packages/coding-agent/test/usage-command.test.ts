import { strictEqual } from "node:assert";
import { describe, it } from "vitest";
import type { ModelRegistry } from "../src/core/model-registry.ts";
import {
	formatUsageReport,
	runUsageChecks,
	type UsageCheckContext,
} from "../src/modules/builtin-commands/usage-checks.ts";

function context(tokens: Record<string, string | undefined>, responses: Record<string, unknown>): UsageCheckContext {
	const modelRegistry = {
		getProviderAuth: async (provider: string) => {
			const token = tokens[provider];
			return token ? { auth: { apiKey: token } } : undefined;
		},
	} as unknown as ModelRegistry;
	return {
		modelRegistry,
		agentDir: "/nonexistent",
		now: () => Date.parse("2026-12-03T00:00:00Z"),
		fetch: (async (input: string | URL | Request, _init?: RequestInit) => {
			const url = String(input);
			const payload = responses[url];
			if (payload === undefined) throw new Error(`unexpected URL ${url}`);
			return new Response(JSON.stringify(payload), { status: 200 });
		}) as typeof fetch,
	};
}

describe("formatUsageReport", () => {
	it("shows no windows as an explicit error and formats reset times", () => {
		const report = formatUsageReport([
			{ provider: "grok-build", label: "Grok Build", windows: [], error: "not configured" },
			{
				provider: "openai",
				label: "OpenAI",
				windows: [{ label: "5h", usedPercent: 24.6, remainingPercent: 75.4, resetAt: 1796256000 }],
				detail: "plan plus",
			},
		]);
		strictEqual(report.includes("Grok Build: not configured"), true);
		strictEqual(report.includes("OpenAI (plan plus)"), true);
		strictEqual(report.includes("5h: 25% used, resets 2026-12-03T00:00:00.000Z"), true);
	});
});

describe("runUsageChecks", () => {
	it("reads Grok Build, OpenAI, and Anthropic quota endpoints without model requests", async () => {
		const ctx = context(
			{ xai: "xai-token", openai: "openai-token", anthropic: "sk-ant-oat-test" },
			{
				"https://cli-chat-proxy.grok.com/v1/billing?format=credits": {
					config: {
						planName: "supergrok",
						monthlyLimit: 100,
						used: 20,
						onDemandCap: 50,
						onDemandUsed: 10,
						onDemandEnabled: true,
						currentPeriod: { end: "2026-12-04T00:00:00Z" },
					},
				},
				"https://cli-chat-proxy.grok.com/v1/user?include=subscription": {
					subscriptionTier: "supergrok",
				},
				"https://chatgpt.com/backend-api/wham/usage": {
					plan_type: "plus",
					rate_limit: {
						primary_window: { used_percent: 10, reset_after_seconds: 1800 },
						secondary_window: { used_percent: 55, reset_after_seconds: 604800 },
					},
				},
				"https://api.anthropic.com/api/oauth/usage": {
					five_hour: { utilization: 30, resets_at: "2026-12-03T01:00:00Z" },
					seven_day: { utilization: 5, resets_at: "2026-12-10T00:00:00Z" },
				},
			},
		);
		const [grok, openai, anthropic] = await runUsageChecks(ctx);
		strictEqual(grok.windows.length, 2);
		strictEqual(grok.windows[0].usedPercent, 20);
		strictEqual(grok.windows[1].usedPercent, 20);
		strictEqual(grok.windows[0].resetAt, 1796342400);
		strictEqual(grok.detail, "plan supergrok, on-demand enabled");
		strictEqual(openai.windows.length, 2);
		strictEqual(openai.detail, "plan plus");
		strictEqual(anthropic.windows[0].resetAt, 1796259600);
	});

	it("reads Antigravity bucket quotas and treats missing fractions as exhausted", async () => {
		const ctx = context(
			{ antigravity: "google-token" },
			{
				"https://daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist": { project: "demo-project" },
				"https://daily-cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary": {
					groups: [
						{
							displayName: "Gemini Models",
							buckets: [
								{
									bucketId: "gemini-5h",
									window: "5h",
									remainingFraction: 0.4,
									resetTime: "2026-12-03T05:00:00Z",
								},
								{ bucketId: "gemini-weekly", window: "weekly", resetTime: "2026-12-10T00:00:00Z" },
							],
						},
					],
				},
			},
		);
		const results = await runUsageChecks(ctx);
		const antigravity = results.find((result) => result.provider === "antigravity")!;
		strictEqual(antigravity.windows.length, 2);
		strictEqual(antigravity.windows[0].usedPercent, 60);
		strictEqual(antigravity.windows[1].usedPercent, 100);
	});

	it("reads Devin CLI consumed percentages from the quota endpoint", async () => {
		const ctx = context(
			{ devin: "windsurf-token" },
			{
				"https://app.devin.ai/api/users/current-membership": { org: { org_id: "org-demo" } },
				"https://app.devin.ai/api/org-demo/billing/quota/usage": {
					daily_percentage: 25,
					weekly_percentage: 60,
					daily_reset_at: "2026-12-04T00:00:00Z",
					weekly_reset_at: "2026-12-10T00:00:00Z",
				},
				"https://app.devin.ai/api/org-demo/billing/status": { plan_slug: "devin-pro" },
			},
		);
		const results = await runUsageChecks(ctx);
		const devin = results.find((result) => result.provider === "devin")!;
		strictEqual(devin.windows.length, 2);
		strictEqual(devin.windows[0].usedPercent, 25);
		strictEqual(devin.windows[1].usedPercent, 60);
		strictEqual(devin.detail, "plan devin-pro");
	});
});
