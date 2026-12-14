import assert from "node:assert/strict";
import test from "node:test";
import { formatToolCallSummary, formatToolRunSummary } from "./format.ts";

test("formatToolCallSummary formats built-in tools compactly", () => {
	assert.deepEqual(
		formatToolCallSummary("bash", { command: "npm test\n&& echo ok" }, "/home/arul/repos/pi"),
		{ verb: "Ran", detail: "npm test && echo ok" },
	);
	assert.deepEqual(
		formatToolCallSummary("read", { path: "/home/arul/repos/pi/src/cpa-catalog.ts", offset: 10, limit: 20 }, "/home/arul/repos/pi"),
		{ verb: "Read", detail: "src/cpa-catalog.ts:10-29", path: "src/cpa-catalog.ts" },
	);
	assert.deepEqual(
		formatToolCallSummary("edit", { path: "/home/arul/repos/pi/extensions/poteto-mode.ts" }, "/home/arul/repos/pi"),
		{ verb: "Edited", detail: "extensions/poteto-mode.ts", path: "extensions/poteto-mode.ts" },
	);
});

test("formatToolCallSummary formats community extension tools compactly", () => {
	assert.deepEqual(
		formatToolCallSummary("web_search", { queries: ["pi coding agent", "anthropic terms"] }, "/tmp"),
		{ verb: "Searched", detail: '"pi coding agent" · "anthropic terms"' },
	);
	assert.deepEqual(
		formatToolCallSummary("todo", { action: "add", text: "wire shift+tab" }, "/tmp"),
		{ verb: "Todo", detail: "add: wire shift+tab" },
	);
	assert.deepEqual(
		formatToolCallSummary("subagent", { agent: "scout", task: "check repo" }, "/tmp"),
		{ verb: "Delegated", detail: "scout" },
	);
});

test("harness-prefixed tool names format like their pi equivalents", () => {
	const cwd = "/repo";
	assert.deepEqual(formatToolCallSummary("agy_bash", { command: "ls" }, cwd), formatToolCallSummary("bash", { command: "ls" }, cwd));
	assert.deepEqual(
		formatToolCallSummary("mcp__custom-tools__read", { path: "/repo/a.ts" }, cwd),
		formatToolCallSummary("read", { path: "/repo/a.ts" }, cwd),
	);
	assert.equal(formatToolCallSummary("agy_search", { query: "foo" }, cwd).verb, "Explored");
	assert.equal(formatToolCallSummary("agy_edit", { path: "/repo/a.ts" }, cwd).verb, "Edited");
	assert.equal(formatToolCallSummary("agy_read", { path: "a.ts", line: 3, limit: 5 }, cwd).detail, "a.ts:3-7");
	assert.deepEqual(formatToolCallSummary("agy_tool", { title: "Run schedule", tool: "schedule" }, cwd), { verb: "Tool", detail: "schedule" });
});

test("title-only harness calls drop the repeated action word", () => {
	assert.deepEqual(formatToolCallSummary("agy_bash", { title: "Run ls -la" }, "/repo"), { verb: "Ran", detail: "ls -la" });
	assert.deepEqual(formatToolCallSummary("agy_read", { title: "View a.ts" }, "/repo"), { verb: "Read", detail: "a.ts", path: "a.ts" });
});

test("overlong paths keep the two segments that tell two files apart", () => {
	const skill = (name: string) => `/home/arul/.pi/agent/git/github.com/arulagrawal/pstack/pi/skills/${name}/SKILL.md`;
	assert.deepEqual(
		formatToolCallSummary("read", { path: skill("arena") }, "/"),
		{ verb: "Read", detail: "arena/SKILL.md", path: "arena/SKILL.md" },
	);
	assert.deepEqual(
		formatToolCallSummary("read", { path: skill("arena"), offset: 1, limit: 2 }, "/"),
		{ verb: "Read", detail: "arena/SKILL.md:1-2", path: "arena/SKILL.md" },
	);
});

test("a run of reads lists the skills it touched instead of repeating one basename", () => {
	const read = (name: string) => {
		const path = `/home/arul/.pi/agent/git/github.com/arulagrawal/pstack/pi/skills/${name}/SKILL.md`;
		return formatToolCallSummary("read", { path }, "/");
	};
	assert.deepEqual(
		formatToolRunSummary("read", [read("arena"), read("architect"), read("swarm"), read("sharpen")]),
		{ verb: "Read 4 files", detail: "arena/SKILL.md, architect/SKILL.md, swarm/SKILL.md, +1 more" },
	);
});

test("unknown tools get a capitalized verb and a detail from common args", () => {
	assert.deepEqual(formatToolCallSummary("codex_delegate", { prompt: "do a thing" }, "/repo"), { verb: "Codex delegate", detail: "do a thing" });
	assert.equal(formatToolCallSummary("agent", { prompt: "p" }, "/repo").verb, "Delegated");
	assert.equal(formatToolCallSummary("ask_user_question", {}, "/repo").verb, "Asked");
});

test("schedule_wakeup expands to its full prompt and keeps its lines", () => {
	const prompt = "30-minute progress update on the live tcg_nl test.\nPull the audit DB and report new failures.";
	const args = { delaySeconds: 1800, prompt };
	const collapsed = formatToolCallSummary("schedule_wakeup", args, "/repo");
	assert.equal(collapsed.verb, "Schedule wakeup");
	assert.ok(!collapsed.detail.includes("\n"));
	assert.ok(collapsed.detail.endsWith("..."));
	assert.deepEqual(formatToolCallSummary("schedule_wakeup", args, "/repo", true), { verb: "Schedule wakeup", detail: prompt });
});
