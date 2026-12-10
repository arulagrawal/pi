import { join } from "node:path";
import {
	type ApiKeyCredential,
	createProvider,
	openAICompletionsApi,
	type ProviderAuthInteraction,
} from "@earendil-works/pi-ai/compat";
import { type ExtensionAPI, getAgentDir } from "@earendil-works/pi-coding-agent";
import {
	type Account,
	displayName,
	isInsecureBaseUrl,
	literalApiKey,
	loadAccounts,
	normalizeBaseUrl,
	PROVIDER_PREFIX,
	removeAccount,
	replaceModels,
	saveAccounts,
	validateAccountInput,
} from "./accounts.ts";
import { discoverModelIds } from "./discovery.ts";
import { type KnownModels, loadKnownModels, toModelConfigs } from "./models.ts";

const ENTRY_PROVIDER = "cpa";
/**
 * Native api-key login must return one credential, and Pi stores it under the login provider's id.
 * This placeholder is never used for a request: provider "cpa" lists no models and only collects
 * new keys. The real keys stay in cpa-accounts.json, so auth.json keeps a single inert entry.
 */
const ENTRY_PLACEHOLDER_KEY = ENTRY_PROVIDER;

export default function (pi: ExtensionAPI) {
	const storePath = join(getAgentDir(), "cpa-accounts.json");
	let accounts = loadAccounts(storePath);
	let known: KnownModels | undefined;
	const lastError = new Map<string, string>();

	function commit(next: Account[]): void {
		saveAccounts(storePath, next);
		accounts = next;
	}

	function register(account: Account): void {
		if (isInsecureBaseUrl(account.baseUrl)) {
			// Plain http to a non-loopback host would leak the key, so nothing is registered and no request can run.
			pi.unregisterProvider(account.id);
			return;
		}
		const catalog = (known ??= loadKnownModels());
		pi.registerProvider(account.id, {
			name: displayName(account),
			baseUrl: `${account.baseUrl}/v1`,
			apiKey: literalApiKey(account.key),
			api: "openai-completions",
			models: toModelConfigs(account.modelIds, catalog),
			async refreshModels(context) {
				const current = accounts.find((a) => a.id === account.id);
				if (!current) throw new Error(`CPA key ${account.id} is no longer configured.`);
				if (!context.allowNetwork) return toModelConfigs(current.modelIds, catalog);
				try {
					const modelIds = await discoverModelIds(current.baseUrl, current.key, context.signal);
					lastError.delete(current.id);
					commit(replaceModels(accounts, current.id, modelIds));
					return toModelConfigs(modelIds, catalog);
				} catch (error) {
					lastError.set(current.id, error instanceof Error ? error.message : String(error));
					throw error;
				}
			},
		});
	}

	/** Collects one key, validates it against the server, and registers it as its own provider. */
	async function login(interaction: ProviderAuthInteraction): Promise<ApiKeyCredential> {
		const lastUrl = accounts.at(-1)?.baseUrl;
		const urlInput = await interaction.prompt({
			type: "text",
			message: "CPA URL",
			placeholder: lastUrl ?? "https://cpa.example.com",
		});
		const baseUrl = normalizeBaseUrl(urlInput.trim() || lastUrl || "");
		const key = (await interaction.prompt({ type: "secret", message: `API key for ${baseUrl}` })).trim();
		const label = (
			await interaction.prompt({ type: "text", message: "Label (optional, becomes the provider id)" })
		).trim();

		const validated = validateAccountInput(accounts, { baseUrl, key, label, modelIds: [] });
		interaction.notify({ type: "progress", message: `Discovering models at ${validated.baseUrl}...` });
		const modelIds = await discoverModelIds(validated.baseUrl, validated.key, interaction.signal);

		const added: Account = { ...validated, modelIds };
		commit([...accounts, added]);
		register(added);
		interaction.notify({ type: "progress", message: `Added ${added.id}: ${modelIds.length} models.` });
		return { type: "api_key", key: ENTRY_PLACEHOLDER_KEY };
	}

	pi.registerProvider(
		createProvider({
			id: ENTRY_PROVIDER,
			name: "CPA",
			auth: {
				apiKey: {
					name: "CPA (add a key)",
					login,
					async resolve({ credential }) {
						return credential?.key
							? { auth: { apiKey: credential.key }, source: "CPA login" }
							: undefined;
					},
				},
			},
			models: [],
			api: openAICompletionsApi(),
		}),
	);

	for (const account of accounts) register(account);

	pi.registerCommand("cpa-refresh", {
		description: "Re-run model discovery for every CPA key (or one: /cpa-refresh <provider-id>)",
		handler: async (args, ctx) => {
			const target = args.trim();
			const selected = target ? accounts.filter((a) => a.id === target) : accounts;
			if (selected.length === 0) {
				ctx.ui.notify(target ? `No CPA key named ${target}.` : "No CPA keys. Run /login and choose CPA.", "warning");
				return;
			}
			const secure = selected.filter((account) => !isInsecureBaseUrl(account.baseUrl));
			const result = await ctx.modelRegistry.refresh({
				providers: secure.map((account) => account.id),
				signal: ctx.signal,
			});
			const lines = selected.map((account) => {
				const count = accounts.find((a) => a.id === account.id)?.modelIds.length ?? 0;
				if (isInsecureBaseUrl(account.baseUrl)) {
					return `${account.id}: FAILED (insecure (http), key not sent), kept ${count} cached`;
				}
				const error = result.errors.get(account.id);
				if (error) return `${account.id}: FAILED (${error.message}), kept ${count} cached`;
				if (result.aborted) return `${account.id}: FAILED (refresh cancelled), kept ${count} cached`;
				return `${account.id}: ${count} models`;
			});
			ctx.ui.notify(lines.join("\n"), lines.some((l) => l.includes("FAILED")) ? "warning" : "info");
		},
	});

	pi.registerCommand("cpa-status", {
		description: "List CPA keys, their endpoint, and discovered model counts",
		handler: async (_args, ctx) => {
			if (accounts.length === 0) {
				ctx.ui.notify("No CPA keys. Run /login and choose CPA.", "info");
				return;
			}
			const lines = accounts.map((a) => {
				const error = lastError.get(a.id);
				const insecure = isInsecureBaseUrl(a.baseUrl) ? "  insecure (http)" : "";
				return `${a.id}  ${a.baseUrl}${insecure}  key …${a.key.slice(-4)}  ${a.modelIds.length} models${error ? `  last refresh failed: ${error}` : ""}`;
			});
			ctx.ui.notify(lines.join("\n"), "info");
		},
	});

	pi.registerCommand("cpa-remove", {
		description: `Remove a CPA key: /cpa-remove <provider-id> (ids start with ${PROVIDER_PREFIX})`,
		handler: async (args, ctx) => {
			const id = args.trim();
			if (!accounts.some((a) => a.id === id)) {
				ctx.ui.notify(`No CPA key named ${id || "(none given)"}. Run /cpa-status.`, "warning");
				return;
			}
			commit(removeAccount(accounts, id));
			pi.unregisterProvider(id);
			ctx.ui.notify(`Removed ${id}.`, "info");
		},
	});
}
