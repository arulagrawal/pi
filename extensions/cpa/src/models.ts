import { getModels, getProviders, type Model, type Api } from "@earendil-works/pi-ai/compat";
import type { ProviderModelConfig } from "@earendil-works/pi-coding-agent";

const DEFAULT_CONTEXT_WINDOW = 128_000;
const DEFAULT_MAX_TOKENS = 16_384;
const FREE = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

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

/**
 * Builds chat model configs for discovered ids. CPA's /v1/models carries no capability data,
 * so limits and reasoning flags come from Pi's built-in catalog when the id matches.
 */
export function toModelConfigs(ids: readonly string[], known: KnownModels): ProviderModelConfig[] {
	return ids.map((id) => {
		const match = known.get(id.toLowerCase());
		const compat = match?.api === "openai-completions" ? match.compat : undefined;
		return {
			id,
			name: id,
			reasoning: match?.reasoning ?? false,
			input: match ? [...match.input] : ["text"],
			cost: FREE,
			contextWindow: match?.contextWindow ?? DEFAULT_CONTEXT_WINDOW,
			maxTokens: match?.maxTokens ?? DEFAULT_MAX_TOKENS,
			...(match?.thinkingLevelMap ? { thinkingLevelMap: match.thinkingLevelMap } : {}),
			...(compat ? { compat } : {}),
		};
	});
}
