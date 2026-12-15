import assert from "node:assert/strict";
import { test } from "node:test";
import { buildProviderGroups } from "../model-picker/picker.ts";
import { loadKnownModels, toModelConfigs } from "./models.ts";

const model = "deepseek-v4.1-flash-1214";
const direct = `kd-99/${model}`;
const routed = `kedaya/${model}`;

test("Kedaya IDs retain their wire names and use the DeepSeek model capabilities", () => {
	const known = loadKnownModels();
	const ids = [direct, routed, model];
	const configs = toModelConfigs(ids, known);
	assert.deepEqual(configs.map(c => c.id), ids);
	for (const c of configs) {
		assert.equal(c.contextWindow, 1_000_000);
		assert.equal(c.maxTokens, 384_000);
		assert.equal(c.reasoning, true);
		assert.deepEqual(c.input, ["text", "image"]);
	}
	assert.equal(configs[0]?.rank, 1);
	assert.equal(configs[1]?.rank, undefined);
	const [unknown] = toModelConfigs(["kedaya/deepseek-v4.1-flash-9999"], known);
	assert.equal(unknown?.contextWindow, 128_000);
});

test("CPA models pin pooled sessions and send the prompt cache key", () => {
	const configs = toModelConfigs(["gpt-6.3-astra", "kedaya/deepseek-v4.1-flash-9999"], loadKnownModels());
	assert.equal(configs.length, 2);
	for (const config of configs) {
		const compat: unknown = config.compat;
		assert.ok(compat && typeof compat === "object");
		assert.equal("sendSessionAffinityHeaders" in compat ? compat.sendSessionAffinityHeaders : undefined, true);
		assert.equal("sessionAffinityFormat" in compat ? compat.sessionAffinityFormat : undefined, "openai");
		assert.equal("promptCacheKeyMode" in compat ? compat.promptCacheKeyMode : undefined, "enabled");
	}
});

test("picker prefers the routed alias only when the same account has it", () => {
	const models = [direct, routed].map(id => ({ id, provider: "cpa-test" }));
	const ids = (showAll: boolean) => buildProviderGroups(models, { showAll })[0]?.models.map(m => m.id);
	assert.deepEqual(ids(false), [routed]);
	assert.deepEqual(ids(true), [routed, direct]);
	assert.equal(buildProviderGroups(models.slice(0, 1))[0]?.models[0]?.id, direct);
});
