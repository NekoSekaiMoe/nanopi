import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "@/lib/api";
import { useChat } from "@/lib/use-chat";

// Exercise the hook callbacks with stable state/ref slots. Effects (background
// polling and the mode stream) are unrelated to local turn settlement.
const hooks = vi.hoisted(() => ({
	state: [] as unknown[],
	refs: [] as { current: unknown }[],
	stateIndex: 0,
	refIndex: 0,
}));

vi.mock("react", () => ({
	useState: <T>(initial: T) => {
		const index = hooks.stateIndex++;
		if (!(index in hooks.state)) hooks.state[index] = initial;
		return [hooks.state[index] as T, (next: T | ((previous: T) => T)) => {
			hooks.state[index] = typeof next === "function"
				? (next as (previous: T) => T)(hooks.state[index] as T)
				: next;
		}];
	},
	useRef: <T>(initial: T) => {
		const index = hooks.refIndex++;
		hooks.refs[index] ??= { current: initial };
		return hooks.refs[index];
	},
	useCallback: <T>(callback: T) => callback,
	useEffect: () => {},
}));

vi.mock("@/lib/api", { spy: true });

const stats: api.SessionStats = {
	input: 2000,
	output: 100,
	cache_read: 500,
	cache_write: 0,
	cost: 0.01,
	context_usage: { tokens: 2600, context_window: 10000, percent: 26 },
};

const detail: api.SessionDetail = {
	id: "session-a",
	name: "fixture",
	working_dir: "/workspace",
	created_at: 1,
	updated_at: 2,
	message_count: 2,
	messages: [],
	stats,
};

const done: api.SSEEvent = {
	type: "done",
	session_id: detail.id,
	tokens: null,
	tool_calls: null,
	stats: {
		duration_ms: 1200,
		rounds: 1,
		tool_calls: 0,
		prompt_tokens: 2000,
		completion_tokens: 100,
		cached_tokens: 500,
	},
};

function renderChat() {
	hooks.stateIndex = 0;
	hooks.refIndex = 0;
	return useChat({
		projectHash: "project",
		workingDir: "/workspace",
		provider: "faux/alpha",
		onSessionsChanged: () => {},
	});
}

beforeEach(() => {
	hooks.state = [];
	hooks.refs = [];
	vi.clearAllMocks();
	vi.stubGlobal("window", {
		location: { href: "http://localhost/" },
		history: { replaceState: vi.fn() },
		setTimeout: vi.fn(),
	});
	vi.mocked(api.createSession).mockResolvedValue({
		id: detail.id,
		name: "",
		working_dir: detail.working_dir,
		project_hash: "project",
		created_at: 1,
	});
	vi.mocked(api.getSession).mockResolvedValue(detail);
	vi.mocked(api.getChatActive).mockResolvedValue([]);
	vi.mocked(api.streamChat).mockImplementation(async (_body, onEvent) => onEvent(done));
});

afterEach(() => vi.unstubAllGlobals());

describe("chat usage refresh", () => {
	it("shows context after the first reply without reloading the page", async () => {
		await renderChat().send("hello");
		const chat = renderChat();
		expect(api.getSession).toHaveBeenCalledExactlyOnceWith("project", detail.id);
		expect(chat.stats).toEqual(stats);
		expect(chat.lastCost?.usage.context).toBe(2500);
		expect(chat.messages.at(-1)?.usage).toEqual(chat.lastCost?.usage);
	});

	it("refreshes an existing session after another turn", async () => {
		vi.mocked(api.getSession).mockResolvedValueOnce({ ...detail, stats: { ...stats, context_usage: undefined } });
		await renderChat().loadSession(detail.id);
		expect(renderChat().stats?.context_usage).toBeUndefined();
		await renderChat().send("continue");
		expect(renderChat().stats?.context_usage).toEqual(stats.context_usage);
		expect(api.createSession).not.toHaveBeenCalled();
	});

	it("waits for the stream to close before reading the persisted usage", async () => {
		const settled = Promise.withResolvers<void>();
		const closed = Promise.withResolvers<void>();
		vi.mocked(api.streamChat).mockImplementation(async (_body, onEvent) => {
			onEvent(done);
			settled.resolve();
			await closed.promise;
		});
		const sent = renderChat().send("hello");
		await settled.promise;
		expect(api.getSession).not.toHaveBeenCalled();
		closed.resolve();
		await sent;
		expect(renderChat().stats).toEqual(stats);
	});

	it("refreshes a stopped turn too", async () => {
		vi.mocked(api.streamChat).mockImplementation(async (_body, onEvent) => onEvent({ type: "stopped" }));
		await renderChat().send("hello");
		expect(renderChat().stats).toEqual(stats);
		expect(renderChat().lastCost).toBeNull();
	});

	it("does not let a late refresh populate a new session", async () => {
		const pending = Promise.withResolvers<api.SessionDetail>();
		vi.mocked(api.getSession).mockReturnValue(pending.promise);
		const sent = renderChat().send("hello");
		await vi.waitFor(() => expect(api.getSession).toHaveBeenCalled());
		renderChat().newSession();
		pending.resolve(detail);
		await sent;
		expect(renderChat().sessionId).toBeNull();
		expect(renderChat().stats).toBeUndefined();
	});

	it("does not replace another session with a stale response", async () => {
		const pending = Promise.withResolvers<api.SessionDetail>();
		vi.mocked(api.getSession).mockReturnValueOnce(pending.promise);
		const sent = renderChat().send("hello");
		await vi.waitFor(() => expect(api.getSession).toHaveBeenCalled());
		const otherStats = { ...stats, context_usage: { tokens: 100, context_window: 10000, percent: 1 } };
		vi.mocked(api.getSession).mockResolvedValue({ ...detail, id: "session-b", stats: otherStats });
		await renderChat().loadSession("session-b");
		pending.resolve(detail);
		await sent;
		expect(renderChat().sessionId).toBe("session-b");
		expect(renderChat().stats).toEqual(otherStats);
	});

	it("keeps the last estimate when the usage read fails", async () => {
		await renderChat().loadSession(detail.id);
		vi.mocked(api.getSession).mockRejectedValue(new Error("offline"));
		await renderChat().send("continue");
		expect(renderChat().stats).toEqual(stats);
		expect(renderChat().error).toBeNull();
	});
});
