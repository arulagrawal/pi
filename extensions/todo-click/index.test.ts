import assert from "node:assert/strict";
import test from "node:test";
import type { TuiMouseEvent } from "@earendil-works/pi-tui";
import {
	createFakeCtx,
	createFakeKeybindings,
	createFakeTheme,
	createFakeTui,
	type FakeCtx,
} from "../../test/support/fake-pi.ts";
import { TodoList } from "./index.ts";
import type { Todo } from "./view.ts";

const todos: readonly Todo[] = [
	{ id: 1, text: "a", status: "completed", blockedBy: [] },
	{ id: 2, text: "b", status: "pending", blockedBy: [1] },
	{ id: 3, text: "c", status: "in-progress", blockedBy: [] },
];

function mouseEvent(
	y: number,
	type: TuiMouseEvent["type"] = "click",
	button: TuiMouseEvent["button"] = "left",
): TuiMouseEvent {
	return {
		type,
		button,
		x: 2,
		y,
		screenX: 2,
		screenY: y,
		width: 80,
		height: todos.length + 2,
		shift: false,
		alt: false,
		ctrl: false,
	};
}

function createList(holder: FakeCtx): TodoList {
	return new TodoList(holder.ctx, createFakeTheme(), todos);
}

/** The detail body a click opened, or undefined when the click opened nothing. */
function clickDetail(holder: FakeCtx, list: TodoList, event: TuiMouseEvent): string | undefined {
	const callsBefore = holder.customCalls.length;
	const result = list.handleMouse(event);
	if (holder.customCalls.length === callsBefore) {
		assert.equal(result, undefined);
		return undefined;
	}
	assert.deepEqual(result, { handled: true });
	const call = holder.customCalls.at(-1)!;
	const component = call.factory(
		createFakeTui(80),
		createFakeTheme(),
		createFakeKeybindings(),
		() => {},
	);
	return component.render(80).join("\n");
}

test("each row opens the todo it renders", () => {
	const holder = createFakeCtx();
	const list = createList(holder);

	for (const [y, id] of [
		[1, 1],
		[2, 2],
		[3, 3],
	] as const) {
		const detail = clickDetail(holder, list, mouseEvent(y));
		assert.match(detail ?? "", new RegExp(`Todo #${id}\\b`), `row ${y} opens todo #${id}`);
	}
});

test("the title row is not a todo", () => {
	const holder = createFakeCtx();
	const list = createList(holder);

	assert.equal(clickDetail(holder, list, mouseEvent(0)), undefined);
	assert.equal(holder.customCalls.length, 0);
});

test("the trailing blank row is not a todo", () => {
	const holder = createFakeCtx();
	const list = createList(holder);

	assert.equal(clickDetail(holder, list, mouseEvent(todos.length + 1)), undefined);
	assert.equal(holder.customCalls.length, 0);
});

test("clicks outside the rendered rows are ignored", () => {
	const holder = createFakeCtx();
	const list = createList(holder);

	for (const y of [-1, -5, todos.length + 2, 100]) {
		assert.equal(clickDetail(holder, list, mouseEvent(y)), undefined, `y ${y}`);
	}
	assert.equal(holder.customCalls.length, 0);
});

test("only left clicks open a todo", () => {
	const holder = createFakeCtx();
	const list = createList(holder);

	assert.equal(clickDetail(holder, list, mouseEvent(1, "click", "right")), undefined);
	assert.equal(clickDetail(holder, list, mouseEvent(1, "press", "left")), undefined);
	assert.equal(holder.customCalls.length, 0);
});