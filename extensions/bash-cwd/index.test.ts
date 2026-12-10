import assert from "node:assert/strict";
import test from "node:test";
import { createFakeCtx, createFakePi } from "../../test/support/fake-pi.ts";

import extension, { CWD_RULE } from "./index.ts";

const CWD = "/home/arul/repos/pi";

function setup(sections: Record<string, string>, selectedTools: string[]) {
	const fake = createFakePi();
	extension(fake.api);
	const holder = createFakeCtx({ cwd: CWD });
	const systemPromptOptions = { sections, selectedTools };
	const fire = () =>
		fake.fireEvent("before_agent_start", { type: "before_agent_start", systemPromptOptions }, holder.ctx);
	return { fire, sections };
}

test("the rule lands in its own prompt section", async () => {
	const { fire, sections } = setup({ docs: "<docs>keep me</docs>" }, ["read", "bash"]);
	await fire();
	assert.deepEqual(sections, { docs: "<docs>keep me</docs>", "bash-cwd": CWD_RULE });
});

test("a run whose tools leave bash out gets no rule about bash", async () => {
	const { fire, sections } = setup({}, ["read", "edit"]);
	await fire();
	assert.deepEqual(sections, {});
});

test("a second run leaves the section as it was", async () => {
	const { fire, sections } = setup({}, ["bash"]);
	await fire();
	await fire();
	assert.deepEqual(sections, { "bash-cwd": CWD_RULE });
});
