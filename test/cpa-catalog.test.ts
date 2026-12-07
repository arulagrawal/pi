import assert from "node:assert/strict";
import test from "node:test";
import {
	buildCpaCatalogPartition,
	buildProviderBaseUrl,
	classifyCpaModel,
	CPA_PROVIDER_SPECS,
	normalizeBaseUrl,
	parseCpaConfig,
	parseModelsPayload,
	type BuiltinModelMetadata,
} from "../src/cpa-catalog.ts";

test("normalizeBaseUrl strips trailing slash and /v1 suffix", () => {
	assert.equal(normalizeBaseUrl("https://cpa.arul.io/"), "https://cpa.arul.io");
	assert.equal(normalizeBaseUrl("https://cpa.arul.io/v1/"), "https://cpa.arul.io");
	assert.equal(normalizeBaseUrl("https://cpa.arul.io/v1"), "https://cpa.arul.io");
});

test("parseCpaConfig merges env over file and defaults allowAntigravityProxy to false", () => {
	const cfg = parseCpaConfig(
		{
			baseUrl: "https://file.example.com/v1",
			keys: { primary: "file-k1", oss: "file-k2" },
		},
		{
			CPA_BASE_URL: "https://cpa.arul.io/",
			CPA_PRIMARY_API_KEY: "env-k1",
		},
	);
	assert.ok(cfg);
	assert.equal(cfg.baseUrl, "https://cpa.arul.io");
	assert.equal(cfg.keys.primary, "env-k1");
	assert.equal(cfg.keys.oss, "file-k2");
	assert.equal(cfg.allowAntigravityProxy, false);
});

test("classifyCpaModel excludes antigravity and gemini models for ToS safety by default", () => {
	const agy = classifyCpaModel(
		{ id: "gemini-4-neon-high", ownedBy: "antigravity" },
		{ allowAntigravityProxy: false },
	);
	assert.equal(agy.kind, "blocked_tos");

	const agyClaude = classifyCpaModel(
		{ id: "claude-opus-5-5-medium", ownedBy: "antigravity" },
		{ allowAntigravityProxy: false },
	);
	assert.equal(agyClaude.kind, "blocked_tos");
});

test("buildCpaCatalogPartition routes providers, enriches built-in metadata, and deduplicates case variants", () => {
	const raw = parseModelsPayload({
		data: [
			{ id: "claude-sonnet-5-5", owned_by: "anthropic" },
			{ id: "gpt-5.6-sol", owned_by: "openai" },
			{ id: "gpt-image-2.6", owned_by: "openai" },
			{ id: "deepseek-v4.1-flash", owned_by: "Kedaya" },
			{ id: "DeepSeek-V4.1-Flash", owned_by: "Kedaya" },
			{ id: "glm-5.3", owned_by: "GLM - Kedaya" },
			{ id: "gemini-4-neon-medium", owned_by: "antigravity" },
		],
	});

	const builtin: BuiltinModelMetadata[] = [
		{
			id: "claude-sonnet-5-5",
			name: "Claude Sonnet 5.5",
			provider: "anthropic",
			api: "anthropic-messages",
			reasoning: true,
			input: ["text", "image"],
			cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
			contextWindow: 1_000_000,
			maxTokens: 128_000,
			compat: { forceAdaptiveThinking: true, supportsTemperature: false },
			promptCache: { short: 300, long: 3600 },
		},
		{
			id: "glm-5.3",
			name: "GLM 5.3",
			provider: "opencode",
			api: "openai-completions",
			reasoning: true,
			input: ["text"],
			cost: { input: 1, output: 3, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 1_000_000,
			maxTokens: 131_072,
			compat: { supportsStore: false, maxTokensField: "max_tokens" },
		},
	];

	const partition = buildCpaCatalogPartition(raw, builtin, { allowAntigravityProxy: false });

	assert.equal(partition.byProvider["cpa-claude"].length, 1);
	assert.equal(partition.byProvider["cpa-claude"][0]?.contextWindow, 1_000_000);
	assert.equal(partition.byProvider["cpa-claude"][0]?.compat?.forceAdaptiveThinking, true);
	assert.equal(partition.byProvider["cpa-claude"][0]?.compat?.supportsMessageThreads, false);

	assert.equal(partition.byProvider["cpa-codex"].length, 1);
	assert.equal(partition.byProvider["cpa-codex"][0]?.id, "gpt-5.6-sol");

	assert.equal(partition.byProvider["cpa-deepseek"].length, 1);
	assert.equal(partition.byProvider["cpa-deepseek"][0]?.compat?.supportsDeveloperRole, false);
	assert.equal(
		partition.byProvider["cpa-deepseek"][0]?.compat?.requiresReasoningContentOnAssistantMessages,
		true,
	);

	assert.equal(partition.byProvider["cpa-zlm"].length, 1);
	assert.equal(partition.byProvider["cpa-zlm"][0]?.compat?.thinkingFormat, "zai");
	assert.equal(partition.byProvider["cpa-zlm"][0]?.contextWindow, 1_000_000);

	assert.equal(partition.blockedTos.length, 1);
	assert.equal(partition.skipped.length, 2);
});

test("parseCpaConfig resolves $ENV_VAR references in file config", () => {
	const cfg = parseCpaConfig(
		{
			baseUrl: "https://cpa.arul.io",
			keys: { primary: "$CPA_PRIMARY_API_KEY", oss: "${CPA_OSS_API_KEY}" },
		},
		{
			CPA_PRIMARY_API_KEY: "resolved-k1",
			CPA_OSS_API_KEY: "resolved-k2",
		},
	);
	assert.ok(cfg);
	assert.equal(cfg.keys.primary, "resolved-k1");
	assert.equal(cfg.keys.oss, "resolved-k2");
});

test("buildProviderBaseUrl appends /v1 only for OpenAI wire APIs", () => {
	assert.equal(
		buildProviderBaseUrl("https://cpa.arul.io", CPA_PROVIDER_SPECS["cpa-claude"]),
		"https://cpa.arul.io",
	);
	assert.equal(
		buildProviderBaseUrl("https://cpa.arul.io", CPA_PROVIDER_SPECS["cpa-codex"]),
		"https://cpa.arul.io/v1",
	);
});
