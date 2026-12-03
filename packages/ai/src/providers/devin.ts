import { openAICompletionsApi } from "../api/openai-completions.lazy.ts";
import { envApiKeyAuth, lazyOAuth } from "../auth/helpers.ts";
import { loadDevinOAuth } from "../auth/oauth/load.ts";
import { createProvider, type Provider } from "../models.ts";
import { DEVIN_MODELS } from "./devin.models.ts";
import { withDevinHeaders } from "./devin-headers.ts";

const DEFAULT_BASE_URL = "http://127.0.0.1:3003/v1";

/**
 * Devin API through a WindsurfAPI-compatible gateway. The credential is the
 * gateway's API key (the `API_KEY` a WindsurfAPI operator sets), which callers
 * send as `Authorization: Bearer`. Session tokens are added to the gateway's
 * account pool through its own `/auth/login` endpoint, not through this key.
 *
 * `DEVIN_BASE_URL` (or a stored `env` value) points at a remote gateway.
 */
export function devinProvider(): Provider<"openai-completions"> {
	const auth = envApiKeyAuth("Devin API key (WindsurfAPI API_KEY)", ["DEVIN_API_KEY", "WINDSURFAPI_API_KEY"]);
	return createProvider<"openai-completions">({
		id: "devin",
		name: "Devin (WindsurfAPI)",
		auth: {
			apiKey: {
				...auth,
				login: async (interaction) => {
					const credential = await auth.login?.(interaction);
					if (!credential) throw new Error("Devin API key login was cancelled");
					const baseUrl = (
						await interaction.prompt({
							type: "text",
							message: "Enter the Devin gateway base URL",
							placeholder: DEFAULT_BASE_URL,
						})
					).trim();
					return { ...credential, env: { ...credential.env, DEVIN_BASE_URL: baseUrl || DEFAULT_BASE_URL } };
				},
				resolve: async (input) => {
					const resolved = await auth.resolve(input);
					if (!resolved) return undefined;
					const baseUrl = input.credential?.env?.DEVIN_BASE_URL || (await input.ctx.env("DEVIN_BASE_URL"));
					// Only an explicit override goes into AuthResult.auth.baseUrl: it wins over
					// the model's baseUrl in Models.applyAuth, so leaving it unset keeps a
					// models.json endpoint intact. The generated catalog already defaults to
					// the local WindsurfAPI address.
					return baseUrl ? { ...resolved, auth: { ...resolved.auth, baseUrl } } : resolved;
				},
			},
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
