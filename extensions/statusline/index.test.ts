import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import {
	createFakeCtx,
	createFakeFooterData,
	createFakePi,
	createFakeTheme,
	createFakeTui,
	type FakeModel,
} from "../../test/support/fake-pi.ts";
import type { QuotaCacheDoc } from "./quota.ts";

import * as extension from "./index.ts";

const NOW_SECONDS = Math.floor(Date.now() / 1000);

// Reset timestamps must sit in the future, otherwise the window counts as expired.
const ANTHROPIC_HEADERS = {
	"anthropic-ratelimit-unified-5h-utilization": "0.32",
	"anthropic-ratelimit-unified-5h-reset": String(NOW_SECONDS + 2 * 3600 + 24 * 60),
	"anthropic-ratelimit-unified-7d-utilization": "0.27",
	"anthropic-ratelimit-unified-7d-reset": String(NOW_SECONDS + 5 * 86400),
};

const CODEX_HEADERS = {
	"x-codex-primary-used-percent": "41",
	"x-codex-secondary-used-percent": "12",
};

interface Harness {
	readonly fake: ReturnType<typeof createFakePi>;
	readonly holder: ReturnType<typeof createFakeCtx>;
	readonly ctx: ExtensionContext;
	readonly agentDir: string;
	readonly theme: Theme;
}

function setup(
	t: test.TestContext,
	options: {
		models?: readonly FakeModel[];
		hasUI?: boolean;
		model?: FakeModel;
		branch?: string;
		cacheBytes?: string;
	} = {},
): Harness {
	const agentDir = mkdtempSync(join(tmpdir(), "pi-statusline-glue-"));
	const previous = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = agentDir;
	t.after(() => {
		if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previous;
		rmSync(agentDir, { recursive: true, force: true });
	});
	if (options.cacheBytes !== undefined) {
		mkdirSync(join(agentDir, "cache"), { recursive: true });
		writeFileSync(join(agentDir, "cache", "quota-usage.json"), options.cacheBytes, "utf8");
	}

	const fake = createFakePi();
	extension.default(fake.api);
	const holder = createFakeCtx({
		cwd: "/home/arul/repos/pi",
		hasUI: options.hasUI ?? true,
		model: options.model ?? { provider: "claude-bridge", id: "claude-sonnet-5-5", reasoning: true },
		models: [],
		contextPercent: 37,
	});
	return { fake, holder, ctx: holder.ctx, agentDir, theme: createFakeTheme() };
}

function mountFooter(harness: Harness, branch = "main"): {
	render: (width?: number) => string;
	dispose: () => void;
	footerData: ReturnType<typeof createFakeFooterData>;
} {
	assert.equal(harness.holder.footerCalls.length, 1, "extension must install exactly one footer");
	const footerData = createFakeFooterData(branch);
	const component = harness.holder.footerCalls[0]!(createFakeTui(160), harness.theme, footerData);
	return {
		render: (width = 160) => component.render(width).map((line) => line.trimEnd()).join("\n"),
		dispose: () => component.dispose?.(),
		footerData,
	};
}

function readQuotaCache(agentDir: string): QuotaCacheDoc | undefined {
	try {
		return JSON.parse(
			readFileSync(join(agentDir, "cache", "quota-usage.json"), "utf8"),
		) as QuotaCacheDoc;
	} catch {
		return undefined;
	}
}

test("session_start installs a footer only when the UI is available", async (t) => {
	const headless = setup(t, { hasUI: false });
	await headless.fake.fireEvent("session_start", {}, headless.ctx);
	assert.equal(headless.holder.footerCalls.length, 0, "headless sessions must not install a footer");

	const interactive = setup(t);
	await interactive.fake.fireEvent("session_start", {}, interactive.ctx);
	assert.equal(interactive.holder.footerCalls.length, 1);
});

test("the footer renders directory, branch, model, effort, mode, and context percentage", async (t) => {
	const harness = setup(t);
	await harness.fake.fireEvent("session_start", {}, harness.ctx);
	const footer = mountFooter(harness, "feat/tests");

	const line = footer.render();
	assert.match(line, /pi/);
	assert.match(line, /feat\/tests/);
	assert.match(line, /claude-sonnet-5-5 \(medium\)/);
	assert.match(line, /NORMAL/);
	assert.match(line, /ctx 37%/);
});

test("the footer omits effort for models without reasoning", async (t) => {
	const harness = setup(t, { model: { provider: "cpa-deepseek", id: "deepseek-v4.1-flash", reasoning: false } });
	await harness.fake.fireEvent("session_start", {}, harness.ctx);

	const line = mountFooter(harness).render();
	assert.match(line, /deepseek-v4\.1-flash(?! \()/);
	assert.doesNotMatch(line, /deepseek-v4\.1-flash \(medium\)/);
});

test("Claude rate-limit headers are cached and rendered as 5h and weekly usage", async (t) => {
	const harness = setup(t);
	await harness.fake.fireEvent("session_start", {}, harness.ctx);

	await harness.fake.fireEvent("after_provider_response", { headers: ANTHROPIC_HEADERS }, harness.ctx);

	const cached = readQuotaCache(harness.agentDir);
	assert.ok(cached, "quota cache must be written");
	assert.equal(cached!.claude?.fiveHour?.usedPercent, 32);
	assert.equal(cached!.claude?.weekly?.usedPercent, 27);

	const line = mountFooter(harness).render();
	assert.match(line, /5h 32%/);
	assert.match(line, /wk 27%/);
});

test("a cached snapshot survives a restart and renders before any new response", async (t) => {
	const harness = setup(t);
	await harness.fake.fireEvent("session_start", {}, harness.ctx);
	await harness.fake.fireEvent("after_provider_response", { headers: ANTHROPIC_HEADERS }, harness.ctx);

	// Simulate the next launch against the same agent directory.
	const restarted = createFakePi();
	extension.default(restarted.api);
	const holder = createFakeCtx({
		cwd: "/home/arul/repos/pi",
		model: { provider: "claude-bridge", id: "claude-sonnet-5-5", reasoning: true },
		contextPercent: 5,
	});
	await restarted.fireEvent("session_start", {}, holder.ctx);

	const component = holder.footerCalls[0]!(createFakeTui(160), harness.theme, createFakeFooterData("main"));
	const line = component.render(160).join("\n").trimEnd();
	assert.match(line, /5h 32%/, "quota must be restored from the cache");
});

test("a corrupt quota cache is ignored instead of rendering NaN", async (t) => {
	const harness = setup(t, {
		cacheBytes: JSON.stringify({
			claude: {
				providerId: "claude",
				capturedAtMs: 1_700_000_000_000,
				fiveHour: { usedPercent: "not-a-number" },
				weekly: { usedPercent: 27 },
			},
			codex: "garbage",
		}),
	});
	await harness.fake.fireEvent("session_start", {}, harness.ctx);

	const line = mountFooter(harness).render();
	assert.doesNotMatch(line, /NaN/);
	assert.match(line, /wk 27%/);
});

test("Codex rate-limit headers fill the same cache slots", async (t) => {
	const harness = setup(t, { model: { provider: "openai-codex", id: "gpt-6-2-codex", reasoning: true } });
	await harness.fake.fireEvent("session_start", {}, harness.ctx);

	await harness.fake.fireEvent("after_provider_response", { headers: CODEX_HEADERS }, harness.ctx);

	const cached = readQuotaCache(harness.agentDir);
	assert.equal(cached!.codex?.fiveHour?.usedPercent, 41);
	assert.equal(cached!.codex?.weekly?.usedPercent, 12);

	assert.match(mountFooter(harness).render(), /5h 41%/);
});

test("unrelated response headers leave the quota cache untouched", async (t) => {
	const harness = setup(t);
	await harness.fake.fireEvent("session_start", {}, harness.ctx);
	await harness.fake.fireEvent("after_provider_response", { headers: { "content-type": "text/plain" } }, harness.ctx);

	assert.equal(readQuotaCache(harness.agentDir), undefined);
	assert.doesNotMatch(mountFooter(harness).render(), /5h /);
});

test("providers without quota windows render no usage segment", async (t) => {
	const harness = setup(t, { model: { provider: "antigravity", id: "gemini-4-neon", reasoning: true } });
	await harness.fake.fireEvent("session_start", {}, harness.ctx);
	await harness.fake.fireEvent("after_provider_response", { headers: ANTHROPIC_HEADERS }, harness.ctx);

	const line = mountFooter(harness).render();
	assert.doesNotMatch(line, /5h \d+%/, "antigravity must not show Claude quota it does not own");
});

test("model_select requests a footer re-render with the new model", async (t) => {
	const harness = setup(t);
	await harness.fake.fireEvent("session_start", {}, harness.ctx);
	const footer = mountFooter(harness);
	footer.render();

	// A partial model is deliberate: the footer only reads provider, id, and reasoning.
	(harness.ctx as { model?: FakeModel }).model = {
		provider: "antigravity",
		id: "gemini-4-neon",
		reasoning: true,
	};
	await harness.fake.fireEvent("model_select", {}, harness.ctx);

	assert.match(footer.render(), /gemini-4-neon/);
});

test("branch changes refresh the rendered branch", async (t) => {
	const harness = setup(t);
	await harness.fake.fireEvent("session_start", {}, harness.ctx);
	const footer = mountFooter(harness, "main");
	assert.match(footer.render(), /main/);

	footer.footerData.fireBranchChange();
	assert.match(footer.render(), /main/);
});

test("dispose unsubscribes the branch listener", async (t) => {
	const harness = setup(t);
	await harness.fake.fireEvent("session_start", {}, harness.ctx);
	const footer = mountFooter(harness);
	assert.equal(footer.footerData.listenerCount(), 1);

	footer.dispose();
	assert.equal(footer.footerData.listenerCount(), 0);
	assert.doesNotThrow(() => footer.render(), "render after dispose must not crash");
});

test("/usage explains that antigravity has no quota over ACP", async (t) => {
	const harness = setup(t, { model: { provider: "antigravity", id: "gemini-4-neon", reasoning: true } });
	await harness.fake.fireCommand("usage", "", harness.ctx);

	assert.deepEqual(
		harness.holder.notifications.map((entry) => [entry.message, entry.level]),
		[[
			"Antigravity (agy acp) does not expose 5h/weekly quota over ACP; keeping ToS-safe thin-client mode.",
			"info",
		]],
	);
});

test("/usage explains that an OSS provider has no subscription windows", async (t) => {
	const harness = setup(t, { model: { provider: "cpa-deepseek", id: "deepseek-v4.1-flash" } });
	await harness.fake.fireCommand("usage", "", harness.ctx);

	assert.deepEqual(
		harness.holder.notifications.map((entry) => entry.message),
		["Provider 'cpa-deepseek' does not expose 5h/weekly subscription windows."],
	);
});

test("/usage hints when Claude has produced no observation yet", async (t) => {
	const harness = setup(t);
	await harness.fake.fireCommand("usage", "", harness.ctx);

	assert.deepEqual(
		harness.holder.notifications.map((entry) => entry.message),
		[
			"No Claude quota observation yet. Claude Code reports 5h/weekly usage on response rate_limit_event updates.",
		],
	);
});

test("/usage reports both windows with reset timers once a snapshot exists", async (t) => {
	const harness = setup(t);
	await harness.fake.fireEvent("session_start", {}, harness.ctx);
	await harness.fake.fireEvent("after_provider_response", { headers: ANTHROPIC_HEADERS }, harness.ctx);

	await harness.fake.fireCommand("usage", "", harness.ctx);

	const message = harness.holder.notifications.at(-1)!.message;
	assert.match(message, /^Usage \(claude-bridge\):/);
	assert.match(message, /5h: 32% used/);
	assert.match(message, /wk: 27% used/);
	assert.match(message, /resets in /);
});

test("/usage does not hit the network when Codex has no credentials", async (t) => {
	const harness = setup(t, { model: { provider: "openai-codex", id: "gpt-6-2-codex", reasoning: true } });
	const fetchCalls: string[] = [];
	const originalFetch = globalThis.fetch;
	globalThis.fetch = (async (input: unknown) => {
		fetchCalls.push(String(input));
		throw new Error("network disabled in tests");
	}) as typeof fetch;
	t.after(() => {
		globalThis.fetch = originalFetch;
	});

	await harness.fake.fireCommand("usage", "", harness.ctx);

	assert.deepEqual(fetchCalls, [], "no credentials means no usage poll");
	assert.match(harness.holder.notifications.at(-1)!.message, /No Codex quota observation yet/);
});