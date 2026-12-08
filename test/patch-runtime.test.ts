import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { collapseExtensionIssues, patchRuntime } from "../scripts/patch-runtime.mjs";

const block =
	"this.loadedResourcesContainer.addChild(new ThemedText(()=>`${theme.fg(\"warning\",\"[Extension issues]\")}\n${warningLines()}`,0,0))";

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

test("patchRuntime is idempotent across repeated runs", (t) => {
	const pkgDir = mkdtempSync(join(tmpdir(), "pi-patch-runtime-"));
	t.after(() => rmSync(pkgDir, { recursive: true, force: true }));
	const chunksDir = join(pkgDir, "dist", "bundle", "chunks");
	mkdirSync(chunksDir, { recursive: true });
	const chunkPath = join(chunksDir, "interactive.js");
	writeFileSync(chunkPath, `before;${block};after`, "utf8");

	assert.deepEqual(patchRuntime(pkgDir), [chunkPath]);
	assert.match(readFileSync(chunkPath, "utf8"), /new ExpandableText\(/);

	assert.deepEqual(patchRuntime(pkgDir), []);
});
