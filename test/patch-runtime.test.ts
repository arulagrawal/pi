import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { collapseExtensionIssues, patchRuntime, relabelQueuedMessages } from "../scripts/patch-runtime.ts";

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
	writeFileSync(chunkPath, `before;${block};${steeringLabel}${followUpLabel};after`, "utf8");

	assert.deepEqual(patchRuntime(pkgDir), [chunkPath]);
	const patched = readFileSync(chunkPath, "utf8");
	assert.match(patched, /new ExpandableText\(/);
	assert.match(patched, /Queued until this turn ends/);

	assert.deepEqual(patchRuntime(pkgDir), []);
});


test("patchRuntime fails loudly when a target disappears", (t) => {
	const pkgDir = mkdtempSync(join(tmpdir(), "pi-patch-runtime-"));
	t.after(() => rmSync(pkgDir, { recursive: true, force: true }));
	const chunksDir = join(pkgDir, "dist", "bundle", "chunks");
	mkdirSync(chunksDir, { recursive: true });
	writeFileSync(join(chunksDir, "interactive.js"), `before;${block};after`, "utf8");

	assert.throws(() => patchRuntime(pkgDir), /queued message labels/);
});
