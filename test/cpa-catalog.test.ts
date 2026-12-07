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

const DEFAULT_POLICY = {
	allowAntigravityProxy: false,
	allowClaudeProxy: false,
	allowCodexProxy: false,
};

test("parseCpaConfig merges env over file and defaults all subscription proxy flags to false", () => {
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
	assert.equal(cfg.allowClaudeProxy, false);
	assert.equal(cfg.allowCodexProxy, false);
});

test("classifyCpaModel excludes antigravity, claude, and codex models for ToS safety by default", () => {
	const agy = classifyCpaModel({ id: "gemini-4-neon-high", ownedBy: "antigravity" }, DEFAULT_POLICY);
	assert.equal(agy.kind, "blocked_tos");
	assert.equal(agy.family, "antigravity");

	const claude = classifyCpaModel({ id: "claude-sonnet-5-5", ownedBy: "anthropic" }, DEFAULT_POLICY);
	assert.equal(claude.kind, "blocked_tos");
	assert.equal(claude.family, "claude");

	const codex = classifyCpaModel({ id: "gpt-5.6-sol", ownedBy: "openai" }, DEFAULT_POLICY);
	assert.equal(codex.kind, "blocked_tos");
	assert.equal(codex.family, "codex");
});

test("buildCpaCatalogPartition routes only DeepSeek and ZLM by default and blocks subscription families", () => {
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

	const defaultPartition = buildCpaCatalogPartition(raw, builtin, DEFAULT_POLICY);
	assert.equal(defaultPartition.byProvider["cpa-claude"].length, 0);
	assert.equal(defaultPartition.byProvider["cpa-codex"].length, 0);
	assert.equal(defaultPartition.byProvider["cpa-deepseek"].length, 1);
	assert.equal(defaultPartition.byProvider["cpa-zlm"].length, 1);
	assert.equal(defaultPartition.blockedTos.length, 3);
	assert.equal(defaultPartition.skipped.length, 2);

	const optInPartition = buildCpaCatalogPartition(raw, builtin, {
		allowAntigravityProxy: false,
		allowClaudeProxy: true,
		allowCodexProxy: true,
	});
	assert.equal(optInPartition.byProvider["cpa-claude"].length, 1);
	assert.equal(optInPartition.byProvider["cpa-claude"][0]?.contextWindow, 1_000_000);
	assert.equal(optInPartition.byProvider["cpa-claude"][0]?.compat?.forceAdaptiveThinking, true);
	assert.equal(optInPartition.byProvider["cpa-claude"][0]?.compat?.supportsMessageThreads, false);
	assert.equal(optInPartition.byProvider["cpa-codex"].length, 1);
	assert.equal(optInPartition.byProvider["cpa-codex"][0]?.id, "gpt-5.6-sol");
	assert.equal(optInPartition.blockedTos.length, 1);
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

test("buildCpaCatalogPartition prunes older GLM versions, hyphen duplicates, and dated DeepSeek snapshots", () => {
	const raw = parseModelsPayload({
		data: [
			{ id: "glm-5.1", owned_by: "GLM - Kedaya" },
			{ id: "glm-5.2", owned_by: "GLM - Kedaya" },
			{ id: "glm-5.3", owned_by: "GLM - Kedaya" },
			{ id: "glm-5.3-flash", owned_by: "GLM - Kedaya" },
			{ id: "deepseek-v4-pro", owned_by: "Kedaya" },
			{ id: "deepseek-v4-pro-0813", owned_by: "Kedaya" },
			{ id: "deepseek-v4-1-flash", owned_by: "Kedaya" },
			{ id: "deepseek-v4.1-flash", owned_by: "Kedaya" },
			{ id: "deepseek-v4.1-flash-1017", owned_by: "Kedaya" },
			{ id: "deepseek-flash", owned_by: "Kedaya" },
		],
	});

	const partition = buildCpaCatalogPartition(raw, [], DEFAULT_POLICY);
	assert.deepEqual(
		partition.byProvider["cpa-zlm"].map((m) => m.id),
		["glm-5.3", "glm-5.3-flash"],
	);
	assert.deepEqual(
		partition.byProvider["cpa-deepseek"].map((m) => m.id),
		["deepseek-flash", "deepseek-v4-pro", "deepseek-v4.1-flash"],
	);
});
