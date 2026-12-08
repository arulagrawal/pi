import assert from "node:assert/strict";
import { test } from "node:test";
import { collapseExtensionIssues } from "../scripts/patch-runtime.mjs";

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
