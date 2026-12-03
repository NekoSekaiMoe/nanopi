/**
 * Devin / WindsurfAPI operator OAuth.
 *
 * WindsurfAPI's dashboard signs an operator in with Google, GitHub, or a
 * password, but it stores the API_KEY hashed and only returns `hasApiKey`.
 * This flow opens the dashboard for that sign-in, then asks for the dashboard
 * password and reads the effective gateway key from the authenticated settings
 * API. `nanopi auth login --provider devin` saves it without a manual models.json.
 *
 * The dashboard owns the upstream Google/GitHub exchange; nanopi only opens
 * it and saves the operator-issued gateway key through the settings API.
 */

import { getProviderEnvValue } from "../../utils/provider-env.ts";
import type { OAuthAuth, OAuthCredential, ProviderAuthInteraction } from "../types.ts";

const DASHBOARD_TIMEOUT_MS = 30_000;

function getGatewayUrl(): string {
	return (getProviderEnvValue("DEVIN_BASE_URL") || "http://127.0.0.1:3003").replace(/\/+$/, "");
}

async function loginDevin(interaction: ProviderAuthInteraction): Promise<OAuthCredential> {
	const baseUrl = getGatewayUrl();
	interaction.notify({
		type: "auth_url",
		url: `${baseUrl}/dashboard`,
		instructions: "Sign in with Google, GitHub, or a password, then enter the dashboard password here.",
	});

	const password = await interaction.prompt({
		type: "secret",
		message: "Enter the WindsurfAPI dashboard password",
	});
	const response = await fetch(`${baseUrl}/dashboard/api/settings/credentials`, {
		method: "PUT",
		headers: {
			accept: "application/json",
			"content-type": "application/json",
			"x-dashboard-password": password.trim(),
		},
		body: JSON.stringify({}),
		signal: AbortSignal.any([interaction.signal, AbortSignal.timeout(DASHBOARD_TIMEOUT_MS)]),
	});
	if (!response.ok) throw new Error(`WindsurfAPI dashboard auth failed (HTTP ${response.status})`);
	const body: unknown = await response.json();
	const apiKey =
		typeof body === "object" && body && "apiKey" in body ? (body as { apiKey?: unknown }).apiKey : undefined;
	if (typeof apiKey !== "string" || !apiKey.trim()) {
		throw new Error("WindsurfAPI did not return the gateway API key; set DEVIN_API_KEY manually");
	}
	return {
		type: "oauth",
		access: apiKey.trim(),
		refresh: "",
		expires: Number.MAX_SAFE_INTEGER,
		env: { DEVIN_BASE_URL: `${baseUrl}/v1` },
	};
}

export const devinOAuth: OAuthAuth = {
	name: "Devin (WindsurfAPI) OAuth",
	loginLabel: "Sign in with WindsurfAPI",
	notice: [
		"Opens the WindsurfAPI dashboard for Google, GitHub, or password sign-in and saves the gateway API key. Set DEVIN_BASE_URL for a remote gateway.",
	],
	login: loginDevin,
	async refresh(credential) {
		return credential;
	},
	async toAuth(credential) {
		return {
			apiKey: credential.access,
			baseUrl: (credential.env?.DEVIN_BASE_URL as string | undefined) || `${getGatewayUrl()}/v1`,
		};
	},
};
