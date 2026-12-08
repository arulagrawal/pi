import assert from "node:assert/strict";
import test from "node:test";
import { findTodoState, formatTodoDetail } from "../src/todo-view.ts";

const todos = [
	{ id: 1, text: "a", status: "completed", blockedBy: [] },
	{ id: 2, text: "b", status: "pending", blockedBy: [1] },
	{ id: 3, text: "c", status: "in-progress", blockedBy: [] },
] as const;

test("findTodoState takes the latest snapshot sorted by status", () => {
	const state = findTodoState([
		{ customType: "todos.state", data: { todos: [] } },
		{ customType: "other" },
		{ customType: "todos.state", data: { todos } },
	]);
	assert.deepEqual(state.todos.map((t) => t.id), [3, 2, 1]);
});

test("formatTodoDetail lists blockers with status", () => {
	const lines = formatTodoDetail(todos[1], todos);
	assert.ok(lines.includes("  #1 a [completed]"));
});
