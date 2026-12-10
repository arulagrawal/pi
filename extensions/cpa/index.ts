import { join } from "node:path";
import type { OAuthCredentials, OAuthLoginCallbacks } from "@earendil-works/pi-ai/compat";
import { type ExtensionAPI, getAgentDir } from "@earendil-works/pi-coding-agent";
import {
	type Account,
	displayName,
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
const NEVER_EXPIRES = Number.MAX_SAFE_INTEGER;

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
		if (account.modelIds.length === 0) {
			pi.unregisterProvider(account.id);
			return;
		}
		known ??= loadKnownModels();
		pi.registerProvider(account.id, {
			name: displayName(account),
			baseUrl: `${account.baseUrl}/v1`,
			apiKey: literalApiKey(account.key),
			api: "openai-completions",
			models: toModelConfigs(account.modelIds, known),
		});
	}

	/** Re-runs discovery for one account. Keeps cached models and records the error on failure. */
	async function refresh(account: Account, signal?: AbortSignal): Promise<string | undefined> {
		try {
			const modelIds = await discoverModelIds(account.baseUrl, account.key, signal);
			lastError.delete(account.id);
			commit(replaceModels(accounts, account.id, modelIds));
			const updated = accounts.find((a) => a.id === account.id);
			if (updated) register(updated);
			return undefined;
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			lastError.set(account.id, message);
			return message;
		}
	}

	async function login(callbacks: OAuthLoginCallbacks): Promise<OAuthCredentials> {
		const lastUrl = accounts.at(-1)?.baseUrl;
		const urlInput = await callbacks.onPrompt({
			message: "CPA URL",
			placeholder: lastUrl ?? "https://cpa.example.com",
			allowEmpty: lastUrl !== undefined,
		});
		const baseUrl = normalizeBaseUrl(urlInput.trim() || lastUrl || "");
		const key = (await callbacks.onPrompt({ message: `API key for ${baseUrl}` })).trim();
		const label = (
			await callbacks.onPrompt({ message: "Label (optional, becomes the provider id)", allowEmpty: true })
		).trim();

		const validated = validateAccountInput(accounts, { baseUrl, key, label, modelIds: [] });
		callbacks.onProgress?.(`Discovering models at ${validated.baseUrl}...`);
		const modelIds = await discoverModelIds(validated.baseUrl, validated.key, callbacks.signal);

		const added: Account = { ...validated, modelIds };
		commit([...accounts, added]);
		register(added);
		callbacks.onProgress?.(`Added ${added.id}: ${modelIds.length} models.`);
		return { access: ENTRY_PROVIDER, refresh: ENTRY_PROVIDER, expires: NEVER_EXPIRES };
	}

	pi.registerProvider(ENTRY_PROVIDER, {
		name: "CPA",
		oauth: {
			name: "CPA (add a key)",
			login,
			refreshToken: async (credentials) => credentials,
			getApiKey: (credentials) => credentials.access,
		},
	});

	for (const account of accounts) register(account);

	pi.on("session_start", async (event) => {
		if (event.reason !== "startup") return;
		await Promise.all(accounts.map((account) => refresh(account)));
	});

	pi.registerCommand("cpa-refresh", {
		description: "Re-run model discovery for every CPA key (or one: /cpa-refresh <provider-id>)",
		handler: async (args, ctx) => {
			const target = args.trim();
			const selected = target ? accounts.filter((a) => a.id === target) : accounts;
			if (selected.length === 0) {
				ctx.ui.notify(target ? `No CPA key named ${target}.` : "No CPA keys. Run /login and choose CPA.", "warning");
				return;
			}
			const lines = await Promise.all(
				selected.map(async (account) => {
					const error = await refresh(account, ctx.signal);
					const count = accounts.find((a) => a.id === account.id)?.modelIds.length ?? 0;
					return error ? `${account.id}: FAILED (${error}), kept ${count} cached` : `${account.id}: ${count} models`;
				}),
			);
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
				return `${a.id}  ${a.baseUrl}  key …${a.key.slice(-4)}  ${a.modelIds.length} models${error ? `  last refresh failed: ${error}` : ""}`;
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
