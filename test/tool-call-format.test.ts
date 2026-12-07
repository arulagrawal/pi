import assert from "node:assert/strict";
import test from "node:test";
import { formatToolCallSummary } from "../src/tool-call-format.ts";

test("formatToolCallSummary formats built-in tools compactly", () => {
	assert.deepEqual(
		formatToolCallSummary("bash", { command: "npm test\n&& echo ok" }, "/home/arul/repos/pi"),
		{ verb: "Ran", detail: "npm test && echo ok" },
	);
	assert.deepEqual(
		formatToolCallSummary("read", { path: "/home/arul/repos/pi/src/cpa-catalog.ts", offset: 10, limit: 20 }, "/home/arul/repos/pi"),
		{ verb: "Read", detail: "src/cpa-catalog.ts:10-29" },
	);
	assert.deepEqual(
		formatToolCallSummary("edit", { path: "/home/arul/repos/pi/extensions/poteto-mode.ts" }, "/home/arul/repos/pi"),
		{ verb: "Edited", detail: "extensions/poteto-mode.ts" },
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
