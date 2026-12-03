import { describe, expect, it } from "vitest";
import { DEVIN_SESSION_HEADER, withDevinHeaders } from "../src/providers/devin-headers.ts";
import { fauxAssistantMessage } from "../src/providers/faux.ts";
import type { Api, Model, ProviderStreams, StreamOptions } from "../src/types.ts";
import { AssistantMessageEventStream } from "../src/utils/event-stream.ts";
import { normalizeContext } from "../src/utils/transcript.ts";

const model: Model<Api> = {
	id: "swe-2",
	name: "SWE-2 (Devin)",
	api: "openai-completions",
	provider: "devin",
	baseUrl: "http://127.0.0.1:3003/v1",
	reasoning: true,
	input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 200000,
	maxTokens: 64000,
};
const context = normalizeContext({ messages: [{ role: "user", content: "hi", timestamp: 0 }] });

function completedStream(): AssistantMessageEventStream {
	const stream = new AssistantMessageEventStream();
	const message = fauxAssistantMessage("ok");
	stream.push({ type: "start", partial: message });
	stream.push({ type: "done", reason: "stop", message });
	stream.end(message);
	return stream;
}

function recordingStreams(capture: (options: StreamOptions | undefined) => void): ProviderStreams {
	return {
		stream: (_model, _context, options) => {
			capture(options);
			return completedStream();
		},
		streamSimple: (_model, _context, options) => {
			capture(options);
			return completedStream();
		},
	};
}

describe("Devin provider headers", () => {
	// Regression test for https://cnb.cool/shinytale/agent/nanopi/-/issues/988
	it.each(["stream", "streamSimple"] as const)("maps sessionId to %s requests", (method) => {
		let captured: StreamOptions | undefined;
		const streams = withDevinHeaders(
			recordingStreams((options) => {
				captured = options;
			}),
		);

		streams[method](model, context, { sessionId: "conversation-1", cacheRetention: "none" });

		expect(captured?.headers).toEqual({ [DEVIN_SESSION_HEADER]: "conversation-1" });
	});

	it("preserves a case-insensitive caller override", () => {
		let captured: StreamOptions | undefined;
		const streams = withDevinHeaders(
			recordingStreams((options) => {
				captured = options;
			}),
		);

		streams.streamSimple(model, context, { sessionId: "generated", headers: { "X-Session-Id": "caller" } });

		expect(captured?.headers).toEqual({ "X-Session-Id": "caller" });
	});

	it("does not fabricate a session header when sessionId is absent", () => {
		let captured: StreamOptions | undefined;
		const streams = withDevinHeaders(
			recordingStreams((options) => {
				captured = options;
			}),
		);

		streams.streamSimple(model, context, { headers: { "x-custom": "value" } });

		expect(captured?.headers).toEqual({ "x-custom": "value" });
	});
});

describe("Devin provider auth", () => {
	// Regression test for https://cnb.cool/shinytale/agent/nanopi/-/issues/988
	it("does not override the model baseUrl without an explicit gateway URL", async () => {
		const { devinProvider } = await import("../src/providers/devin.ts");
		const auth = devinProvider().auth.apiKey;
		const resolved = await auth?.resolve({
			ctx: { env: async (name) => (name === "DEVIN_API_KEY" ? "key" : undefined), fileExists: async () => false },
			credential: { type: "api_key", key: "stored" },
			signal: new AbortController().signal,
		});
		expect(resolved?.auth.baseUrl).toBeUndefined();
	});

	it("returns a credential or env gateway URL as auth.baseUrl", async () => {
		const { devinProvider } = await import("../src/providers/devin.ts");
		const auth = devinProvider().auth.apiKey;
		const resolved = await auth?.resolve({
			ctx: {
				env: async (name) => (name === "DEVIN_API_KEY" ? "key" : undefined),
				fileExists: async () => false,
			},
			credential: { type: "api_key", key: "stored", env: { DEVIN_BASE_URL: "https://devin.example/v1" } },
			signal: new AbortController().signal,
		});
		expect(resolved?.auth.baseUrl).toBe("https://devin.example/v1");
	});
});
