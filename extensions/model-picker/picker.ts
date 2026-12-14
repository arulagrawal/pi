import {
	compareVersionTuples,
	parseModelVersionIdentity,
	pruneLegacyModels,
	type FilterableModel,
} from "./catalog-filter.ts";

export interface PickerModelRef extends FilterableModel {
	readonly reasoning?: boolean;
}

export interface ProviderMeta {
	readonly providerId: string;
	readonly displayName: string;
	readonly aliases: readonly string[];
	readonly order: number;
	readonly familyRank: ReadonlyMap<string, number>;
}

export interface ProviderGroup<T extends PickerModelRef> {
	readonly providerId: string;
	readonly displayName: string;
	readonly aliases: readonly string[];
	readonly models: readonly T[];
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
		familyRank: new Map([
			["claude-opus", 0],
			["claude-sonnet", 1],
			["claude-haiku", 2],
			["claude-fable", 3],
		]),
	},
	{
		providerId: "antigravity",
		displayName: "Antigravity",
		aliases: ["antigravity", "agy", "gemini", "google"],
		order: 1,
		familyRank: new Map([
			["gemini-neon", 0],
			["gemini-hydrogen", 1],
			["gemini-carbon", 2],
			["claude-opus", 3],
			["claude-sonnet", 4],
		]),
	},
	{
		providerId: "openai-codex",
		displayName: "Codex",
		aliases: ["codex", "openai", "gpt", "openai-codex"],
		order: 2,
		familyRank: new Map([
			["gpt-sol", 0],
			["gpt-astra", 1],
			["gpt-terra", 2],
			["gpt-luna", 3],
		]),
	},
];

const KNOWN_PROVIDER_MAP = new Map<string, ProviderMeta>(
	KNOWN_PROVIDERS.map((entry) => [entry.providerId, entry]),
);

const NO_FAMILY_RANK: ReadonlyMap<string, number> = new Map();

export function sortProviderModels<T extends PickerModelRef>(
	providerId: string,
	models: readonly T[],
): T[] {
	const familyRank = getProviderMeta(providerId).familyRank;
	return [...models].sort((a, b) => {
		const idA = parseModelVersionIdentity(a.id);
		const idB = parseModelVersionIdentity(b.id);
		const rankA = familyRank.get(idA.familyKey) ?? 99;
		const rankB = familyRank.get(idB.familyKey) ?? 99;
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
		familyRank: NO_FAMILY_RANK,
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
		const sorted = sortProviderModels(providerId, models);
		const ids = new Set(models.map((model) => model.id));
		const isGroupDuplicate = (model: T) => {
			const alias = model.id.replace(/^kd-\d+\//, "kedaya/");
			return alias !== model.id && ids.has(alias);
		};
		const preferred = sorted.filter((model) => !isGroupDuplicate(model));
		const direct = sorted.filter((model) => isGroupDuplicate(model) &&
			(options?.showAll || (providerId === options?.activeModel?.provider && model.id === options.activeModel.id)));
		groups.push({
			providerId,
			displayName: meta.displayName,
			aliases: meta.aliases,
			models: [...preferred, ...direct],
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

export function modelHaystack(model: { readonly id: string; readonly name?: string }): string {
	return `${model.id} ${model.name ?? ""}`;
}

export function providerHaystack(group: {
	readonly displayName: string;
	readonly providerId: string;
	readonly aliases: readonly string[];
}): string {
	return `${group.displayName} ${group.providerId} ${group.aliases.join(" ")}`;
}

export function modelsMatch(
	a: { readonly provider: string; readonly id: string } | undefined,
	b: { readonly provider: string; readonly id: string } | undefined,
): boolean {
	if (!a || !b) return false;
	return (
		a.provider.toLowerCase() === b.provider.toLowerCase() &&
		a.id.toLowerCase() === b.id.toLowerCase()
	);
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
		if (matchesSearchTokens(providerHaystack(group), query)) return true;
		return group.models.some((model) => matchesSearchTokens(modelHaystack(model), query));
	});
}

export function filterModelsInGroup<T extends PickerModelRef>(
	group: ProviderGroup<T>,
	query: string,
): T[] {
	if (!query.trim()) return [...group.models];
	return group.models.filter((model) => matchesSearchTokens(modelHaystack(model), query));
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
		group.models.some((model) => matchesSearchTokens(modelHaystack(model), query)),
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
