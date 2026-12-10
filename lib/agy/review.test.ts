import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";

const shim = fileURLToPath(new URL("../../bin/pi-agy-review", import.meta.url));
const model = "gemini-4-neon-high";

function fixture(t: TestContext, scenario: string) {
	const cwd = mkdtempSync(join(tmpdir(), "pi-agy-review-"));
	t.after(() => rmSync(cwd, { recursive: true, force: true }));
	const agy = join(cwd, "agy");
	writeFileSync(agy, `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync('calls.jsonl', JSON.stringify(args) + '\\n');
const resume = args.includes('--conversation');
const emit = (event) => console.log(JSON.stringify(event));
const result = (data) => emit({ event: 'result', result: { conversation_id: 'review-id', ...data } });
console.log('not a protocol event');
emit({ event: 'init', conversation_id: process.env.SCENARIO === 'wrong-id' && resume ? 'wrong-id' : 'review-id' });
emit({ event: 'step_update', step_update: { step_index: 1, state: 'ACTIVE', text_delta: 'not final output' } });
emit({ event: 'step_update', step_update: { step_index: 1, state: 'DONE' } });
if (process.env.SCENARIO === 'denied') {
  result({ status: 'ERROR', error: 'approval required' });
  process.exitCode = 3;
} else if (process.env.SCENARIO === 'broken-stream') {
  process.exitCode = 0;
} else if ((!resume && ['timeout', 'wrong-id'].includes(process.env.SCENARIO)) || process.env.SCENARIO === 'both-timeout') {
  result({ status: 'ERROR', error: 'print timeout after 600s with the turn still in progress; the response is partial' });
  process.exitCode = 3;
} else {
  result({ status: 'SUCCESS', response: 'final answer' });
}
`, { mode: 0o755 });
	const completed = spawnSync(process.execPath, [shim, model], {
		cwd,
		input: "Review without edits; $(not a shell command)\n",
		encoding: "utf8",
		timeout: 5_000,
		env: { ...process.env, AGY_BIN: agy, SCENARIO: scenario, PI_AGY_REVIEW_TIMEOUT_SECONDS: "600" },
	});
	const calls = readFileSync(join(cwd, "calls.jsonl"), "utf8").trim().split("\n").map((line): string[] => JSON.parse(line));
	return { completed, calls };
}

test("background agy uses the sandbox and no-approval flags, reports progress, and returns only the final answer", (t) => {
	const { completed, calls } = fixture(t, "success");
	assert.equal(completed.status, 0, completed.stderr);
	assert.deepEqual(calls, [[
		"--dangerously-skip-permissions", "--sandbox", "--mode", "plan", "--model", model,
		"--disable-slash-commands", "--output-format", "stream-json", "--print-timeout", "600s",
		"--print", "Review only. Do not modify files or create a plan artifact. Return the answer directly.\n\nReview without edits; $(not a shell command)",
	]]);
	assert.equal(completed.stdout, "final answer\n");
	assert.match(completed.stderr, /conversationId: review-id/);
	assert.match(completed.stderr, /step 1: done/);
});

test("a settled print timeout continues the same agy conversation once", (t) => {
	const { completed, calls } = fixture(t, "timeout");
	assert.equal(completed.status, 0, completed.stderr);
	assert.equal(calls.length, 2);
	assert.deepEqual(calls[1]?.slice(-4, -2), ["--conversation", "review-id"]);
	assert.match(calls[1]?.at(-1) ?? "", /Continue the original read-only task/);
	assert.match(completed.stderr, /continuing conversation review-id once/);
	assert.equal(completed.stdout, "final answer\n");
});

for (const [scenario, count, error] of [
	["denied", 1, /approval required/],
	["broken-stream", 1, /without a successful result/],
	["both-timeout", 2, /print timeout/],
	["wrong-id", 2, /different conversation/],
] as const) {
	test(`background agy fails without repeating an unsafe or exhausted run: ${scenario}`, (t) => {
		const { completed, calls } = fixture(t, scenario);
		assert.equal(completed.status, 1);
		assert.equal(completed.stdout, "");
		assert.equal(calls.length, count);
		assert.match(completed.stderr, error);
	});
}

test("rejects a model outside the fixed review set", () => {
	const completed = spawnSync(process.execPath, [shim, "gemini-4-carbon-high"], {
		input: "task\n",
		encoding: "utf8",
		env: { ...process.env, AGY_BIN: join(tmpdir(), "absent-agy") },
	});
	assert.equal(completed.status, 1);
	assert.match(completed.stderr, /usage: pi-agy-review/);
});

test("rejects an invalid conversation ID without spawning agy", () => {
	const completed = spawnSync(process.execPath, [shim, model, "--conversation", "../escape"], {
		input: "task\n",
		encoding: "utf8",
		env: { ...process.env, AGY_BIN: join(tmpdir(), "absent-agy") },
	});
	assert.equal(completed.status, 1);
	assert.match(completed.stderr, /invalid conversation ID/);
});

test("reports a missing prompt on an empty stdin", () => {
	const completed = spawnSync(process.execPath, [shim, model], {
		input: "  \n",
		encoding: "utf8",
		env: { ...process.env, AGY_BIN: join(tmpdir(), "absent-agy") },
	});
	assert.equal(completed.status, 1);
	assert.match(completed.stderr, /expected a task prompt on stdin/);
});