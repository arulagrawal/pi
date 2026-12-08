import assert from "node:assert/strict";
import test from "node:test";
import { COLLAPSED_THINKING_LABEL } from "../src/thinking-label.ts";
import { createFakePi } from "./support/fake-pi.ts";
import { loadExtension } from "./support/pi-runtime.ts";

const extension = await loadExtension("thinking-collapse");

test("session start sets the collapsed thinking label for any model", async () => {
	const fake = createFakePi();
	(extension.default as (pi: unknown) => void)(fake.api);
	const labels: (string | undefined)[] = [];
	const ctx = { hasUI: true, ui: { setHiddenThinkingLabel: (l?: string) => labels.push(l) } };
	await fake.fireEvent("session_start", {}, ctx);
	assert.deepEqual(labels, [COLLAPSED_THINKING_LABEL]);
});

test("label is distinct from the tool call shape", () => {
	assert.ok(!COLLAPSED_THINKING_LABEL.includes("●"));
	assert.ok(!COLLAPSED_THINKING_LABEL.includes("ctrl+o"));
});

test("headless sessions skip the label", async () => {
	const fake = createFakePi();
	(extension.default as (pi: unknown) => void)(fake.api);
	await fake.fireEvent("session_start", {}, { hasUI: false, ui: {} });
});
