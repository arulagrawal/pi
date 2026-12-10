import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
	createFakeCtx,
	createFakeKeybindings,
	createFakePi,
	createFakeTheme,
	createFakeTui,
	type FakeModel,
} from "../../test/support/fake-pi.ts";
import type { Theme } from "@earendil-works/pi-coding-agent";

import * as extension from "./index.ts";
const { initTheme } = await import("@earendil-works/pi-coding-agent");
// DynamicBorder resolves the process-wide theme, which a headless test must initialize once.
initTheme(undefined, false);

const MODELS = [
	{ provider: "claude-bridge", id: "claude-sonnet-5-5", contextWindow: 1_000_000, reasoning: true, input: ["text"] },
	{ provider: "claude-bridge", id: "claude-opus-5-5", contextWindow: 1_000_000, reasoning: true, input: ["text"] },
	{ provider: "claude-bridge", id: "claude-sonnet-4-5", contextWindow: 200_000, reasoning: true, input: ["text"] },
	{ provider: "antigravity", id: "gemini-4-neon", contextWindow: 1_000_000, reasoning: true, input: ["text"] },
	{ provider: "openai-codex", id: "gpt-6-2-codex", contextWindow: 400_000, reasoning: true, input: ["text"] },
] as const;

// The picker matches raw terminal input, not Key identifiers.
const KEY = {
	enter: "\r",
	escape: "\x1b",
	up: "\x1b[A",
	down: "\x1b[B",
	right: "\x1b[C",
	left: "\x1b[D",
	pageUp: "\x1b[5~",
	pageDown: "\x1b[6~",
	ctrlC: "\x03",
	ctrlN: "\x0e",
	ctrlP: "\x10",
	ctrlS: "\x13",
} as const;

// Pi's default selection bindings, supplied to the fake keybindings the picker reads.
const SELECT_BINDINGS = {
	"tui.select.up": [KEY.up],
	"tui.select.down": [KEY.down],
	"tui.select.pageUp": [KEY.pageUp],
	"tui.select.pageDown": [KEY.pageDown],
} as const;

const DISPLAY_NAMES = {
	"claude-bridge": "Claude",
	antigravity: "Antigravity",
	"openai-codex": "Codex",
};

interface MountedPicker {
	readonly component: { handleInput(data: string): void; render(width: number): readonly string[] };
	readonly done: (outcome: unknown) => void;
	readonly outcome: () => unknown;
	readonly notify: () => string[];
}

function withAgentDir(t: test.TestContext): string {
	const dir = mkdtempSync(join(tmpdir(), "pi-picker-glue-"));
	const previous = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = dir;
	t.after(() => {
		if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previous;
		rmSync(dir, { recursive: true, force: true });
	});
	return dir;
}

function setup(
	t: test.TestContext,
	options: {
		models?: readonly FakeModel[];
		active?: FakeModel;
		scopedModels?: readonly { readonly model: FakeModel; readonly thinkingLevel?: string }[];
	} = {},
) {
	const agentDir = withAgentDir(t);
	const fake = createFakePi();
	extension.default(fake.api);
	const holder = createFakeCtx({
		cwd: "/home/arul/repos/pi",
		model: options.active ?? { provider: "claude-bridge", id: "claude-sonnet-5-5" },
		models: options.models ?? MODELS,
		scopedModels: options.scopedModels,
		providerDisplayNames: DISPLAY_NAMES,
	});
	return { fake, agentDir, holder, ctx: holder.ctx, theme: createFakeTheme() };
}

async function mountPicker(
	holder: ReturnType<typeof createFakeCtx>,
	theme: Theme,
	options: {
		columns?: number;
		bindings?: Readonly<Record<string, readonly string[]>>;
	} = {},
): Promise<MountedPicker> {
	const call = holder.customCalls[holder.customCalls.length - 1];
	assert.ok(call, "picker must request a custom UI component");
	let latest: unknown;
	const done = (outcome: unknown) => {
		latest = outcome;
		call.resolve(outcome);
	};
	const tui = createFakeTui(options.columns ?? 100);
	const component = call.factory(
		tui,
		theme,
		createFakeKeybindings(options.bindings ?? SELECT_BINDINGS),
		done,
	);
	return {
		component,
		done,
		outcome: () => latest,
		notify: () => holder.notifications.map((entry) => entry.message),
	};
}

function selectedModelId(picker: MountedPicker): string {
	const row = picker.component
		.render(200)
		.map((line) => line.trimEnd())
		.find((line) => line.trimStart().startsWith("›"));
	assert.ok(row, "expected exactly one cursor row in the picker");
	const match = /›\s+([A-Za-z0-9._-]+)/.exec(row);
	assert.ok(match, `cursor row did not contain a model id: ${row}`);
	return match[1]!;
}

function rendered(picker: MountedPicker, width = 120): string {
	return picker.component
		.render(width)
		.map((line) => line.trimEnd())
		.join("\n");
}

test("/models warns instead of opening the picker when no models are available", async (t) => {
	const { fake, ctx, holder } = setup(t, { models: [] });
	await fake.fireCommand("models", "", ctx);
	assert.equal(holder.customCalls.length, 0);
	assert.deepEqual(
		holder.notifications.map((entry) => [entry.message, entry.level]),
		[["No models available. Run /login or configure a provider first.", "warning"]],
	);
});

test("/models is a no-op without a UI", async (t) => {
	const { fake, ctx, holder } = setup(t);
	holder.ctx.hasUI = false;
	await fake.fireCommand("models", "", ctx);
	assert.equal(holder.customCalls.length, 0);
	assert.equal(holder.notifications.length, 0);
});

test("/models with an exact provider/id switches the model directly without opening the picker", async (t) => {
	const { fake, ctx, holder } = setup(t);
	await fake.fireCommand("models", "antigravity/gemini-4-neon", ctx);

	assert.equal(holder.customCalls.length, 0);
	assert.equal(fake.setModelCalls.length, 1);
	assert.deepEqual(fake.setModelCalls[0], MODELS[3]);
	assert.deepEqual(
		holder.notifications.map((entry) => entry.message),
		["Model: antigravity/gemini-4-neon"],
	);
});

test("/models with a unique bare model id selects that model", async (t) => {
	const { fake, ctx, holder } = setup(t);
	await fake.fireCommand("models", "gpt-6-2-codex", ctx);

	assert.equal(fake.setModelCalls.length, 1);
	assert.deepEqual(fake.setModelCalls[0], MODELS[4]);
	assert.equal(holder.customCalls.length, 0);
});

test("a rejected model switch reports the failure and writes no default", async (t) => {
	const { fake, agentDir, ctx, holder } = setup(t);
	fake.setModelResult = false;
	seedSettings(agentDir, { defaultProvider: "claude-bridge", defaultModel: "claude-opus-5-5" });

	await fake.fireCommand("models", "antigravity/gemini-4-neon", ctx);

	assert.deepEqual(
		holder.notifications.map((entry) => [entry.message, entry.level]),
		[["Cannot switch to antigravity/gemini-4-neon: missing credentials.", "error"]],
	);
	assert.deepEqual(readSettings(agentDir), {
		defaultProvider: "claude-bridge",
		defaultModel: "claude-opus-5-5",
	});
});

test("/models with a provider name opens that provider submenu", async (t) => {
	const { fake, ctx, holder, theme } = setup(t);
	const promise = fake.fireCommand("models", "claude", ctx);
	const picker = await mountPicker(holder, theme);

	assert.match(rendered(picker), /← Claude/);
	assert.match(rendered(picker), /claude-sonnet-5-5/);

	picker.component.handleInput(KEY.escape);
	picker.component.handleInput(KEY.escape);
	await promise;
});

test("the default picker view lists providers and hides superseded versions", async (t) => {
	const { fake, ctx, holder, theme } = setup(t);
	const promise = fake.fireCommand("models", "", ctx);
	const picker = await mountPicker(holder, theme);

	const view = rendered(picker);
	assert.match(view, /Claude/);
	assert.match(view, /Antigravity/);
	assert.match(view, /Codex/);
	assert.doesNotMatch(view, /claude-sonnet-4-5/);

	picker.component.handleInput(KEY.ctrlC);
	await promise;
});

test("a scoped session lists only its scoped models", async (t) => {
	const { fake, ctx, holder, theme } = setup(t, {
		scopedModels: [
			{ model: MODELS[0], thinkingLevel: "high" },
			{ model: MODELS[3] },
		],
	});
	const promise = fake.fireCommand("models", "", ctx);
	const picker = await mountPicker(holder, theme);

	const view = rendered(picker);
	assert.match(view, /Claude ✓\s+1 model/);
	assert.match(view, /Antigravity\s+1 model/);
	assert.doesNotMatch(view, /Codex/, "providers outside the scope must be hidden");

	picker.component.handleInput(KEY.enter);
	const submenu = rendered(picker);
	assert.match(submenu, /claude-sonnet-5-5/);
	assert.doesNotMatch(submenu, /claude-opus-5-5/, "models outside the scope must be hidden");

	picker.component.handleInput(KEY.ctrlC);
	await promise;
});

test("--all reveals superseded versions", async (t) => {
	const { fake, ctx, holder, theme } = setup(t);
	const promise = fake.fireCommand("models", "claude --all", ctx);
	const picker = await mountPicker(holder, theme);

	const view = rendered(picker);
	assert.match(view, /claude-sonnet-4-5/);
	assert.match(view, /claude-sonnet-5-5/);

	picker.component.handleInput(KEY.ctrlC);
	await promise;
});

test("Enter opens a provider submenu, Down moves the cursor, Enter selects the cursor row", async (t) => {
	const { fake, ctx, holder, theme } = setup(t, { active: { provider: "claude-bridge", id: "claude-opus-5-5" } });
	const promise = fake.fireCommand("models", "claude", ctx);
	const picker = await mountPicker(holder, theme);

	const first = selectedModelId(picker);
	picker.component.handleInput(KEY.down);
	const second = selectedModelId(picker);
	assert.notEqual(second, first, "down must move the cursor to another model");

	picker.component.handleInput(KEY.enter);
	await promise;

	assert.equal(fake.setModelCalls.length, 1);
	assert.equal((fake.setModelCalls[0] as { id: string }).id, second);
	assert.equal(holder.notifications.at(-1)?.message, `Model: claude-bridge/${second}`);
});

test("rebound selection keys replace the default navigation keys", async (t) => {
	const { fake, ctx, holder, theme } = setup(t, { active: { provider: "claude-bridge", id: "claude-opus-5-5" } });
	const promise = fake.fireCommand("models", "claude", ctx);
	const picker = await mountPicker(holder, theme, {
		bindings: { ...SELECT_BINDINGS, "tui.select.down": ["j"], "tui.select.up": ["k"] },
	});

	const first = selectedModelId(picker);
	picker.component.handleInput(KEY.down);
	assert.equal(selectedModelId(picker), first, "the default down key stops moving once rebound");

	picker.component.handleInput("j");
	const second = selectedModelId(picker);
	assert.notEqual(second, first, "the rebound down key must move the cursor");

	picker.component.handleInput("k");
	assert.equal(selectedModelId(picker), first, "the rebound up key must move the cursor back");

	picker.component.handleInput(KEY.ctrlC);
	await promise;
});

test("PageUp/PageDown move a window and ctrl+p/ctrl+n stay fixed aliases", async (t) => {
	const many = [
		{ provider: "claude-bridge", id: "claude-family-00" },
		{ provider: "claude-bridge", id: "claude-family-01" },
		{ provider: "claude-bridge", id: "claude-family-02" },
		{ provider: "claude-bridge", id: "claude-family-03" },
		{ provider: "claude-bridge", id: "claude-family-04" },
		{ provider: "claude-bridge", id: "claude-family-05" },
		{ provider: "claude-bridge", id: "claude-family-06" },
		{ provider: "claude-bridge", id: "claude-family-07" },
		{ provider: "claude-bridge", id: "claude-family-08" },
		{ provider: "claude-bridge", id: "claude-family-09" },
		{ provider: "claude-bridge", id: "claude-family-10" },
		{ provider: "claude-bridge", id: "claude-family-11" },
	] as const;
	const { fake, ctx, holder, theme } = setup(t, { models: many });
	const promise = fake.fireCommand("models", "claude --all", ctx);
	const picker = await mountPicker(holder, theme);

	assert.match(rendered(picker), /\(1\/12\)/);
	picker.component.handleInput(KEY.pageDown);
	assert.match(rendered(picker), /\(11\/12\)/, "PageDown must move a full window");
	picker.component.handleInput(KEY.pageUp);
	assert.match(rendered(picker), /\(1\/12\)/, "PageUp must move a full window back");
	picker.component.handleInput(KEY.ctrlN);
	assert.match(rendered(picker), /\(2\/12\)/, "ctrl+n must remain a down alias");
	picker.component.handleInput(KEY.ctrlP);
	assert.match(rendered(picker), /\(1\/12\)/, "ctrl+p must remain an up alias");

	picker.component.handleInput(KEY.ctrlC);
	await promise;
});

test("Ctrl+S persists the selection as the default model", async (t) => {
	const { fake, agentDir, ctx, holder, theme } = setup(t);
	seedSettings(agentDir, { compaction: { enabled: true } });
	const promise = fake.fireCommand("models", "antigravity", ctx);
	const picker = await mountPicker(holder, theme);

	picker.component.handleInput(KEY.ctrlS);
	await promise;

	assert.deepEqual(fake.setModelCalls[0], MODELS[3]);
	assert.equal(readSettings(agentDir).defaultProvider, "antigravity");
	assert.equal(readSettings(agentDir).defaultModel, "gemini-4-neon");
	assert.deepEqual(readSettings(agentDir).compaction, { enabled: true }, "unrelated settings must survive");
	assert.equal(holder.notifications.at(-1)?.message, "Default model: antigravity/gemini-4-neon");
});

test("Ctrl+S reports a warning when the default cannot be saved", async (t) => {
	const { fake, agentDir, ctx, holder, theme } = setup(t);
	// A file at the settings path makes the write fail without removing the directory.
	writeFileSync(join(agentDir, "settings.json"), "", "utf8");
	rmSync(join(agentDir, "settings.json"));
	const blockingDir = join(agentDir, "settings.json");
	const { mkdirSync } = await import("node:fs");
	mkdirSync(blockingDir);

	const promise = fake.fireCommand("models", "antigravity", ctx);
	const picker = await mountPicker(holder, theme);
	picker.component.handleInput(KEY.ctrlS);
	await promise;

	assert.deepEqual(
		holder.notifications.at(-1),
		{ message: "Model: antigravity/gemini-4-neon (failed to save default)", level: "warning" },
	);
});

test("Esc backs out of a provider submenu and cancels from the provider list", async (t) => {
	const { fake, ctx, holder, theme } = setup(t);
	const promise = fake.fireCommand("models", "claude", ctx);
	const picker = await mountPicker(holder, theme);

	picker.component.handleInput(KEY.escape);
	assert.match(rendered(picker), /Select provider/, "Esc must return to the provider list");

	picker.component.handleInput(KEY.escape);
	await promise;

	assert.equal(fake.setModelCalls.length, 0, "cancelling must not switch models");
	assert.deepEqual(picker.outcome(), { kind: "cancel" });
});

test("Ctrl+C cancels from the provider list", async (t) => {
	const { fake, ctx, holder, theme } = setup(t);
	const promise = fake.fireCommand("models", "", ctx);
	const picker = await mountPicker(holder, theme);

	picker.component.handleInput(KEY.ctrlC);
	await promise;

	assert.deepEqual(picker.outcome(), { kind: "cancel" });
	assert.equal(fake.setModelCalls.length, 0);
});

test("Ctrl+C cancels from inside a provider submenu", async (t) => {
	const { fake, ctx, holder, theme } = setup(t, { active: { provider: "claude-bridge", id: "claude-opus-5-5" } });
	const promise = fake.fireCommand("models", "", ctx);
	const picker = await mountPicker(holder, theme);

	picker.component.handleInput(KEY.enter);
	assert.match(rendered(picker), /← Claude/, "Enter must open the provider submenu");
	picker.component.handleInput(KEY.ctrlC);
	await promise;

	assert.deepEqual(picker.outcome(), { kind: "cancel" });
	assert.equal(fake.setModelCalls.length, 0);
});

test("typing filters the visible provider list", async (t) => {
	const { fake, ctx, holder, theme } = setup(t);
	const promise = fake.fireCommand("models", "", ctx);
	const picker = await mountPicker(holder, theme);

	for (const character of "codex") picker.component.handleInput(character);
	const view = rendered(picker);
	assert.match(view, /Codex/);
	assert.doesNotMatch(view, /Antigravity/, "non-matching providers must be filtered out");

	picker.component.handleInput(KEY.ctrlC);
	await promise;
});

test("a second /models while the picker is open does not stack pickers", async (t) => {
	const { fake, ctx, holder, theme } = setup(t);
	const first = fake.fireCommand("models", "", ctx);
	const picker = await mountPicker(holder, theme);

	await fake.fireCommand("models", "", ctx);
	assert.equal(holder.customCalls.length, 1, "re-entrant opens must be ignored");

	picker.component.handleInput(KEY.ctrlC);
	await first;

	void fake.fireCommand("models", "", ctx);
	assert.equal(holder.customCalls.length, 2, "the guard must clear once the picker closes");

	const reopened = await mountPicker(holder, theme);
	reopened.component.handleInput(KEY.ctrlC);
});

test("the model-picker event marks itself handled only when a UI context exists", async (t) => {
	const { fake, ctx, holder, theme } = setup(t);

	const withoutCtx = { query: undefined, handled: false };
	fake.emitEvent("arul:open-model-picker", withoutCtx);
	assert.equal(withoutCtx.handled, false);
	assert.equal(holder.customCalls.length, 0);

	await fake.fireEvent("session_start", {}, ctx);

	const withCtx = { query: "codex", ctx, handled: false };
	fake.emitEvent("arul:open-model-picker", withCtx);
	assert.equal(withCtx.handled, true);
	assert.equal(holder.customCalls.length, 1);

	const picker = await mountPicker(holder, theme);
	assert.match(rendered(picker), /Codex/);
	picker.component.handleInput(KEY.ctrlC);
});

test("the active model is marked in the provider list", async (t) => {
	const { fake, ctx, holder, theme } = setup(t, {
		active: { provider: "openai-codex", id: "gpt-6-2-codex" },
	});
	const promise = fake.fireCommand("models", "", ctx);
	const picker = await mountPicker(holder, theme);

	assert.match(rendered(picker), /✓/);
	picker.component.handleInput(KEY.ctrlC);
	await promise;
});

test("the configured default model is badged in the provider submenu", async (t) => {
	const { fake, agentDir, ctx, holder, theme } = setup(t);
	seedSettings(agentDir, { defaultProvider: "claude-bridge", defaultModel: "claude-opus-5-5" });

	const promise = fake.fireCommand("models", "claude", ctx);
	const picker = await mountPicker(holder, theme);

	assert.match(rendered(picker), /claude-opus-5-5\s+\(default\)/);
	picker.component.handleInput(KEY.ctrlC);
	await promise;
});

test("ctrl+l shortcut opens the same grouped picker", async (t) => {
	const { fake, ctx, holder, theme } = setup(t);
	const promise = fake.fireShortcut("ctrl+l", ctx);
	const picker = await mountPicker(holder, theme);

	assert.match(rendered(picker), /Select provider/);
	picker.component.handleInput(KEY.ctrlC);
	await promise;
});

function seedSettings(agentDir: string, value: Record<string, unknown>): void {
	writeFileSync(join(agentDir, "settings.json"), `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function readSettings(agentDir: string): Record<string, unknown> {
	return JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8")) as Record<string, unknown>;
}