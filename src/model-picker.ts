import {
	compareVersionTuples,
	parseModelVersionIdentity,
	pruneLegacyModels,
	type FilterableModel,
} from "./model-catalog-filter.ts";

export interface PickerModelRef extends FilterableModel {
	readonly reasoning?: boolean;
}

export interface ProviderMeta {
	readonly providerId: string;
	readonly displayName: string;
	readonly aliases: readonly string[];
	readonly order: number;
}

export interface ProviderGroup<T extends PickerModelRef> {
	readonly providerId: string;
	readonly displayName: string;
	readonly aliases: readonly string[];
	readonly models: readonly T[];
	readonly totalCount: number;
	readonly hasActiveModel: boolean;
}

export type PickerView =
	| { readonly level: "providers"; readonly query: string; readonly selectedIndex: number }
	| {
			readonly level: "models";
			readonly providerId: string;
			readonly query: string;
			readonly selectedIndex: number;
	  };

export type ModelCommandIntent<T extends PickerModelRef> =
	| { readonly kind: "select"; readonly model: T }
	| { readonly kind: "open"; readonly initialView: PickerView; readonly showAll: boolean };

const KNOWN_PROVIDERS: readonly ProviderMeta[] = [
	{
		providerId: "claude-bridge",
		displayName: "Claude",
		aliases: ["claude", "anthropic", "claude-bridge"],
		order: 0,
	},
	{
		providerId: "antigravity",
		displayName: "Antigravity",
		aliases: ["antigravity", "agy", "gemini", "google"],
		order: 1,
	},
	{
		providerId: "openai-codex",
		displayName: "Codex",
		aliases: ["codex", "openai", "gpt", "openai-codex"],
		order: 2,
	},
	{
		providerId: "cpa-deepseek",
		displayName: "DeepSeek",
		aliases: ["deepseek", "cpa-deepseek"],
		order: 3,
	},
	{
		providerId: "cpa-zlm",
		displayName: "ZLM / GLM",
		aliases: ["glm", "zlm", "zhipu", "cpa-zlm"],
		order: 4,
	},
];

const KNOWN_PROVIDER_MAP = new Map<string, ProviderMeta>(
	KNOWN_PROVIDERS.map((entry) => [entry.providerId, entry]),
);

const CLAUDE_FAMILY_RANK = new Map<string, number>([
	["claude-opus", 0],
	["claude-sonnet", 1],
	["claude-haiku", 2],
	["claude-fable", 3],
	["claude-mythos", 4],
]);

const ANTIGRAVITY_FAMILY_RANK = new Map<string, number>([
	["gemini-neon", 0],
	["gemini-hydrogen", 1],
	["gemini-carbon", 2],
	["claude-opus", 3],
	["claude-sonnet", 4],
	["gemini-pro-orchestrator", 5],
	["gemini-pro-orchestrator-neon", 6],
	["gemini-pro-orchestrator-argon", 7],
]);

const CODEX_FAMILY_RANK = new Map<string, number>([
	["gpt-sol", 0],
	["gpt-astra", 1],
	["gpt-terra", 2],
	["gpt-luna", 3],
]);

const DEEPSEEK_FAMILY_RANK = new Map<string, number>([
	["deepseek-pro", 0],
	["deepseek-flash", 1],
]);

const ZLM_FAMILY_RANK = new Map<string, number>([
	["glm", 0],
	["glm-flash", 1],
]);

function getModelFamilyRank(providerId: string, familyKey: string): number {
	const table =
		providerId === "claude-bridge"
			? CLAUDE_FAMILY_RANK
			: providerId === "antigravity"
				? ANTIGRAVITY_FAMILY_RANK
				: providerId === "openai-codex"
					? CODEX_FAMILY_RANK
					: providerId === "cpa-deepseek"
						? DEEPSEEK_FAMILY_RANK
						: providerId === "cpa-zlm"
							? ZLM_FAMILY_RANK
							: undefined;
	return table?.get(familyKey) ?? 99;
}

export function sortProviderModels<T extends PickerModelRef>(
	providerId: string,
	models: readonly T[],
): T[] {
	return [...models].sort((a, b) => {
		const idA = parseModelVersionIdentity(a.id);
		const idB = parseModelVersionIdentity(b.id);
		const rankA = getModelFamilyRank(providerId, idA.familyKey);
		const rankB = getModelFamilyRank(providerId, idB.familyKey);
		if (rankA !== rankB) return rankA - rankB;

		const verDiff = compareVersionTuples(idB.version, idA.version);
		if (verDiff !== 0) return verDiff;

		if (idA.version.length !== idB.version.length) {
			return idB.version.length - idA.version.length;
		}
		return a.id.localeCompare(b.id);
	});
}

export function getProviderMeta(
	providerId: string,
	fallbackDisplayName?: (providerId: string) => string,
): ProviderMeta {
	const known = KNOWN_PROVIDER_MAP.get(providerId);
	if (known) return known;
	const displayName = fallbackDisplayName?.(providerId)?.trim() || providerId;
	return {
		providerId,
		displayName,
		aliases: [providerId.toLowerCase(), displayName.toLowerCase()],
		order: 100,
	};
}

export function buildProviderGroups<T extends PickerModelRef>(
	allModels: readonly T[],
	options?: {
		readonly activeModel?: { readonly provider: string; readonly id: string };
		readonly showAll?: boolean;
		readonly getProviderDisplayName?: (providerId: string) => string;
	},
): ProviderGroup<T>[] {
	const totalByProvider = new Map<string, number>();
	for (const model of allModels) {
		totalByProvider.set(model.provider, (totalByProvider.get(model.provider) ?? 0) + 1);
	}

	const visibleModels = options?.showAll
		? [...allModels]
		: pruneLegacyModels(allModels, { keepActive: options?.activeModel });

	const grouped = new Map<string, T[]>();
	for (const model of visibleModels) {
		const list = grouped.get(model.provider) ?? [];
		list.push(model);
		grouped.set(model.provider, list);
	}

	const activeProvider = options?.activeModel?.provider.toLowerCase();
	const groups: ProviderGroup<T>[] = [];
	for (const [providerId, models] of grouped.entries()) {
		const meta = getProviderMeta(providerId, options?.getProviderDisplayName);
		groups.push({
			providerId,
			displayName: meta.displayName,
			aliases: meta.aliases,
			models: sortProviderModels(providerId, models),
			totalCount: totalByProvider.get(providerId) ?? models.length,
			hasActiveModel: activeProvider === providerId.toLowerCase(),
		});
	}

	groups.sort((a, b) => {
		const orderA = KNOWN_PROVIDER_MAP.get(a.providerId)?.order ?? 100;
		const orderB = KNOWN_PROVIDER_MAP.get(b.providerId)?.order ?? 100;
		if (orderA !== orderB) return orderA - orderB;
		return a.displayName.localeCompare(b.displayName);
	});

	return groups;
}

export function matchesSearchTokens(haystack: string, query: string): boolean {
	const tokens = query
		.trim()
		.toLowerCase()
		.split(/\s+/)
		.filter((token) => token.length > 0);
	if (tokens.length === 0) return true;
	const lower = haystack.toLowerCase();
	return tokens.every((token) => lower.includes(token));
}

export function filterProviderGroups<T extends PickerModelRef>(
	groups: readonly ProviderGroup<T>[],
	query: string,
): ProviderGroup<T>[] {
	if (!query.trim()) return [...groups];
	return groups.filter((group) => {
		const providerHaystack = `${group.displayName} ${group.providerId} ${group.aliases.join(" ")}`;
		if (matchesSearchTokens(providerHaystack, query)) return true;
		return group.models.some((model) =>
			matchesSearchTokens(`${model.id} ${model.name ?? ""}`, query),
		);
	});
}

export function filterModelsInGroup<T extends PickerModelRef>(
	group: ProviderGroup<T>,
	query: string,
): T[] {
	if (!query.trim()) return [...group.models];
	return group.models.filter((model) =>
		matchesSearchTokens(`${model.id} ${model.name ?? ""}`, query),
	);
}

export function parseModelCommandArgs(rawArgs?: string): { readonly query: string; readonly showAll: boolean } {
	const trimmed = (rawArgs ?? "").trim();
	if (!trimmed) return { query: "", showAll: false };
	const parts = trimmed.split(/\s+/);
	let showAll = false;
	const kept: string[] = [];
	for (const part of parts) {
		if (part === "--all" || part === "-a") {
			showAll = true;
		} else {
			kept.push(part);
		}
	}
	return { query: kept.join(" "), showAll };
}

export function resolveModelCommandIntent<T extends PickerModelRef>(
	rawArgs: string | undefined,
	allModels: readonly T[],
	options?: {
		readonly activeModel?: { readonly provider: string; readonly id: string };
		readonly getProviderDisplayName?: (providerId: string) => string;
	},
): ModelCommandIntent<T> {
	const { query, showAll } = parseModelCommandArgs(rawArgs);
	const groups = buildProviderGroups(allModels, {
		activeModel: options?.activeModel,
		showAll,
		getProviderDisplayName: options?.getProviderDisplayName,
	});

	if (!query) {
		const activeIdx = groups.findIndex((group) => group.hasActiveModel);
		return {
			kind: "open",
			showAll,
			initialView: {
				level: "providers",
				query: "",
				selectedIndex: activeIdx >= 0 ? activeIdx : 0,
			},
		};
	}

	const lower = query.toLowerCase();

	// 1. Exact provider/id match across all models (even archived models if explicitly named).
	const exactQualified = allModels.find(
		(model) => `${model.provider}/${model.id}`.toLowerCase() === lower,
	);
	if (exactQualified) {
		return { kind: "select", model: exactQualified };
	}

	// 2. Exact unique bare model id match (prefer pruned models first, then all models).
	const prunedModels = groups.flatMap((group) => group.models);
	const exactPrunedMatches = prunedModels.filter((model) => model.id.toLowerCase() === lower);
	if (exactPrunedMatches.length === 1) {
		return { kind: "select", model: exactPrunedMatches[0]! };
	}
	const exactAllMatches = allModels.filter((model) => model.id.toLowerCase() === lower);
	if (exactAllMatches.length === 1) {
		return { kind: "select", model: exactAllMatches[0]! };
	}

	// 3. Direct provider alias match -> jump straight into that provider's model submenu.
	const matchedProvider = groups.find(
		(group) =>
			group.providerId.toLowerCase() === lower ||
			group.displayName.toLowerCase() === lower ||
			group.aliases.some((alias) => alias.toLowerCase() === lower),
	);
	if (matchedProvider) {
		const activeModelIdx = matchedProvider.models.findIndex(
			(model) =>
				options?.activeModel &&
				model.provider.toLowerCase() === options.activeModel.provider.toLowerCase() &&
				model.id.toLowerCase() === options.activeModel.id.toLowerCase(),
		);
		return {
			kind: "open",
			showAll,
			initialView: {
				level: "models",
				providerId: matchedProvider.providerId,
				query: "",
				selectedIndex: activeModelIdx >= 0 ? activeModelIdx : 0,
			},
		};
	}

	// 4. If query matches models in exactly one provider, jump into that provider with the query pre-filled.
	const providersWithMatchingModels = groups.filter((group) =>
		group.models.some((model) => matchesSearchTokens(`${model.id} ${model.name ?? ""}`, query)),
	);
	if (providersWithMatchingModels.length === 1) {
		return {
			kind: "open",
			showAll,
			initialView: {
				level: "models",
				providerId: providersWithMatchingModels[0]!.providerId,
				query,
				selectedIndex: 0,
			},
		};
	}

	// 5. Otherwise open provider menu filtered by query.
	return {
		kind: "open",
		showAll,
		initialView: {
			level: "providers",
			query,
			selectedIndex: 0,
		},
	};
}

export function formatContextWindow(tokens?: number): string {
	if (!tokens || tokens <= 0) return "";
	if (tokens >= 1_000_000) {
		const millions = tokens / 1_000_000;
		return Number.isInteger(millions) ? `${millions}M` : `${millions.toFixed(1)}M`;
	}
	if (tokens >= 1_000) {
		return `${Math.round(tokens / 1_000)}K`;
	}
	return String(tokens);
}
