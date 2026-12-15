import { getModels, getProviders, type Model, type Api } from "@earendil-works/pi-ai/compat";
import type { ProviderModelConfig } from "@earendil-works/pi-coding-agent";

const DEFAULT_CONTEXT_WINDOW = 128_000;
const DEFAULT_MAX_TOKENS = 16_384;
const FREE = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
/**
 * CPA pools upstream accounts. Without session affinity and a prompt cache key, turns
 * land on different accounts with separate caches, so the prompt prefix misses and is
 * re-billed. Pin the session and send the key on every provider.
 */
const CPA_COMPAT = {
	sendSessionAffinityHeaders: true,
	sessionAffinityFormat: "openai",
	promptCacheKeyMode: "enabled",
} as const;

export type KnownModels = ReadonlyMap<string, Model<Api>>;

export function loadKnownModels(): KnownModels {
	const known = new Map<string, Model<Api>>();
	for (const provider of getProviders()) {
		for (const model of getModels(provider)) {
			const key = model.id.toLowerCase();
			if (!known.has(key)) known.set(key, model);
		}
	}
	return known;
}

function capabilities(id: string, known: KnownModels) {
	const key = id.toLowerCase();
	const exact = known.get(key);
	if (exact) return exact;
	const bare = key.replace(/^(?:kedaya|kd-\d+)\//, "");
	const revision = /^(deepseek-v\d+(?:\.\d+)?-(?:flash|pro))-(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])$/.exec(bare);
	return known.get(bare) ?? (revision?.[1] ? known.get(revision[1]) : undefined);
}

export function toModelConfigs(ids: readonly string[], known: KnownModels): Extract<ProviderModelConfig, { type?: "chat" }>[] {
	const available = new Set(ids);
	return ids.map((id) => {
		const match = capabilities(id, known);
		const alias = id.replace(/^kd-\d+\//, "kedaya/");
		const compat = {
			...(match?.api === "openai-completions" ? match.compat : undefined),
			...CPA_COMPAT,
		};
		return {
			id,
			name: id,
			...(alias !== id && available.has(alias) ? { rank: 1, label: "Kedaya group" } : {}),
			reasoning: match?.reasoning ?? false,
			input: match ? [...match.input] : ["text"],
			cost: FREE,
			contextWindow: match?.contextWindow ?? DEFAULT_CONTEXT_WINDOW,
			maxTokens: match?.maxTokens ?? DEFAULT_MAX_TOKENS,
			...(match?.thinkingLevelMap ? { thinkingLevelMap: match.thinkingLevelMap } : {}),
			compat,
		};
	});
}
