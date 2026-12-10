import assert from "node:assert/strict";
import test from "node:test";
import { interceptSubmit } from "./submit-intercept.ts";

interface StubEditor {
	onSubmit?: (text: string) => void;
}

test("interceptSubmit swallows handled submissions and forwards the rest", () => {
	const editor: StubEditor = {};
	const intercepted: string[] = [];
	interceptSubmit(editor, (text) => {
		intercepted.push(text);
		return text.startsWith("/model");
	});

	assert.equal(editor.onSubmit, undefined, "an editor with no handler stays handlerless");
	assert.deepEqual(intercepted, [], "the intercept must not run before Pi assigns a handler");

	const delivered: string[] = [];
	editor.onSubmit = (text) => delivered.push(text);
	assert.equal(typeof editor.onSubmit, "function");

	editor.onSubmit("/model gpt");
	assert.deepEqual(delivered, [], "a handled submission must not reach the assigned handler");
	editor.onSubmit("hello");
	assert.deepEqual(delivered, ["hello"]);
	assert.deepEqual(intercepted, ["/model gpt", "hello"]);
});

test("interceptSubmit keeps onSubmit assignable and always wraps the latest handler", () => {
	const editor: StubEditor = {};
	interceptSubmit(editor, () => false);

	const descriptor = Object.getOwnPropertyDescriptor(editor, "onSubmit");
	assert.equal(descriptor?.enumerable, true);
	assert.equal(descriptor?.configurable, true);

	const seen: string[] = [];
	editor.onSubmit = (text) => seen.push(`first:${text}`);
	editor.onSubmit = (text) => seen.push(`second:${text}`);
	editor.onSubmit("x");
	assert.deepEqual(seen, ["second:x"]);
});