import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createFakeCtx, createFakePi } from "./support/fake-pi.ts";
import { loadExtension } from "./support/pi-runtime.ts";

const extension = await loadExtension("cpa-provider");

const CPA_ENV_KEYS = [
	"CPA_BASE_URL",
	"CPA_PRIMARY_API_KEY",
	"CPA_API_KEY",
	"CPA_OSS_API_KEY",
	"CPA_ALLOW_ANTIGRAVITY_PROXY",
	"CPA_ALLOW_CLAUDE_PROXY",
	"CPA_ALLOW_CODEX_PROXY",
] as const;

const LIVE_PAYLOAD = {
	object: "list",
	data: [
		{ id: "deepseek-v4-pro", owned_by: "deepseek" },
		{ id: "deepseek-v4.1-flash", owned_by: "deepseek" },
		// Subscription models must never be routed through the proxy.
		{ id: "claude-sonnet-5-5", owned_by: "anthropic" },
		{ id: "gemini-4-neon", owned_by: "google" },
		{ id: "gpt-6.2-codex", owned_by: "openai" },
		{ id: "gpt-image-1", owned_by: "openai" },
	],
};

interface Harness {
	readonly fake: ReturnType<typeof createFakePi>;
	readonly holder: ReturnType<typeof createFakeCtx>;
	readonly ctx: any;
	readonly agentDir: string;
	readonly cachePath: string;
}

async function setup(
	t: test.TestContext,
	options: {
		env?: Partial<Record<(typeof CPA_ENV_KEYS)[number], string>>;
		fetch?: (url: string) => Promise<any>;
		agentDir?: string;
	} = {},
): Promise<Harness> {
	const agentDir = options.agentDir ?? mkdtempSync(join(tmpdir(), "pi-cpa-glue-"));
	const previousEnv = new Map<string, string | undefined>();
	for (const key of CPA_ENV_KEYS) {
		previousEnv.set(key, process.env[key]);
		delete process.env[key];
	}
	const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = agentDir;
	for (const [key, value] of Object.entries(options.env ?? {})) process.env[key] = value;

	const originalFetch = globalThis.fetch;
	globalThis.fetch = (async (input: any) => {
		if (!options.fetch) throw new Error("network disabled in tests");
		return options.fetch(String(input));
	}) as typeof fetch;

	t.after(() => {
		globalThis.fetch = originalFetch;
		for (const [key, value] of previousEnv) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
		if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
		rmSync(agentDir, { recursive: true, force: true });
	});

	const fake = createFakePi();
	const holder = createFakeCtx({ hasUI: true });
	await (extension.default as (pi: unknown) => Promise<void>)(fake.api);
	return { fake, holder, ctx: holder.ctx, agentDir, cachePath: join(agentDir, "cache", "cpa-models.json") };
}

function jsonResponse(payload: unknown): any {
	return { ok: true, status: 200, json: async () => payload };
}

function modelIds(config: any): string[] {
	return (config?.models ?? []).map((model: any) => String(model.id ?? model.model));
}

test("without configuration no proxy providers are registered", async (t) => {
	const { fake, holder, ctx } = await setup(t);

	assert.equal(fake.providers.size, 0);
	await fake.fireCommand("cpa-status", "", ctx);
	assert.equal(holder.notifications.at(-1)?.level, "warning");
	assert.match(holder.notifications.at(-1)!.message, /No CPA config found/);
	assert.match(holder.notifications.at(-1)!.message, /CPA_OSS_API_KEY/);
});

test("a live poll registers only the OSS providers", async (t) => {
	const { fake, ctx, cachePath } = await setup(t, {
		env: { CPA_BASE_URL: "https://cpa.example.test", CPA_OSS_API_KEY: "sk-test" },
		fetch: async () => jsonResponse(LIVE_PAYLOAD),
	});

	const deepseekIds = modelIds(fake.providers.get("cpa-deepseek"));
	assert.ok(deepseekIds.includes("deepseek-v4-pro"), `expected deepseek models, got ${deepseekIds.join(",")}`);
	assert.ok(deepseekIds.includes("deepseek-v4.1-flash"));

	assert.equal(fake.providers.has("cpa-claude"), false, "Claude must not be proxied");
	assert.equal(fake.providers.has("cpa-codex"), false, "Codex must not be proxied");
	assert.equal(fake.providers.has("cpa-zlm"), false, "no OSS-family GLM models means no ZLM provider");

	assert.ok(existsSync(cachePath), "a successful poll must be cached for offline startup");
	const cached = JSON.parse(readFileSync(cachePath, "utf8"));
	assert.equal(cached.baseUrl, "https://cpa.example.test");
	assert.ok(Array.isArray(cached.entries));
	await fake.fireCommand("cpa-refresh", "", ctx);
});

test("the provider config points at the proxy base URL with the OSS key", async (t) => {
	const { fake } = await setup(t, {
		env: { CPA_BASE_URL: "https://cpa.example.test/", CPA_OSS_API_KEY: "sk-test" },
		fetch: async () => jsonResponse(LIVE_PAYLOAD),
	});

	const config = fake.providers.get("cpa-deepseek");
	assert.equal(config.apiKey, "sk-test");
	assert.match(config.baseUrl, /^https:\/\/cpa\.example\.test/);
	assert.doesNotMatch(config.baseUrl, /\/$/, "base URL must not keep a trailing slash");
	assert.equal(config.api, "openai-completions");
});

test("/cpa-status reports the endpoint, key state, and ToS exclusions", async (t) => {
	const { fake, holder, ctx } = await setup(t, {
		env: { CPA_BASE_URL: "https://cpa.example.test", CPA_OSS_API_KEY: "sk-test" },
		fetch: async () => jsonResponse(LIVE_PAYLOAD),
	});

	await fake.fireCommand("cpa-status", "", ctx);

	const message = holder.notifications.at(-1)!.message;
	assert.match(message, /CPA Endpoint: https:\/\/cpa\.example\.test \(live\)/);
	assert.match(message, /cpa-deepseek \(openai-completions, key=oss:set\): \d+/);
	assert.match(message, /cpa-zlm \(openai-completions, key=oss:set\): 0/);
	assert.match(message, /ToS-excluded proxy models: antigravity:1 claude:1 codex:\d+/);
});

test("/cpa-refresh re-polls and reports counts", async (t) => {
	const { fake, holder, ctx } = await setup(t, {
		env: { CPA_BASE_URL: "https://cpa.example.test", CPA_OSS_API_KEY: "sk-test" },
		fetch: async () => jsonResponse(LIVE_PAYLOAD),
	});

	await fake.fireCommand("cpa-refresh", "", ctx);

	const message = holder.notifications.at(-1)!.message;
	assert.match(message, /CLIProxyAPI synced \(live\) from https:\/\/cpa\.example\.test/);
	assert.match(message, /cpa-deepseek:2/);
});

test("a failed poll falls back to the cached catalog", async (t) => {
	const warm = await setup(t, {
		env: { CPA_BASE_URL: "https://cpa.example.test", CPA_OSS_API_KEY: "sk-test" },
		fetch: async () => jsonResponse(LIVE_PAYLOAD),
	});
	assert.ok(readFileSync(warm.cachePath).length > 0);

	// Second launch against the same agent directory, with the network down.
	const cold = await setup(t, {
		env: { CPA_BASE_URL: "https://cpa.example.test", CPA_OSS_API_KEY: "sk-test" },
		agentDir: warm.agentDir,
	});

	const ids = modelIds(cold.fake.providers.get("cpa-deepseek"));
	assert.ok(ids.includes("deepseek-v4-pro"), "cached models must still register providers");

	await cold.fake.fireCommand("cpa-refresh", "", cold.ctx);
	assert.match(cold.holder.notifications.at(-1)!.message, /synced \(cache\)/);
});

test("a failed poll with no cache registers nothing and warns", async (t) => {
	const { fake, holder, ctx } = await setup(t, {
		env: { CPA_BASE_URL: "https://cpa.example.test", CPA_OSS_API_KEY: "sk-test" },
	});

	assert.equal(fake.providers.size, 0);
	await fake.fireCommand("cpa-refresh", "", ctx);
	assert.deepEqual(
		holder.notifications.map((entry) => entry.level),
		["warning"],
	);
});

test("a non-2xx poll response is treated as a failure", async (t) => {
	const { fake, holder, ctx } = await setup(t, {
		env: { CPA_BASE_URL: "https://cpa.example.test", CPA_OSS_API_KEY: "sk-test" },
		fetch: async () => ({ ok: false, status: 502, json: async () => ({}) }),
	});

	assert.equal(fake.providers.size, 0);
	await fake.fireCommand("cpa-status", "", ctx);
	assert.match(holder.notifications.at(-1)!.message, /HTTP 502/);
});

test("refreshModels updates the registered provider models", async (t) => {
	const payloads = [LIVE_PAYLOAD, { data: [{ id: "deepseek-v8", owned_by: "deepseek" }] }];
	const { fake } = await setup(t, {
		env: { CPA_BASE_URL: "https://cpa.example.test", CPA_OSS_API_KEY: "sk-test" },
		fetch: async () => jsonResponse(payloads.shift() ?? { data: [] }),
	});

	const config = fake.providers.get("cpa-deepseek");
	const refreshed = await config.refreshModels({ signal: undefined });

	assert.deepEqual(refreshed.map((model: any) => model.id ?? model.model), ["deepseek-v8"]);
});

test("disabling the proxy policy via env keeps subscription models blocked", async (t) => {
	const { fake } = await setup(t, {
		env: {
			CPA_BASE_URL: "https://cpa.example.test",
			CPA_PRIMARY_API_KEY: "sk-primary",
			CPA_ALLOW_CLAUDE_PROXY: "false",
		},
		fetch: async () => jsonResponse(LIVE_PAYLOAD),
	});

	assert.equal(fake.providers.has("cpa-claude"), false);
	assert.equal(fake.unregisteredProviders.includes("cpa-claude"), true);
});