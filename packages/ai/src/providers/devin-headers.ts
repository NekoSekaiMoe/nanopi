import type { ProviderHeaders, ProviderStreams, StreamOptions } from "../types.ts";

/**
 * WindsurfAPI uses the session header as a stable caller-scope signal. nanopi's
 * session id is turn-stable, so forwarding it keeps sticky routing and the
 * response store pinned to one conversation behind a shared gateway key.
 */
export const DEVIN_SESSION_HEADER = "x-session-id";

function hasHeader(headers: ProviderHeaders | undefined, name: string): boolean {
	const expected = name.toLowerCase();
	return Object.keys(headers ?? {}).some((key) => key.toLowerCase() === expected);
}

/** The Devin headers the caller has not already supplied. */
function missingDevinHeaders<TOptions extends StreamOptions>(options: TOptions | undefined): ProviderHeaders {
	const headers: ProviderHeaders = {};
	if (options?.sessionId && !hasHeader(options.headers, DEVIN_SESSION_HEADER)) {
		headers[DEVIN_SESSION_HEADER] = options.sessionId;
	}
	return headers;
}

function decorate(options: StreamOptions | undefined): StreamOptions | undefined {
	const headers = missingDevinHeaders(options);
	if (Object.keys(headers).length === 0) return options;
	return { ...options, headers: { ...options?.headers, ...headers } };
}

/** Adds WindsurfAPI's session-scope header before dispatching a Devin request. */
export function withDevinHeaders(streams: ProviderStreams): ProviderStreams {
	return {
		...streams,
		stream: (model, context, options) => streams.stream(model, context, decorate(options)),
		streamSimple: (model, context, options) => streams.streamSimple(model, context, decorate(options)),
	};
}
