import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { collapseExtensionIssues, createToolTranscript, patchRuntime, relabelQueuedMessages } from "../scripts/patch-runtime.mjs";
import { createFakePi, createFakeTheme } from "./support/fake-pi.ts";
import { loadExtension } from "./support/pi-runtime.ts";

const block =
	"this.loadedResourcesContainer.addChild(new ThemedText(()=>`${theme.fg(\"warning\",\"[Extension issues]\")}\n${warningLines()}`,0,0))";

const steeringLabel = "let text=theme.fg(\"dim\",`Steering: ${message}`);";
const followUpLabel = "let text=theme.fg(\"dim\",`Follow-up: ${message}`);";

test("collapses the extension issues block into an expandable summary", () => {
	const patched = collapseExtensionIssues(`a;${block};b`);
	assert.ok(patched);
	assert.ok(!patched.includes("new ThemedText("));
	assert.match(patched, /new ExpandableText\(/);
	assert.match(patched, /this\.getStartupExpansionState\(\)/);
	assert.match(patched, /keyText\("app\.tools\.expand"\)/);
});

test("returns undefined when the block is absent", () => {
	assert.equal(collapseExtensionIssues("nothing here"), undefined);
});

test("throws when the block appears twice", () => {
	assert.throws(() => collapseExtensionIssues(`${block}${block}`), /more than once/);
});

test("pending rows say the message has not been sent yet", () => {
	const patched = relabelQueuedMessages(`${steeringLabel}${followUpLabel}`);
	assert.ok(patched);
	assert.match(patched, /Queued for the next step: \$\{message\}/);
	assert.match(patched, /Queued until this turn ends: \$\{message\}/);
	assert.ok(!patched.includes("`Steering: "));
	assert.ok(!patched.includes("`Follow-up: "));
});

test("relabel returns undefined when the labels are absent", () => {
	assert.equal(relabelQueuedMessages("nothing here"), undefined);
});

test("relabel throws when only one of the two labels is present", () => {
	assert.throws(() => relabelQueuedMessages(steeringLabel), /queued-message labels/);
});

test("patchRuntime is idempotent across repeated runs", (t) => {
	const pkgDir = mkdtempSync(join(tmpdir(), "pi-patch-runtime-"));
	t.after(() => rmSync(pkgDir, { recursive: true, force: true }));
	const chunksDir = join(pkgDir, "dist", "bundle", "chunks");
	mkdirSync(chunksDir, { recursive: true });
	const chunkPath = join(chunksDir, "interactive.js");
	writeFileSync(chunkPath, `before;${block};${steeringLabel}${followUpLabel};this.chatContainer=new Container,after`, "utf8");

	assert.deepEqual(patchRuntime(pkgDir), [chunkPath]);
	const patched = readFileSync(chunkPath, "utf8");
	assert.match(patched, /new ExpandableText\(/);
	assert.match(patched, /Queued until this turn ends/);
	assert.match(patched, /chatContainer=\(function createToolTranscript/);

	assert.deepEqual(patchRuntime(pkgDir), []);
});

test("the transcript folds adjacent completed calls and expands all of their output", async () => {
	const extension = await loadExtension("minimal-tool-calls");
	const { Container } = await import("@earendil-works/pi-tui");
	const fake = createFakePi();
	const theme = createFakeTheme();
	extension.default(fake.api);

	class Tool {
		readonly imageComponents = [];
		readonly result: { isError: boolean };
		readonly toolName: string;
		readonly path: string;
		readonly isPartial: boolean;
		expanded = false;
		readonly callRendererComponent;

		constructor(toolName: string, path: string, isPartial = false, isError = false) {
			this.toolName = toolName;
			this.path = path;
			this.isPartial = isPartial;
			this.result = { isError };
			this.callRendererComponent = fake.toolRenderers[0]!(toolName, () => undefined).renderCall(
				{ path }, theme, { cwd: "/", isError, isPartial, argsComplete: true, executionStarted: true, expanded: false },
			);
		}

		setExpanded(value: boolean) { this.expanded = value; }
		render(width: number) {
			return [...this.callRendererComponent.render(width), ...(this.expanded ? [`Result: ${this.path}`] : [])];
		}
	}

	class Assistant {
		readonly text: string;
		constructor(text = "") { this.text = text; }
		render() { return this.text ? [this.text] : []; }
	}

	const transcript = createToolTranscript(Container, Tool, Assistant);
	const a = new Tool("read", "/tmp/a/design.md");
	const b = new Tool("read", "/tmp/b/design.md");
	for (const child of [a, new Assistant(), b, new Assistant("Now check the rest."),
		new Tool("read", "third.md"), new Tool("read", "pending.md", true),
		new Tool("read", "missing.md", false, true), new Tool("write", "done.md")]) {
		transcript.addChild(child);
	}
	const rows = (width = 100) => transcript.render(width).map((line: string) => line.trim()).filter(Boolean);
	assert.deepEqual(rows(), [
		"● Read 2 files (a/design.md, b/design.md) (ctrl+o to expand)",
		"Now check the rest.",
		"● Read (third.md) (ctrl+o to expand)",
		"● Read (pending.md)",
		"● Read (missing.md) (ctrl+o to expand)",
		"● Wrote (done.md) (ctrl+o to expand)",
	]);
	assert.match(rows(20)[0], /^● Read 2 files/);
	rows();
	transcript.handleMouse({ type: "click", button: "left", x: 0, y: 1, height: 6, width: 100 });
	assert.deepEqual(rows().slice(0, 4), [
		"● Read (/tmp/a/design.md) (ctrl+o to expand)", "Result: /tmp/a/design.md",
		"● Read (/tmp/b/design.md) (ctrl+o to expand)", "Result: /tmp/b/design.md",
	]);
	a.setExpanded(false);
	b.setExpanded(false);
	assert.match(rows()[0], /Read 2 files/);
});

test("patchRuntime fails loudly when a target disappears", (t) => {
	const pkgDir = mkdtempSync(join(tmpdir(), "pi-patch-runtime-"));
	t.after(() => rmSync(pkgDir, { recursive: true, force: true }));
	const chunksDir = join(pkgDir, "dist", "bundle", "chunks");
	mkdirSync(chunksDir, { recursive: true });
	writeFileSync(join(chunksDir, "interactive.js"), `before;${block};after`, "utf8");

	assert.throws(() => patchRuntime(pkgDir), /queued message labels/);
});
