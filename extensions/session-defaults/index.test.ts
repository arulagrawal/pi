import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { readSessionDefaults, sessionDefaultsPath, writeSessionDefaults } from "../../lib/session-defaults.ts";
import { createFakeCtx, createFakePi, type FakeModel } from "../../test/support/fake-pi.ts";

import * as extension from "./index.ts";

const CLAUDE = { provider: "claude-bridge", id: "claude-sonnet-5-5", reasoning: true };
const CODEX = { provider: "openai-codex", id: "gpt-5.6-luna", reasoning: true };
const AGY = { provider: "antigravity", id: "gemini-4-neon", reasoning: true };

function setup(
	t: test.TestContext,
	options: {
		model?: FakeModel;
		models?: readonly FakeModel[];
		thinkingLevel?: string;
	} = {},
) {
	const agentDir = mkdtempSync(join(tmpdir(), "pi-session-defaults-glue-"));
	const previous = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = agentDir;
	t.after(() => {
		if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previous;
		rmSync(agentDir, { recursive: true, force: true });
	});

	const fake = createFakePi({ thinkingLevel: options.thinkingLevel ?? "medium" });
	extension.default(fake.api);
	const holder = createFakeCtx({
		cwd: "/home/arul/repos/pi",
		model: options.model ?? CLAUDE,
		thinkingLevel: options.thinkingLevel ?? "medium",
		models: options.models ?? [CLAUDE, CODEX, AGY],
	});
	return { fake, holder, ctx: holder.ctx, agentDir, store: sessionDefaultsPath(agentDir) };
}

function fireNewSession(
	fake: ReturnType<typeof createFakePi>,
	ctx: ExtensionContext,
	reason: "new" | "startup" | "resume" = "new",
): Promise<unknown[]> {
	return fake.fireEvent(
		"session_start",
		{ type: "session_start", reason, previousSessionFile: "/tmp/prev.jsonl" },
		ctx,
	);
}

test("/new restores the model and effort that were selected before the reset", async (t) => {
	const { fake, ctx, store } = setup(t, { thinkingLevel: "medium" });
	writeSessionDefaults(store, {
		model: { provider: CODEX.provider, id: CODEX.id },
		thinkingLevel: "high",
	});

	await fireNewSession(fake, ctx);

	assert.deepEqual(fake.setModelCalls, [CODEX]);
	assert.equal(fake.thinkingLevel, "high");
});

test("/new keeps the current selection when nothing was stored yet", async (t) => {
	const { fake, ctx, store } = setup(t);

	await fireNewSession(fake, ctx);

	assert.deepEqual(fake.setModelCalls, []);
	assert.equal(fake.thinkingLevel, "medium");
	assert.deepEqual(readSessionDefaults(store).model, { provider: CLAUDE.provider, id: CLAUDE.id });
});

test("/new skips a model that is no longer available and heals the store", async (t) => {
	const { fake, ctx, store } = setup(t, { model: AGY, models: [CLAUDE, AGY] });
	writeSessionDefaults(store, { model: { provider: "gone", id: "deleted-model" }, thinkingLevel: "low" });

	await fireNewSession(fake, ctx);

	assert.deepEqual(fake.setModelCalls, []);
	assert.deepEqual(readSessionDefaults(store).model, { provider: AGY.provider, id: AGY.id });
});

test("model_select records the newly selected model", async (t) => {
	const { fake, ctx, store } = setup(t);

	await fake.fireEvent(
		"model_select",
		{ type: "model_select", model: CODEX, previousModel: CLAUDE, source: "set" },
		ctx,
	);

	assert.deepEqual(readSessionDefaults(store), { model: { provider: CODEX.provider, id: CODEX.id } });
});

test("thinking_level_select records the newly selected effort", async (t) => {
	const { fake, ctx, store } = setup(t);

	await fake.fireEvent(
		"thinking_level_select",
		{ type: "thinking_level_select", level: "xhigh", previousLevel: "medium" },
		ctx,
	);

	assert.deepEqual(readSessionDefaults(store), { thinkingLevel: "xhigh" });
});

test("resume does not replay the store but records the session's own selection", async (t) => {
	const { fake, ctx, store } = setup(t, { model: AGY, thinkingLevel: "minimal" });
	writeSessionDefaults(store, {
		model: { provider: CODEX.provider, id: CODEX.id },
		thinkingLevel: "xhigh",
	});

	await fireNewSession(fake, ctx, "resume");

	assert.deepEqual(fake.setModelCalls, []);
	assert.equal(fake.thinkingLevel, "minimal");
	assert.deepEqual(readSessionDefaults(store), {
		model: { provider: AGY.provider, id: AGY.id },
		thinkingLevel: "minimal",
	});
});

test("/new leaves the mode and other stored fields untouched", async (t) => {
	const { fake, ctx, store } = setup(t);
	writeSessionDefaults(store, { mode: "poteto", thinkingLevel: "high" });

	await fireNewSession(fake, ctx);

	assert.deepEqual(readSessionDefaults(store), {
		mode: "poteto",
		thinkingLevel: "high",
		model: { provider: CLAUDE.provider, id: CLAUDE.id },
	});
});