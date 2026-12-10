import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
	parseSessionDefaults,
	readSessionDefaults,
	SESSION_DEFAULTS_FILE,
	sessionDefaultsPath,
	writeSessionDefaults,
} from "../src/session-defaults.ts";

function tempPath(t: test.TestContext): string {
	const dir = mkdtempSync(join(tmpdir(), "pi-session-defaults-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return join(dir, SESSION_DEFAULTS_FILE);
}

test("sessionDefaultsPath lives in the agent dir", () => {
	assert.equal(sessionDefaultsPath("/tmp/agent"), join("/tmp/agent", SESSION_DEFAULTS_FILE));
});

test("readSessionDefaults returns empty defaults when the file is missing", (t) => {
	assert.deepEqual(readSessionDefaults(tempPath(t)), {});
});

test("readSessionDefaults tolerates junk instead of throwing", (t) => {
	const path = tempPath(t);
	writeFileSync(path, "{not json", "utf8");
	assert.deepEqual(readSessionDefaults(path), {});

	writeFileSync(path, JSON.stringify({ model: "nope", thinkingLevel: "turbo", mode: "plan" }), "utf8");
	assert.deepEqual(readSessionDefaults(path), {});
});

test("parseSessionDefaults keeps valid fields and drops invalid ones", () => {
	assert.deepEqual(
		parseSessionDefaults({
			model: { provider: "claude-bridge", id: "claude-sonnet-5-5" },
			thinkingLevel: "HIGH",
			mode: "poteto-mode",
		}),
		{
			model: { provider: "claude-bridge", id: "claude-sonnet-5-5" },
			thinkingLevel: "high",
			mode: "poteto",
		},
	);

	assert.deepEqual(parseSessionDefaults({ model: { provider: "", id: "x" }, thinkingLevel: "max" }), {
		thinkingLevel: "max",
	});
	assert.deepEqual(parseSessionDefaults(null), {});
});

test("writeSessionDefaults patches one field without clobbering the others", (t) => {
	const path = tempPath(t);

	writeSessionDefaults(path, { model: { provider: "claude-bridge", id: "claude-sonnet-5-5" } });
	writeSessionDefaults(path, { thinkingLevel: "high" });
	writeSessionDefaults(path, { mode: "poteto" });

	assert.deepEqual(readSessionDefaults(path), {
		model: { provider: "claude-bridge", id: "claude-sonnet-5-5" },
		thinkingLevel: "high",
		mode: "poteto",
	});

	const onDisk = JSON.parse(readFileSync(path, "utf8"));
	assert.equal(onDisk.mode, "poteto");
	assert.equal(onDisk.thinkingLevel, "high");
});

test("writeSessionDefaults returns the merged defaults", (t) => {
	const path = tempPath(t);
	writeSessionDefaults(path, { mode: "poteto" });

	assert.deepEqual(writeSessionDefaults(path, { thinkingLevel: "low" }), {
		mode: "poteto",
		thinkingLevel: "low",
	});
});