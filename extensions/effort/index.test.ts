import assert from "node:assert/strict";
import test from "node:test";
import { createFakeCtx, createFakePi } from "../../test/support/fake-pi.ts";
import * as extension from "./index.ts";

const CLAUDE_MODEL = { provider: "claude-bridge", id: "claude-sonnet-5-5", reasoning: true };

function setup(options: { hasUI?: boolean; selectAnswers?: readonly (string | undefined)[] } = {}) {
	const fake = createFakePi({ thinkingLevel: "medium" });
	(extension.default as (pi: unknown) => void)(fake.api);
	const holder = createFakeCtx({ hasUI: options.hasUI ?? true, model: CLAUDE_MODEL, selectAnswers: options.selectAnswers });
	return { fake, holder, ctx: holder.ctx };
}

test("a level name sets the effort", async () => {
	const { fake, holder, ctx } = setup();
	await fake.fireCommand("effort", "high", ctx);
	assert.equal(fake.thinkingLevel, "high");
	assert.equal(holder.notifications.at(-1)?.message, "Effort set to high.");
});

test("aliases are accepted", async () => {
	const { fake, ctx } = setup();
	await fake.fireCommand("effort", "med", ctx);
	assert.equal(fake.thinkingLevel, "medium");
});

test("an unknown level is rejected and the valid ones are listed", async () => {
	const { fake, holder, ctx } = setup();
	await fake.fireCommand("effort", "turbo", ctx);
	assert.equal(holder.notifications.at(-1)?.level, "warning");
	assert.match(holder.notifications.at(-1)?.message ?? "", /Unknown effort 'turbo'/);
	assert.equal(fake.thinkingLevel, "medium");
});

test("without arguments and without a UI it reports the current level", async () => {
	const { fake, holder, ctx } = setup({ hasUI: false });
	await fake.fireCommand("effort", "", ctx);
	assert.match(holder.notifications.at(-1)?.message ?? "", /Current effort: medium/);
	assert.equal(holder.selectCalls.length, 0);
});

test("without arguments it opens a picker that marks the current level", async () => {
	const { fake, holder, ctx } = setup({ selectAnswers: [undefined] });
	await fake.fireCommand("effort", "", ctx);
	assert.equal(holder.selectCalls.length, 1);
	assert.ok(holder.selectCalls[0]?.options.includes("medium (current)"));
	assert.equal(fake.thinkingLevel, "medium");
});

test("the level chosen in the picker is applied", async () => {
	const { fake, ctx } = setup({ selectAnswers: ["high (current)"] });
	await fake.fireCommand("effort", "", ctx);
	assert.equal(fake.thinkingLevel, "high");
});
