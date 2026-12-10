import assert from "node:assert/strict";
import test from "node:test";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { COLLAPSED_THINKING_LABEL } from "./label.ts";
import { createFakePi } from "../../test/support/fake-pi.ts";

import * as extension from "./index.ts";

test("session start sets the collapsed thinking label for any model", async () => {
	const fake = createFakePi();
	extension.default(fake.api);
	const labels: (string | undefined)[] = [];
	// A minimal host context: only the members this extension reads.
	const ctx = { hasUI: true, ui: { setHiddenThinkingLabel: (l?: string) => labels.push(l) } } as unknown as ExtensionContext;
	await fake.fireEvent("session_start", {}, ctx);
	assert.deepEqual(labels, [COLLAPSED_THINKING_LABEL]);
});

test("label is distinct from the tool call shape", () => {
	assert.ok(!COLLAPSED_THINKING_LABEL.includes("●"));
	assert.ok(!COLLAPSED_THINKING_LABEL.includes("ctrl+o"));
});

test("headless sessions skip the label", async () => {
	const fake = createFakePi();
	extension.default(fake.api);
	// A minimal host context: only the members this extension reads.
	await fake.fireEvent("session_start", {}, { hasUI: false, ui: {} } as unknown as ExtensionContext);
});
