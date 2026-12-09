import assert from "node:assert/strict";
import test from "node:test";
import {
	compareVersionTuples,
	parseModelVersionIdentity,
	pruneLegacyModels,
} from "../src/model-catalog-filter.ts";
import {
	buildProviderGroups,
	filterModelsInGroup,
	filterProviderGroups,
	formatContextWindow,
	resolveModelCommandIntent,
	type PickerModelRef,
} from "../src/model-picker.ts";

const LIVE_SNAPSHOT_MODELS: readonly PickerModelRef[] = [
	// antigravity (8)
	{ provider: "antigravity", id: "claude-opus-5-5", contextWindow: 1_000_000, reasoning: true, input: ["text", "image"] },
	{ provider: "antigravity", id: "claude-sonnet-5-5", contextWindow: 1_000_000, reasoning: true, input: ["text", "image"] },
	{ provider: "antigravity", id: "gemini-4-carbon", contextWindow: 1_000_000, reasoning: true, input: ["text", "image"] },
	{ provider: "antigravity", id: "gemini-4-hydrogen", contextWindow: 1_000_000, reasoning: true, input: ["text", "image"] },
	{ provider: "antigravity", id: "gemini-4-neon", contextWindow: 1_000_000, reasoning: true, input: ["text", "image"] },
	{ provider: "antigravity", id: "gemini-pro-orchestrator", contextWindow: 1_000_000, reasoning: false, input: ["text", "image"] },
	{ provider: "antigravity", id: "gemini-pro-orchestrator-argon", contextWindow: 1_000_000, reasoning: false, input: ["text", "image"] },
	{ provider: "antigravity", id: "gemini-pro-orchestrator-neon", contextWindow: 1_000_000, reasoning: false, input: ["text", "image"] },
	// claude-bridge (16)
	{ provider: "claude-bridge", id: "claude-fable-5", contextWindow: 1_000_000, reasoning: true, input: ["text", "image"] },
	{ provider: "claude-bridge", id: "claude-fable-5-1", contextWindow: 1_000_000, reasoning: true, input: ["text", "image"] },
	{ provider: "claude-bridge", id: "claude-fable-5-2", contextWindow: 1_000_000, reasoning: true, input: ["text", "image"] },
	{ provider: "claude-bridge", id: "claude-haiku-4-5", contextWindow: 200_000, reasoning: true, input: ["text", "image"] },
	{ provider: "claude-bridge", id: "claude-haiku-5-5", contextWindow: 1_000_000, reasoning: true, input: ["text", "image"] },
	{ provider: "claude-bridge", id: "claude-mythos-5-1", contextWindow: 1_000_000, reasoning: true, input: ["text", "image"] },
	{ provider: "claude-bridge", id: "claude-mythos-5-2", contextWindow: 1_000_000, reasoning: true, input: ["text", "image"] },
	{ provider: "claude-bridge", id: "claude-opus-4-5", contextWindow: 200_000, reasoning: true, input: ["text", "image"] },
	{ provider: "claude-bridge", id: "claude-opus-4-6", contextWindow: 200_000, reasoning: true, input: ["text", "image"] },
	{ provider: "claude-bridge", id: "claude-opus-4-7", contextWindow: 1_000_000, reasoning: true, input: ["text", "image"] },
	{ provider: "claude-bridge", id: "claude-opus-4-8", contextWindow: 1_000_000, reasoning: true, input: ["text", "image"] },
	{ provider: "claude-bridge", id: "claude-opus-5", contextWindow: 1_000_000, reasoning: true, input: ["text", "image"] },
	{ provider: "claude-bridge", id: "claude-opus-5-5", contextWindow: 1_000_000, reasoning: true, input: ["text", "image"] },
	{ provider: "claude-bridge", id: "claude-sonnet-4-6", contextWindow: 200_000, reasoning: true, input: ["text", "image"] },
	{ provider: "claude-bridge", id: "claude-sonnet-5", contextWindow: 1_000_000, reasoning: true, input: ["text", "image"] },
	{ provider: "claude-bridge", id: "claude-sonnet-5-5", contextWindow: 1_000_000, reasoning: true, input: ["text", "image"] },
	// cpa-deepseek (6)
	{ provider: "cpa-deepseek", id: "deepseek-flash", contextWindow: 1_000_000, reasoning: true, input: ["text", "image"] },
	{ provider: "cpa-deepseek", id: "deepseek-v4-1-flash", contextWindow: 128_000, reasoning: true, input: ["text"] },
	{ provider: "cpa-deepseek", id: "deepseek-v4-pro", contextWindow: 1_000_000, reasoning: true, input: ["text"] },
	{ provider: "cpa-deepseek", id: "deepseek-v4-pro-0813", contextWindow: 1_000_000, reasoning: true, input: ["text"] },
	{ provider: "cpa-deepseek", id: "deepseek-v4.1-flash", contextWindow: 1_000_000, reasoning: true, input: ["text", "image"] },
	{ provider: "cpa-deepseek", id: "deepseek-v4.1-flash-1017", contextWindow: 1_000_000, reasoning: true, input: ["text", "image"] },
	// cpa-zlm (4)
	{ provider: "cpa-zlm", id: "glm-5.1", contextWindow: 202_800, reasoning: true, input: ["text"] },
	{ provider: "cpa-zlm", id: "glm-5.2", contextWindow: 1_000_000, reasoning: true, input: ["text"] },
	{ provider: "cpa-zlm", id: "glm-5.3", contextWindow: 1_000_000, reasoning: true, input: ["text"] },
	{ provider: "cpa-zlm", id: "glm-5.3-flash", contextWindow: 1_000_000, reasoning: true, input: ["text", "image"] },
	// openai-codex (10)
	{ provider: "openai-codex", id: "gpt-5.6-luna", contextWindow: 272_000, reasoning: true, input: ["text", "image"] },
	{ provider: "openai-codex", id: "gpt-5.6-sol", contextWindow: 272_000, reasoning: true, input: ["text", "image"] },
	{ provider: "openai-codex", id: "gpt-5.6-terra", contextWindow: 272_000, reasoning: true, input: ["text", "image"] },
	{ provider: "openai-codex", id: "gpt-6-astra", contextWindow: 272_000, reasoning: true, input: ["text", "image"] },
	{ provider: "openai-codex", id: "gpt-6-luna", contextWindow: 272_000, reasoning: true, input: ["text", "image"] },
	{ provider: "openai-codex", id: "gpt-6-sol", contextWindow: 272_000, reasoning: true, input: ["text", "image"] },
	{ provider: "openai-codex", id: "gpt-6.1-sol", contextWindow: 500_000, reasoning: true, input: ["text", "image"] },
	{ provider: "openai-codex", id: "gpt-6.1-terra", contextWindow: 500_000, reasoning: true, input: ["text", "image"] },
	{ provider: "openai-codex", id: "gpt-6.2-astra", contextWindow: 272_000, reasoning: true, input: ["text", "image"] },
	{ provider: "openai-codex", id: "gpt-6.2-sol", contextWindow: 500_000, reasoning: true, input: ["text", "image"] },
];

test("parseModelVersionIdentity extracts families, version tuples, and dated snapshots", () => {
	assert.deepEqual(parseModelVersionIdentity("claude-opus-4-8"), {
		familyKey: "claude-opus",
		version: [4, 8],
		isDatedSnapshot: false,
		usesDotVersion: false,
	});
	assert.deepEqual(parseModelVersionIdentity("gpt-6.2-sol"), {
		familyKey: "gpt-sol",
		version: [6, 2],
		isDatedSnapshot: false,
		usesDotVersion: true,
	});
	assert.deepEqual(parseModelVersionIdentity("deepseek-v4.1-flash-1017"), {
		familyKey: "deepseek-flash",
		version: [4, 1],
		isDatedSnapshot: true,
		usesDotVersion: true,
	});
	assert.deepEqual(parseModelVersionIdentity("deepseek-v4-1-flash"), {
		familyKey: "deepseek-flash",
		version: [4, 1],
		isDatedSnapshot: false,
		usesDotVersion: false,
	});
	assert.ok(compareVersionTuples([5], [5, 5]) < 0);
	assert.ok(compareVersionTuples([4, 8], [5]) < 0);
	assert.ok(compareVersionTuples([6, 2], [6, 1]) > 0);
});

test("pruneLegacyModels removes superseded versions, hyphen duplicates, and dated snapshots across all 5 providers", () => {
	const pruned = pruneLegacyModels(LIVE_SNAPSHOT_MODELS);
	const byProvider = new Map<string, string[]>();
	for (const model of pruned) {
		const list = byProvider.get(model.provider) ?? [];
		list.push(model.id);
		byProvider.set(model.provider, list);
	}

	assert.deepEqual(byProvider.get("claude-bridge"), [
		"claude-fable-5-2",
		"claude-haiku-5-5",
		"claude-opus-5-5",
		"claude-sonnet-5-5",
	]);
	assert.deepEqual(byProvider.get("openai-codex"), [
		"gpt-6-luna",
		"gpt-6.1-terra",
		"gpt-6.2-astra",
		"gpt-6.2-sol",
	]);
	assert.deepEqual(byProvider.get("cpa-deepseek"), [
		"deepseek-flash",
		"deepseek-v4-pro",
		"deepseek-v4.1-flash",
	]);
	assert.deepEqual(byProvider.get("cpa-zlm"), ["glm-5.3", "glm-5.3-flash"]);
	assert.deepEqual(byProvider.get("antigravity"), [
		"claude-opus-5-5",
		"claude-sonnet-5-5",
		"gemini-4-carbon",
		"gemini-4-hydrogen",
		"gemini-4-neon",
	]);
});

test("pruneLegacyModels preserves an archived model when it is the active session model", () => {
	const pruned = pruneLegacyModels(LIVE_SNAPSHOT_MODELS, {
		keepActive: { provider: "claude-bridge", id: "claude-opus-4-8" },
	});
	const claudeIds = pruned
		.filter((model) => model.provider === "claude-bridge")
		.map((model) => model.id);
	assert.ok(claudeIds.includes("claude-opus-4-8"));
	assert.ok(!claudeIds.includes("claude-opus-4-7"));
});

test("buildProviderGroups orders providers and sorts models cleanly within each provider", () => {
	const groups = buildProviderGroups(LIVE_SNAPSHOT_MODELS, {
		activeModel: { provider: "antigravity", id: "gemini-4-neon" },
	});
	assert.deepEqual(
		groups.map((g) => g.displayName),
		["Claude", "Antigravity", "Codex", "cpa-deepseek", "cpa-zlm"],
	);
	assert.equal(groups[1]?.hasActiveModel, true);
	assert.deepEqual(
		groups[0]?.models.map((m) => m.id),
		[
			"claude-opus-5-5",
			"claude-sonnet-5-5",
			"claude-haiku-5-5",
			"claude-fable-5-2",
		],
	);
	assert.deepEqual(
		groups[1]?.models.map((m) => m.id),
		[
			"gemini-4-neon",
			"gemini-4-hydrogen",
			"gemini-4-carbon",
			"claude-opus-5-5",
			"claude-sonnet-5-5",
		],
	);
	assert.deepEqual(
		groups[2]?.models.map((m) => m.id),
		["gpt-6.2-sol", "gpt-6.2-astra", "gpt-6.1-terra", "gpt-6-luna"],
	);
});

test("resolveModelCommandIntent supports empty query, provider alias jump, single-provider model jump, exact match, and --all", () => {
	const empty = resolveModelCommandIntent(undefined, LIVE_SNAPSHOT_MODELS, {
		activeModel: { provider: "openai-codex", id: "gpt-6.2-sol" },
	});
	assert.equal(empty.kind, "open");
	assert.deepEqual(empty.initialView, { level: "providers", query: "", selectedIndex: 2 });

	const providerJump = resolveModelCommandIntent("claude", LIVE_SNAPSHOT_MODELS, {
		activeModel: { provider: "claude-bridge", id: "claude-sonnet-5-5" },
	});
	assert.equal(providerJump.kind, "open");
	assert.deepEqual(providerJump.initialView, {
		level: "models",
		providerId: "claude-bridge",
		query: "",
		selectedIndex: 1,
	});

	const exactMatch = resolveModelCommandIntent("gemini-4-neon", LIVE_SNAPSHOT_MODELS);
	assert.equal(exactMatch.kind, "select");
	assert.equal(exactMatch.model.provider, "antigravity");
	assert.equal(exactMatch.model.id, "gemini-4-neon");

	const exactArchived = resolveModelCommandIntent("claude-bridge/claude-opus-4-8", LIVE_SNAPSHOT_MODELS);
	assert.equal(exactArchived.kind, "select");
	assert.equal(exactArchived.model.id, "claude-opus-4-8");

	const singleProviderFilter = resolveModelCommandIntent("terra", LIVE_SNAPSHOT_MODELS);
	assert.equal(singleProviderFilter.kind, "open");
	assert.deepEqual(singleProviderFilter.initialView, {
		level: "models",
		providerId: "openai-codex",
		query: "terra",
		selectedIndex: 0,
	});

	const showAll = resolveModelCommandIntent("--all claude", LIVE_SNAPSHOT_MODELS);
	assert.equal(showAll.kind, "open");
	assert.equal(showAll.showAll, true);
	assert.equal(showAll.initialView.level, "models");
});

test("filterProviderGroups, filterModelsInGroup, and formatContextWindow behave cleanly", () => {
	const groups = buildProviderGroups(LIVE_SNAPSHOT_MODELS);
	assert.deepEqual(
		filterProviderGroups(groups, "agy").map((g) => g.providerId),
		["antigravity"],
	);
	assert.deepEqual(
		filterProviderGroups(groups, "glm").map((g) => g.providerId),
		["cpa-zlm"],
	);
	const claudeGroup = groups[0]!;
	assert.deepEqual(
		filterModelsInGroup(claudeGroup, "sonnet").map((m) => m.id),
		["claude-sonnet-5-5"],
	);
	assert.equal(formatContextWindow(1_000_000), "1M");
	assert.equal(formatContextWindow(200_000), "200K");
	assert.equal(formatContextWindow(undefined), "");
});
