import assert from "node:assert/strict";
import { test } from "node:test";
import { isExternalHarnessProvider } from "./external-harness.ts";

test("external harness providers own their prompt", () => {
	assert.equal(isExternalHarnessProvider("antigravity"), true);
	assert.equal(isExternalHarnessProvider("claude-bridge"), true);
});

test("Pi-owned providers receive Pi prompt blocks", () => {
	for (const provider of ["openai-codex", "cpa-oss", "cpa-cheap-claude", "magpie", undefined]) {
		assert.equal(isExternalHarnessProvider(provider), false);
	}
});
