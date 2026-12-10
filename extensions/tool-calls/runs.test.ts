import assert from "node:assert/strict";
import test from "node:test";
import { groupToolRuns, type SessionEntryLike } from "./runs.ts";

function call(id: string, name: string, args: Record<string, unknown> = {}): Record<string, unknown> {
	return { type: "toolCall", id, name, arguments: args };
}

function assistant(...parts: Record<string, unknown>[]): SessionEntryLike {
	return { type: "message", message: { role: "assistant", content: parts } };
}

function text(value: string): Record<string, unknown> {
	return { type: "text", text: value };
}

function result(id: string, options: { isError?: boolean; image?: boolean } = {}): SessionEntryLike {
	const content = options.image ? [{ type: "image", data: "..." }] : [{ type: "text", text: "ok" }];
	return { type: "message", message: { role: "toolResult", toolCallId: id, isError: options.isError ?? false, content } };
}

function user(value: string): SessionEntryLike {
	return { type: "message", message: { role: "user", content: [text(value)] } };
}

function ids(runs: ReturnType<typeof groupToolRuns>): string[][] {
	return runs.map((run) => run.members.map((member) => member.toolCallId));
}

test("consecutive calls to the same tool form a run", () => {
	const entries = [
		assistant(call("t1", "read", { path: "a.ts" }), call("t2", "read", { path: "b.ts" })),
		result("t1"),
		result("t2"),
	];
	const runs = groupToolRuns(entries);
	assert.deepEqual(ids(runs), [["t1", "t2"]]);
	assert.equal(runs[0]?.toolName, "read");
	assert.deepEqual(runs[0]?.members[1]?.args, { path: "b.ts" });
});

test("a different tool ends the run and stays on its own", () => {
	const entries = [
		assistant(call("t1", "read"), call("t2", "read"), call("t3", "bash", { command: "ls" })),
		result("t1"),
		result("t2"),
		result("t3"),
	];
	assert.deepEqual(ids(groupToolRuns(entries)), [["t1", "t2"]]);
});

test("alternating tools never fold", () => {
	const entries = [
		assistant(call("t1", "read")),
		result("t1"),
		assistant(call("t2", "bash")),
		result("t2"),
		assistant(call("t3", "read")),
		result("t3"),
	];
	assert.deepEqual(groupToolRuns(entries), []);
});

test("a user message splits the run", () => {
	const entries = [
		assistant(call("t1", "read")),
		result("t1"),
		user("next"),
		assistant(call("t2", "read")),
		result("t2"),
	];
	assert.deepEqual(groupToolRuns(entries), []);
});

test("assistant text splits the run", () => {
	const entries = [
		assistant(call("t1", "read")),
		result("t1"),
		assistant(text("Here is what I found.")),
		assistant(call("t2", "read")),
		result("t2"),
	];
	assert.deepEqual(groupToolRuns(entries), []);
});

test("calls that follow text in the same message still start a run together", () => {
	const entries = [
		assistant(text("Looking."), call("t1", "read")),
		result("t1"),
		assistant(call("t2", "read")),
		result("t2"),
	];
	assert.deepEqual(ids(groupToolRuns(entries)), [["t1", "t2"]]);
});

test("a failed call breaks the run and stays visible", () => {
	const entries = [
		assistant(call("t1", "read"), call("t2", "read"), call("t3", "read")),
		result("t1"),
		result("t2", { isError: true }),
		result("t3"),
	];
	assert.deepEqual(groupToolRuns(entries), []);
});

test("a call that is still running joins the run and is marked pending", () => {
	const entries = [assistant(call("t1", "read"), call("t2", "read")), result("t1")];
	const runs = groupToolRuns(entries);
	assert.deepEqual(ids(runs), [["t1", "t2"]]);
	assert.deepEqual(runs[0]?.members.map((member) => member.pending), [false, true]);
});

test("a live result settles a call before its result is saved to the branch", () => {
	const entries = [assistant(call("t1", "read"), call("t2", "read")), result("t1")];
	const runs = groupToolRuns(entries, new Map([["t2", "finished"]]));
	assert.deepEqual(runs[0]?.members.map((member) => member.pending), [false, false]);
});

test("a live failure splits the run before its result is saved to the branch", () => {
	const entries = [assistant(call("t1", "read"), call("t2", "read"), call("t3", "read")), result("t1"), result("t3")];
	assert.deepEqual(ids(groupToolRuns(entries, new Map([["t2", "failed"]]))), []);
});

test("one tool reached through different harness names folds together", () => {
	const entries = [assistant(call("t1", "bash"), call("t2", "agy_bash"), call("t3", "mcp__custom-tools__bash")), result("t1"), result("t2"), result("t3")];
	const runs = groupToolRuns(entries);
	assert.deepEqual(ids(runs), [["t1", "t2", "t3"]]);
	assert.equal(runs[0]?.toolName, "bash");
});

test("a tool with its own live renderer never folds", () => {
	const entries = [assistant(call("t1", "agy_run"), call("t2", "agy_run")), result("t1"), result("t2")];
	assert.deepEqual(groupToolRuns(entries), []);
});

test("an image result keeps its own row", () => {
	const entries = [assistant(call("t1", "read"), call("t2", "read")), result("t1"), result("t2", { image: true })];
	assert.deepEqual(groupToolRuns(entries), []);
});

test("entries that are not messages do not split a run", () => {
	const entries = [
		assistant(call("t1", "read")),
		{ type: "custom" } as SessionEntryLike,
		result("t1"),
		assistant(call("t2", "read")),
		{ type: "custom" } as SessionEntryLike,
		result("t2"),
	];
	assert.deepEqual(ids(groupToolRuns(entries)), [["t1", "t2"]]);
});

test("a single call is not a run", () => {
	assert.deepEqual(groupToolRuns([assistant(call("t1", "read")), result("t1")]), []);
});