import { pruneLegacyModels } from "./model-catalog-filter.ts";

export type CpaProviderId = "cpa-claude" | "cpa-codex" | "cpa-deepseek" | "cpa-zlm";
export type CpaKeySlot = "primary" | "oss";
export type CpaWireApi = "anthropic-messages" | "openai-responses" | "openai-completions";
export type BlockedTosFamily = "antigravity" | "claude" | "codex";

export interface CpaConfig {
	readonly baseUrl: string;
	readonly keys: {
		readonly primary?: string;
		readonly oss?: string;
	};
	readonly allowAntigravityProxy: boolean;
	readonly allowClaudeProxy: boolean;
	readonly allowCodexProxy: boolean;
	readonly pollTimeoutMs: number;
}

export interface CpaRoutingPolicy {
	readonly allowAntigravityProxy: boolean;
	readonly allowClaudeProxy: boolean;
	readonly allowCodexProxy: boolean;
}

export interface RawCpaModelEntry {
	readonly id: string;
	readonly ownedBy: string;
	readonly created?: number;
}

export type ClassifiedCpaModel =
	| {
			readonly kind: "routed";
			readonly providerId: CpaProviderId;
			readonly keySlot: CpaKeySlot;
			readonly raw: RawCpaModelEntry;
	  }
	| {
			readonly kind: "blocked_tos";
			readonly family: BlockedTosFamily;
			readonly raw: RawCpaModelEntry;
			readonly reason: string;
	  }
	| {
			readonly kind: "skipped_non_chat";
			readonly raw: RawCpaModelEntry;
			readonly reason: string;
	  };

export interface CpaProviderSpec {
	readonly id: CpaProviderId;
	readonly displayName: string;
	readonly keySlot: CpaKeySlot;
	readonly api: CpaWireApi;
	readonly urlSuffix: "" | "/v1";
	readonly canonicalLookupProviders: readonly string[];
	readonly defaultContextWindow: number;
	readonly defaultMaxTokens: number;
	readonly defaultInput: readonly ("text" | "image")[];
	readonly defaultReasoning: boolean;
	readonly defaultCompat?: Record<string, unknown>;
	readonly defaultPromptCache?: { readonly short?: number; readonly long?: number };
}

export const CPA_PROVIDER_SPECS: Readonly<Record<CpaProviderId, CpaProviderSpec>> = {
	"cpa-claude": {
		id: "cpa-claude",
		displayName: "CPA Claude",
		keySlot: "primary",
		api: "anthropic-messages",
		urlSuffix: "",
		canonicalLookupProviders: ["anthropic"],
		defaultContextWindow: 200_000,
		defaultMaxTokens: 64_000,
		defaultInput: ["text", "image"],
		defaultReasoning: true,
		defaultCompat: {
			supportsStrictTools: true,
		},
		defaultPromptCache: { short: 300, long: 3600 },
	},
	"cpa-codex": {
		id: "cpa-codex",
		displayName: "CPA Codex / OpenAI",
		keySlot: "primary",
		api: "openai-responses",
		urlSuffix: "/v1",
		canonicalLookupProviders: ["openai-codex", "openai", "azure"],
		defaultContextWindow: 272_000,
		defaultMaxTokens: 128_000,
		defaultInput: ["text", "image"],
		defaultReasoning: true,
		defaultCompat: {
			supportsDeveloperRole: true,
			supportsStrictMode: true,
			promptCacheKeyMode: "auto",
		},
	},
	"cpa-deepseek": {
		id: "cpa-deepseek",
		displayName: "CPA DeepSeek",
		keySlot: "oss",
		api: "openai-completions",
		urlSuffix: "/v1",
		canonicalLookupProviders: ["deepseek", "opencode", "azure"],
		defaultContextWindow: 128_000,
		defaultMaxTokens: 64_000,
		defaultInput: ["text"],
		defaultReasoning: true,
		defaultCompat: {
			supportsDeveloperRole: false,
			supportsStore: false,
			maxTokensField: "max_tokens",
			supportsLongCacheRetention: false,
			requiresReasoningContentOnAssistantMessages: true,
			thinkingFormat: "deepseek",
		},
	},
	"cpa-zlm": {
		id: "cpa-zlm",
		displayName: "CPA ZLM / GLM",
		keySlot: "oss",
		api: "openai-completions",
		urlSuffix: "/v1",
		canonicalLookupProviders: ["zai", "opencode", "qwen-token-plan"],
		defaultContextWindow: 200_000,
		defaultMaxTokens: 128_000,
		defaultInput: ["text"],
		defaultReasoning: true,
		defaultCompat: {
			supportsDeveloperRole: false,
			supportsStore: false,
			maxTokensField: "max_tokens",
			supportsLongCacheRetention: false,
			requiresReasoningContentOnAssistantMessages: true,
			thinkingFormat: "zai",
		},
	},
};

export const CPA_PROVIDER_IDS: readonly CpaProviderId[] = [
	"cpa-claude",
	"cpa-codex",
	"cpa-deepseek",
	"cpa-zlm",
];

const DEFAULT_POLL_TIMEOUT_MS = 10_000;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function trimNonEmpty(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : undefined;
}

export function resolveEnvRef(
	value: unknown,
	env: Readonly<Record<string, string | undefined>>,
): string | undefined {
	const raw = trimNonEmpty(value);
	if (!raw) return undefined;
	if (raw.startsWith("$$")) return raw.slice(1);
	const envMatch = /^\$(?:([A-Za-z_][A-Za-z0-9_]*)|\{([A-Za-z_][A-Za-z0-9_]*)\})$/.exec(raw);
	if (envMatch) {
		const varName = envMatch[1] ?? envMatch[2];
		return varName ? trimNonEmpty(env[varName]) : undefined;
	}
	return raw;
}

export function normalizeBaseUrl(rawUrl: string): string {
	return rawUrl.trim().replace(/\/+$/, "").replace(/\/v1$/i, "");
}

export function parseCpaConfig(
	fileJson: unknown,
	env: Readonly<Record<string, string | undefined>>,
): CpaConfig | undefined {
	const file = isRecord(fileJson) ? fileJson : {};
	const fileKeys = isRecord(file.keys) ? file.keys : {};

	const rawBaseUrl = resolveEnvRef(env.CPA_BASE_URL, env) ?? resolveEnvRef(file.baseUrl, env);
	if (!rawBaseUrl) return undefined;

	const primary =
		resolveEnvRef(env.CPA_PRIMARY_API_KEY, env) ??
		resolveEnvRef(env.CPA_API_KEY, env) ??
		resolveEnvRef(fileKeys.primary, env) ??
		resolveEnvRef(file.apiKey, env);

	const oss =
		resolveEnvRef(env.CPA_OSS_API_KEY, env) ??
		resolveEnvRef(fileKeys.oss, env) ??
		primary;

	if (!primary && !oss) return undefined;

	const parseBoolFlag = (envVal: string | undefined, fileVal: unknown): boolean => {
		const trimmed = trimNonEmpty(envVal);
		if (trimmed !== undefined) {
			return trimmed === "1" || trimmed.toLowerCase() === "true";
		}
		return fileVal === true;
	};

	const allowAntigravityProxy = parseBoolFlag(
		env.CPA_ALLOW_ANTIGRAVITY_PROXY,
		file.allowAntigravityProxy,
	);
	const allowClaudeProxy = parseBoolFlag(env.CPA_ALLOW_CLAUDE_PROXY, file.allowClaudeProxy);
	const allowCodexProxy = parseBoolFlag(env.CPA_ALLOW_CODEX_PROXY, file.allowCodexProxy);

	const rawTimeout = typeof file.pollTimeoutMs === "number" ? file.pollTimeoutMs : DEFAULT_POLL_TIMEOUT_MS;
	const pollTimeoutMs = Number.isFinite(rawTimeout) && rawTimeout >= 1_000 && rawTimeout <= 60_000
		? Math.floor(rawTimeout)
		: DEFAULT_POLL_TIMEOUT_MS;

	return {
		baseUrl: normalizeBaseUrl(rawBaseUrl),
		keys: { primary, oss },
		allowAntigravityProxy,
		allowClaudeProxy,
		allowCodexProxy,
		pollTimeoutMs,
	};
}

export function parseModelsPayload(payload: unknown): RawCpaModelEntry[] {
	if (!isRecord(payload) || !Array.isArray(payload.data)) return [];
	const seen = new Set<string>();
	const entries: RawCpaModelEntry[] = [];

	for (const item of payload.data) {
		if (!isRecord(item)) continue;
		const id = trimNonEmpty(item.id);
		if (!id || seen.has(id)) continue;
		seen.add(id);
		entries.push({
			id,
			ownedBy: trimNonEmpty(item.owned_by) ?? "unknown",
			created: typeof item.created === "number" ? item.created : undefined,
		});
	}
	return entries;
}

function isNonChatModelId(lowerId: string): string | undefined {
	if (lowerId.startsWith("gpt-image") || lowerId.includes("-image")) {
		return "image generation model";
	}
	if (lowerId.startsWith("tab_") || lowerId.includes("embedding") || lowerId.includes("whisper") || lowerId.includes("tts-")) {
		return "non-chat utility model";
	}
	if (lowerId === "codex-auto-review") {
		return "specialized internal review endpoint";
	}
	return undefined;
}

export function classifyCpaModel(
	raw: RawCpaModelEntry,
	policy: CpaRoutingPolicy,
): ClassifiedCpaModel {
	const owner = raw.ownedBy.toLowerCase();
	const lowerId = raw.id.toLowerCase();

	if (owner === "antigravity" || owner.includes("google") || lowerId.startsWith("gemini-")) {
		if (!policy.allowAntigravityProxy) {
			return {
				kind: "blocked_tos",
				family: "antigravity",
				raw,
				reason: "Excluded from CPA proxy per Google Antigravity ToS; use local agy via pi-antigravity-thin-client.",
			};
		}
		return {
			kind: "skipped_non_chat",
			raw,
			reason: "Antigravity models are served via pi-antigravity-thin-client.",
		};
	}

	const nonChatReason = isNonChatModelId(lowerId);
	if (nonChatReason) {
		return { kind: "skipped_non_chat", raw, reason: nonChatReason };
	}

	if (owner === "anthropic" || lowerId.startsWith("claude-")) {
		if (!policy.allowClaudeProxy) {
			return {
				kind: "blocked_tos",
				family: "claude",
				raw,
				reason: "Excluded from CPA proxy per Anthropic subscription terms; use local Claude Code via pi-claude-bridge.",
			};
		}
		return { kind: "routed", providerId: "cpa-claude", keySlot: "primary", raw };
	}

	if (owner === "openai" || lowerId.startsWith("gpt-") || lowerId.startsWith("o1") || lowerId.startsWith("o3") || lowerId.startsWith("o4") || lowerId.includes("codex")) {
		if (!policy.allowCodexProxy) {
			return {
				kind: "blocked_tos",
				family: "codex",
				raw,
				reason: "Excluded from CPA proxy per OpenAI subscription terms; use Pi /login openai-codex or codex-plugin-pi.",
			};
		}
		return { kind: "routed", providerId: "cpa-codex", keySlot: "primary", raw };
	}

	if (owner.includes("glm") || owner.includes("zhipu") || owner.includes("zlm") || lowerId.startsWith("glm-")) {
		return { kind: "routed", providerId: "cpa-zlm", keySlot: "oss", raw };
	}

	if (owner.includes("kedaya") || owner.includes("deepseek") || lowerId.includes("deepseek")) {
		return { kind: "routed", providerId: "cpa-deepseek", keySlot: "oss", raw };
	}

	return {
		kind: "skipped_non_chat",
		raw,
		reason: `unmapped CPA owner '${raw.ownedBy}'`,
	};
}

export interface BuiltinModelMetadata {
	readonly id: string;
	readonly name: string;
	readonly provider: string;
	readonly api: string;
	readonly reasoning: boolean;
	readonly thinkingLevelMap?: Record<string, string | null>;
	readonly input: ("text" | "image")[];
	readonly cost: {
		readonly input: number;
		readonly output: number;
		readonly cacheRead: number;
		readonly cacheWrite: number;
	};
	readonly contextWindow: number;
	readonly maxTokens: number;
	readonly compat?: Record<string, unknown>;
	readonly promptCache?: { readonly short?: number; readonly long?: number };
}

export interface CpaResolvedModel {
	readonly id: string;
	readonly name: string;
	readonly api: CpaWireApi;
	readonly reasoning: boolean;
	readonly thinkingLevelMap?: Record<string, string | null>;
	readonly input: ("text" | "image")[];
	readonly cost: {
		readonly input: number;
		readonly output: number;
		readonly cacheRead: number;
		readonly cacheWrite: number;
	};
	readonly contextWindow: number;
	readonly maxTokens: number;
	readonly compat?: Record<string, unknown>;
	readonly promptCache?: { readonly short?: number; readonly long?: number };
}

export interface CpaCatalogPartition {
	readonly byProvider: Readonly<Record<CpaProviderId, CpaResolvedModel[]>>;
	readonly blockedTos: readonly { readonly family: BlockedTosFamily; readonly raw: RawCpaModelEntry }[];
	readonly skipped: readonly { readonly raw: RawCpaModelEntry; readonly reason: string }[];
}

function findBestCatalogMatch(
	modelId: string,
	spec: CpaProviderSpec,
	builtinByProviderAndId: ReadonlyMap<string, BuiltinModelMetadata>,
	builtinByLowerId: ReadonlyMap<string, BuiltinModelMetadata>,
): BuiltinModelMetadata | undefined {
	const lower = modelId.toLowerCase();
	for (const provider of spec.canonicalLookupProviders) {
		const exact = builtinByProviderAndId.get(`${provider}\0${lower}`);
		if (exact) return exact;
	}
	return builtinByLowerId.get(lower);
}

function mergeCompat(
	spec: CpaProviderSpec,
	matched: BuiltinModelMetadata | undefined,
): Record<string, unknown> | undefined {
	const base = spec.defaultCompat ? { ...spec.defaultCompat } : {};
	const fromCatalog = matched && matched.api === spec.api && matched.compat ? matched.compat : {};

	if (spec.api === "openai-completions") {
		return {
			...fromCatalog,
			...base,
		};
	}

	if (spec.api === "anthropic-messages") {
		return {
			...base,
			...fromCatalog,
			supportsMessageThreads: false,
		};
	}

	const merged = { ...base, ...fromCatalog };
	return Object.keys(merged).length > 0 ? merged : undefined;
}

export function buildCpaCatalogPartition(
	rawEntries: readonly RawCpaModelEntry[],
	builtinCatalog: readonly BuiltinModelMetadata[],
	policy: CpaRoutingPolicy,
): CpaCatalogPartition {
	const byProviderAndId = new Map<string, BuiltinModelMetadata>();
	const byLowerId = new Map<string, BuiltinModelMetadata>();

	for (const entry of builtinCatalog) {
		const lower = entry.id.toLowerCase();
		const key = `${entry.provider}\0${lower}`;
		if (!byProviderAndId.has(key)) byProviderAndId.set(key, entry);
		if (!byLowerId.has(lower)) byLowerId.set(lower, entry);
	}

	const buckets: Record<CpaProviderId, CpaResolvedModel[]> = {
		"cpa-claude": [],
		"cpa-codex": [],
		"cpa-deepseek": [],
		"cpa-zlm": [],
	};
	const blockedTos: { family: BlockedTosFamily; raw: RawCpaModelEntry }[] = [];
	const skipped: { raw: RawCpaModelEntry; reason: string }[] = [];

	const seenLowerPerProvider = new Map<CpaProviderId, Set<string>>();
	for (const id of CPA_PROVIDER_IDS) seenLowerPerProvider.set(id, new Set());

	const orderedRaw = [...rawEntries].sort((a, b) => {
		const aLower = a.id === a.id.toLowerCase() ? 0 : 1;
		const bLower = b.id === b.id.toLowerCase() ? 0 : 1;
		if (aLower !== bLower) return aLower - bLower;
		return a.id.localeCompare(b.id);
	});

	for (const raw of orderedRaw) {
		const classified = classifyCpaModel(raw, policy);
		if (classified.kind === "blocked_tos") {
			blockedTos.push({ family: classified.family, raw: classified.raw });
			continue;
		}
		if (classified.kind === "skipped_non_chat") {
			skipped.push({ raw: classified.raw, reason: classified.reason });
			continue;
		}

		const dedupeSet = seenLowerPerProvider.get(classified.providerId)!;
		const lower = raw.id.toLowerCase();
		if (dedupeSet.has(lower)) {
			skipped.push({ raw, reason: "case-insensitive duplicate model id" });
			continue;
		}
		dedupeSet.add(lower);

		const spec = CPA_PROVIDER_SPECS[classified.providerId];
		const matched = findBestCatalogMatch(raw.id, spec, byProviderAndId, byLowerId);
		const compat = mergeCompat(spec, matched);

		buckets[classified.providerId].push({
			id: raw.id,
			name: matched?.name ?? raw.id,
			api: spec.api,
			reasoning: matched?.reasoning ?? spec.defaultReasoning,
			...(matched?.thinkingLevelMap ? { thinkingLevelMap: matched.thinkingLevelMap } : {}),
			input: matched ? [...matched.input] : [...spec.defaultInput],
			cost: matched
				? { ...matched.cost }
				: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: matched?.contextWindow ?? spec.defaultContextWindow,
			maxTokens: matched?.maxTokens ?? spec.defaultMaxTokens,
			...(compat ? { compat } : {}),
			...(matched?.promptCache
				? { promptCache: matched.promptCache }
				: spec.defaultPromptCache
					? { promptCache: spec.defaultPromptCache }
					: {}),
		});
	}

	for (const providerId of CPA_PROVIDER_IDS) {
		const tagged = buckets[providerId].map((model) => ({ ...model, provider: providerId }));
		const keptSet = new Set(pruneLegacyModels(tagged).map((model) => model.id));
		const filtered: CpaResolvedModel[] = [];
		for (const model of buckets[providerId]) {
			if (keptSet.has(model.id)) {
				filtered.push(model);
			} else {
				skipped.push({
					raw: { id: model.id, ownedBy: providerId },
					reason: "superseded legacy model or dated snapshot",
				});
			}
		}
		filtered.sort((a, b) => a.id.localeCompare(b.id));
		buckets[providerId] = filtered;
	}

	return {
		byProvider: buckets,
		blockedTos,
		skipped,
	};
}

export function buildProviderBaseUrl(baseUrl: string, spec: CpaProviderSpec): string {
	return `${normalizeBaseUrl(baseUrl)}${spec.urlSuffix}`;
}
