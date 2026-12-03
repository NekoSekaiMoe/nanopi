import { openAICompletionsApi } from "../api/openai-completions.lazy.ts";
import { lazyOAuth } from "../auth/helpers.ts";
import { loadDevinOAuth } from "../auth/oauth/load.ts";
import { createProvider, type Provider } from "../models.ts";
import { DEVIN_MODELS } from "./devin.models.ts";
import { withDevinHeaders } from "./devin-headers.ts";

/**
 * Devin API through a WindsurfAPI-compatible gateway. The dashboard OAuth flow
 * issues the gateway key nanopi sends as `Authorization: Bearer`; there is no
 * separate API-key login. `DEVIN_BASE_URL` points at a remote gateway.
 */
export function devinProvider(): Provider<"openai-completions"> {
	return createProvider<"openai-completions">({
		id: "devin",
		name: "Devin (WindsurfAPI)",
		auth: {
			oauth: lazyOAuth({
				name: "Devin (WindsurfAPI) OAuth",
				loginLabel: "Sign in with WindsurfAPI",
				load: loadDevinOAuth,
			}),
		},
		models: Object.values(DEVIN_MODELS),
		api: { "openai-completions": withDevinHeaders(openAICompletionsApi()) },
	});
}
