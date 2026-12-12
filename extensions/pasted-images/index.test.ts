import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ImageContent } from "@earendil-works/pi-ai";
import { CustomEditor, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { EditorComponent } from "@earendil-works/pi-tui";
import {
	createFakeCtx,
	createFakeKeybindings,
	createFakePi,
	createFakeTheme,
	createFakeTui,
} from "../../test/support/fake-pi.ts";

import * as extension from "./index.ts";

interface ModelPickerPayload {
	readonly query?: string;
	readonly ctx?: ExtensionContext;
	handled: boolean;
}

const PNG_BYTES = Buffer.concat([
	Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
	Buffer.from("0000000d49484452", "hex"),
	Buffer.alloc(16, 1),
]);

function setup(t: test.TestContext, options: { hasUI?: boolean; cwd?: string } = {}) {
	const dir = mkdtempSync(join(tmpdir(), "pi-image-chips-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));

	const imagePath = join(dir, "shot.png");
	writeFileSync(imagePath, PNG_BYTES);
	const textPath = join(dir, "notes.txt");
	writeFileSync(textPath, "not an image");

	const fake = createFakePi();
	extension.default(fake.api);
	const holder = createFakeCtx({ cwd: options.cwd ?? dir, hasUI: options.hasUI ?? true });
	return { fake, holder, ctx: holder.ctx, dir, imagePath, textPath };
}

function mountEditor(holder: ReturnType<typeof createFakeCtx>): EditorComponent {
	assert.equal(holder.editorCalls.length, 1, "extension must install exactly one editor component");
	return holder.editorCalls[0]!(createFakeTui(100), createFakeTheme(), createFakeKeybindings());
}

test("Ctrl+D needs two consecutive presses on an empty prompt within two seconds", async (t) => {
	const { fake, holder, ctx } = setup(t);
	await fake.fireEvent("session_start", {}, ctx);
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const keys = createFakeKeybindings({ "app.exit": ["\x04"] });
	const editor = holder.editorCalls[0]!(createFakeTui(100), createFakeTheme(), keys);
	assert.ok(editor instanceof CustomEditor);
	const exit = t.mock.fn();
	editor.onCtrlD = exit;
	const hint = () => holder.statuses.get("exit-confirmation");

	editor.handleInput("\x04");
	assert.equal(hint(), "Press Ctrl+D again to exit");
	t.mock.timers.tick(2000);
	assert.equal(hint(), undefined);
	editor.handleInput("\x04");
	editor.handleInput("x");
	assert.equal(hint(), undefined);
	editor.setText("");
	editor.handleInput("\x04");
	assert.equal(exit.mock.callCount(), 0);
	editor.handleInput("\x04");
	assert.equal(exit.mock.callCount(), 1);
	assert.equal(hint(), undefined);
});

test("no editor is installed without a UI", async (t) => {
	const { fake, holder, ctx } = setup(t, { hasUI: false });
	await fake.fireEvent("session_start", {}, ctx);
	assert.equal(holder.editorCalls.length, 0);
});

test("session_start installs the chip editor", async (t) => {
	const { fake, holder, ctx } = setup(t);
	await fake.fireEvent("session_start", {}, ctx);
	assert.equal(holder.editorCalls.length, 1);
	assert.doesNotThrow(() => mountEditor(holder));
});

test("an absolute image path becomes a chip plus an image attachment", async (t) => {
	const { fake, ctx, imagePath } = setup(t);
	await fake.fireEvent("session_start", {}, ctx);

	const result = await fake.fireEvent("input", { text: `look at ${imagePath}`, images: [] }, ctx);

	assert.equal(result.length, 1);
	const transformed = result[0] as { action: string; text: string; images: ImageContent[] };
	assert.equal(transformed.action, "transform");
	assert.equal(transformed.text, "look at [pasted image 1]");
	assert.equal(transformed.images.length, 1);
	assert.equal(transformed.images[0]!.type, "image");
	assert.equal(transformed.images[0]!.mimeType, "image/png");
	assert.equal(transformed.images[0]!.data, PNG_BYTES.toString("base64"));
});

test("non-image text passes through untouched", async (t) => {
	const { fake, ctx, textPath } = setup(t);
	await fake.fireEvent("session_start", {}, ctx);

	const result = await fake.fireEvent("input", { text: `read ${textPath}`, images: [] }, ctx);

	assert.deepEqual(result, [{ action: "continue" }]);
});

test("plain prose with no paths passes through untouched", async (t) => {
	const { fake, ctx } = setup(t);
	await fake.fireEvent("session_start", {}, ctx);

	const result = await fake.fireEvent("input", { text: "just a normal prompt", images: [] }, ctx);

	assert.deepEqual(result, [{ action: "continue" }]);
});

test("a relative image path is resolved against the session cwd", async (t) => {
	const { fake, ctx } = setup(t);
	await fake.fireEvent("session_start", {}, ctx);

	const result = await fake.fireEvent("input", { text: "./shot.png", images: [] }, ctx);

	const transformed = result[0] as { action: string; text: string; images: ImageContent[] };
	assert.equal(transformed.action, "transform");
	assert.equal(transformed.text, "[pasted image 1]");
	assert.equal(transformed.images.length, 1);
});

test("pasting the same image twice reuses its chip number and attaches it once", async (t) => {
	const { fake, ctx, imagePath } = setup(t);
	await fake.fireEvent("session_start", {}, ctx);

	const first = (await fake.fireEvent("input", { text: imagePath, images: [] }, ctx))[0] as {
		text: string;
		images: ImageContent[];
	};
	const second = (await fake.fireEvent("input", { text: imagePath, images: [] }, ctx))[0] as {
		text: string;
		images: ImageContent[];
	};

	assert.equal(first.text, "[pasted image 1]");
	assert.equal(second.text, "[pasted image 1]", "the chip number must be stable across turns");
	assert.equal(first.images.length, 1);
	assert.equal(second.images.length, 1);
});

test("existing prompt images are preserved alongside pasted chips", async (t) => {
	const { fake, ctx, imagePath } = setup(t);
	await fake.fireEvent("session_start", {}, ctx);
	const existing = { type: "image", data: "existing", mimeType: "image/jpeg" };

	const result = (await fake.fireEvent(
		"input",
		{ text: imagePath, images: [existing] },
		ctx,
	))[0] as { images: ImageContent[] };

	assert.equal(result.images.length, 2);
	assert.deepEqual(result.images[0], existing);
});

test("a new session clears chip numbering", async (t) => {
	const { fake, ctx, imagePath } = setup(t);
	await fake.fireEvent("session_start", {}, ctx);
	await fake.fireEvent("input", { text: imagePath, images: [] }, ctx);

	await fake.fireEvent("session_start", {}, ctx);
	const result = (await fake.fireEvent("input", { text: imagePath, images: [] }, ctx))[0] as {
		text: string;
	};

	assert.equal(result.text, "[pasted image 1]", "chip ids restart per session");
});

test("/model submissions are forwarded to the picker event and swallowed when handled", async (t) => {
	const { fake, holder, ctx } = setup(t);
	await fake.fireEvent("session_start", {}, ctx);
	const editor = mountEditor(holder);

	const delivered: string[] = [];
	editor.onSubmit = (text: string) => delivered.push(text);

	const payloads: ModelPickerPayload[] = [];
	fake.api.events.on("arul:open-model-picker", (payload: unknown) => {
		// The extension's own event channel carries this payload; the shared bus types it as unknown.
		const pickerPayload = payload as ModelPickerPayload;
		payloads.push(pickerPayload);
		pickerPayload.handled = true;
	});

	editor.onSubmit("/model claude");

	assert.equal(payloads.length, 1);
	assert.equal(payloads[0]!.query, "claude");
	assert.equal(payloads[0]!.ctx, ctx);
	assert.deepEqual(delivered, [], "a handled /model must not reach the normal submit path");
});

test("/model falls back to a normal submit when no picker answers", async (t) => {
	const { fake, holder, ctx } = setup(t);
	await fake.fireEvent("session_start", {}, ctx);
	const editor = mountEditor(holder);

	const delivered: string[] = [];
	editor.onSubmit = (text: string) => delivered.push(text);

	editor.onSubmit("/model");

	assert.deepEqual(delivered, ["/model"]);
});

test("text that merely starts with /model is not intercepted", async (t) => {
	const { fake, holder, ctx } = setup(t);
	await fake.fireEvent("session_start", {}, ctx);
	const editor = mountEditor(holder);

	const delivered: string[] = [];
	editor.onSubmit = (text: string) => delivered.push(text);

	const payloads: ModelPickerPayload[] = [];
	fake.api.events.on("arul:open-model-picker", (payload: unknown) => {
		// The extension's own event channel carries this payload; the shared bus types it as unknown.
		const pickerPayload = payload as ModelPickerPayload;
		payloads.push(pickerPayload);
		pickerPayload.handled = true;
	});

	editor.onSubmit("/modeling session");

	assert.equal(payloads.length, 0);
	assert.deepEqual(delivered, ["/modeling session"]);
});