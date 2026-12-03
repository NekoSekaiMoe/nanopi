import { devinConnectApi } from "../api/devin-connect.lazy.ts";
import { lazyOAuth } from "../auth/helpers.ts";
import { loadDevinOAuth } from "../auth/oauth/load.ts";
import { createProvider, type Provider } from "../models.ts";
import { DEVIN_MODELS } from "./devin.models.ts";

export function devinProvider(): Provider<"devin-connect"> {
	return createProvider<"devin-connect">({
		id: "devin",
		name: "Devin",
		auth: {
			oauth: lazyOAuth({
				name: "Devin",
				loginLabel: "Sign in with Devin",
				isSubscription: true,
				load: loadDevinOAuth,
			}),
		},
		models: Object.values(DEVIN_MODELS),
		api: devinConnectApi(),
	});
}
