import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { collapseExtensionIssues, foldHiddenThinking, ignoreImplausibleUsage, patchRuntime, relabelQueuedMessages, THINKING_FOLD_HELPERS } from "./runtime.ts";
import { calculateContextTokens, estimateTokens } from "@earendil-works/pi-coding-agent";

const block =
	"this.loadedResourcesContainer.addChild(new ThemedText(()=>`${theme.fg(\"warning\",\"[Extension issues]\")}\n${warningLines()}`,0,0))";

const steeringLabel = "let text=theme.fg(\"dim\",`Steering: ${message}`);";
const followUpLabel = "let text=theme.fg(\"dim\",`Follow-up: ${message}`);";

const hiddenThinkingRow =
	'thinkingComponent=hidden?new Text(theme.italic(theme.fg("thinkingText",this.hiddenThinkingLabel)),this.outputPad,0):markdownBlock(';
const hiddenThinkingClick =
	'addVisibleChild(new MouseRegion(thinkingComponent,event=>{if(!(event.type!=="click"||event.button!=="left"))return this.thinkingVisibilityOverrides.set(runIndex,!hidden),this.lastMessage&&this.updateContent(this.lastMessage),{handled:!0}})),needsSpacer=!0';
const zoneAnchor = 'var OSC133_ZONE_START="\\x1B]133;A\\x07"';
const addMessageToChat = "addMessageToChat(message,options){switch(message.role){";
const lastUsageInfo =
	"function getLastAssistantUsageInfo(messages){for(let i=messages.length-1;i>=0;i--){let usage=getAssistantUsage(messages[i]);if(usage)return{usage,index:i}}}";
const thresholdTokens = "else contextTokens=directContextTokens;return shouldCompact(";

/** A chunk carrying every target the patches rewrite, with the shapes the real bundle uses. */
function chunkSource(): string {
	return [
		"function loadedResources(){",
		block,
		"}",
		"{",
		steeringLabel,
		"}",
		"{",
		followUpLabel,
		"}",
		zoneAnchor,
		',OSC133_ZONE_END="x";',
		"var AssistantMessageComponent=class extends Container{updateContent(){",
		`let ${hiddenThinkingRow}x);`,
		hiddenThinkingClick,
		"}};",
		`function ${addMessageToChat}case"user":break}}`,
		"var renderCurrentSessionState=function(){this.chatContainer.clear(),this.renderInitialMessages()};",
		lastUsageInfo,
		`function check(){if(x)y();${thresholdTokens}a)}`,
	].join("");
}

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
	writeFileSync(chunkPath, chunkSource(), "utf8");

	assert.deepEqual(patchRuntime(pkgDir), [chunkPath]);
	const patched = readFileSync(chunkPath, "utf8");
	assert.match(patched, /new ExpandableText\(/);
	assert.match(patched, /Queued until this turn ends/);
	assert.match(patched, /hiddenThinkingRow\(this,runIndex\)/);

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

test("folds hidden thinking rows and resets the burst at turn boundaries", () => {
	const patched = foldHiddenThinking(chunkSource());
	assert.ok(patched);
	assert.match(patched, /thinkingComponent=hidden\?hiddenThinkingRow\(this,runIndex\)/);
	assert.match(patched, /hiddenThinkingToggle\(this,runIndex,!hidden\)/);
	assert.match(patched, /function hiddenThinkingNewBurst/);
	assert.match(patched, /addMessageToChat\(message,options\)\{message\.role==="user"&&hiddenThinkingNewBurst\(\);switch\(message\.role\)\{/);
	assert.match(patched, /this\.chatContainer\.clear\(\),hiddenThinkingNewBurst\(\),this\.renderInitialMessages/);
	assert.ok(!patched.includes("this.hiddenThinkingLabel)),this.outputPad,0)"));
});

test("foldHiddenThinking returns undefined when the row is absent", () => {
	assert.equal(foldHiddenThinking("nothing here"), undefined);
});

interface FakeThinkingMessage {
	hiddenThinkingLabel: string;
	outputPad: number;
	lastMessage: string | undefined;
	thinkingVisibilityOverrides: Map<number, boolean>;
	invalidations: number;
	updates: number;
	invalidate(): void;
	updateContent(message: string): void;
}

interface HiddenThinkingFold {
	hiddenThinkingRow(owner: FakeThinkingMessage, runIndex: number): { render(width: number): string[] };
	hiddenThinkingNewBurst(): void;
	hiddenThinkingToggle(owner: FakeThinkingMessage, runIndex: number, show: boolean): void;
}

class FakeText {
	readonly text: string;
	readonly pad: number;

	constructor(text: string, pad = 0) {
		this.text = text;
		this.pad = pad;
	}

	render(): string[] {
		return [`${" ".repeat(this.pad)}${this.text}`];
	}
}

function fakeMessage(label = "∴ thinking · click to expand"): FakeThinkingMessage {
	return {
		hiddenThinkingLabel: label,
		outputPad: 1,
		lastMessage: "message",
		thinkingVisibilityOverrides: new Map<number, boolean>(),
		invalidations: 0,
		updates: 0,
		invalidate() {
			this.invalidations += 1;
		},
		updateContent() {
			this.updates += 1;
		},
	};
}

function loadFold(): HiddenThinkingFold {
	const factory = new Function(
		"theme",
		"Text",
		`${THINKING_FOLD_HELPERS}\nreturn { hiddenThinkingRow, hiddenThinkingNewBurst, hiddenThinkingToggle };`,
	);
	const theme = { italic: (text: string) => text, fg: (_color: string, text: string) => text };
	return factory(theme, FakeText) as HiddenThinkingFold;
}

test("one row draws a burst of thinking and counts the rest into it", () => {
	const fold = loadFold();
	const first = fakeMessage();
	const second = fakeMessage();
	const head = fold.hiddenThinkingRow(first, 0);
	assert.deepEqual(head.render(80), [" ∴ thinking · click to expand"]);

	const follower = fold.hiddenThinkingRow(second, 0);
	assert.deepEqual(follower.render(80), []);
	assert.equal(first.invalidations, 1);
	assert.deepEqual(head.render(80), [" ∴ thinking ×2 · click to expand"]);

	assert.equal(fold.hiddenThinkingRow(first, 0), head);
	assert.deepEqual(head.render(80), [" ∴ thinking ×2 · click to expand"]);
});

test("a new turn starts a burst of its own", () => {
	const fold = loadFold();
	const first = fakeMessage();
	const head = fold.hiddenThinkingRow(first, 0);
	fold.hiddenThinkingRow(fakeMessage(), 0);

	fold.hiddenThinkingNewBurst();
	const nextHead = fold.hiddenThinkingRow(fakeMessage(), 0);
	assert.deepEqual(nextHead.render(80), [" ∴ thinking · click to expand"]);
	assert.deepEqual(head.render(80), [" ∴ thinking ×2 · click to expand"]);
});

test("clicking a folded row expands every thinking run in the burst", () => {
	const fold = loadFold();
	const first = fakeMessage();
	const second = fakeMessage();
	fold.hiddenThinkingRow(first, 0);
	fold.hiddenThinkingRow(second, 0);

	fold.hiddenThinkingToggle(first, 0, false);
	assert.equal(first.thinkingVisibilityOverrides.get(0), false);
	assert.equal(second.thinkingVisibilityOverrides.get(0), false);
	assert.equal(first.updates, 1);
	assert.equal(second.updates, 1);
});

test("a patch that breaks the bundle is rolled back", (t) => {
	const pkgDir = mkdtempSync(join(tmpdir(), "pi-patch-runtime-"));
	t.after(() => rmSync(pkgDir, { recursive: true, force: true }));
	const chunksDir = join(pkgDir, "dist", "bundle", "chunks");
	mkdirSync(chunksDir, { recursive: true });
	const chunkPath = join(chunksDir, "interactive.js");
	// The thinking helpers land before the zone constants, so a for-header there turns the file invalid.
	writeFileSync(chunkPath, chunkSource().replace(`${zoneAnchor},OSC133_ZONE_END="x";`, `for(${zoneAnchor};0;){}`), "utf8");

	assert.throws(() => patchRuntime(pkgDir), /no longer parses/);
	const restored = readFileSync(chunkPath, "utf8");
	assert.ok(!restored.includes("hiddenThinkingBurst"));
});

interface UsageInfo {
	readonly index: number;
}
type LastUsageInfo = (messages: readonly object[]) => UsageInfo | undefined;

/** Runs the patched getLastAssistantUsageInfo against pi's own token helpers. */
function loadLastUsageInfo(): LastUsageInfo {
	const patched = ignoreImplausibleUsage(chunkSource());
	assert.ok(patched);
	const start = patched.indexOf("function getLastAssistantUsageInfo");
	const end = patched.indexOf("function check(");
	const getAssistantUsage = (msg: { role: string; usage?: { totalTokens: number } }) =>
		msg.role === "assistant" && msg.usage && msg.usage.totalTokens > 0 ? msg.usage : undefined;
	const factory = new Function(
		"getAssistantUsage",
		"calculateContextTokens",
		"estimateTokens",
		`${patched.slice(start, end)}\nreturn getLastAssistantUsageInfo;`,
	);
	return factory(getAssistantUsage, calculateContextTokens, estimateTokens) as LastUsageInfo;
}

function reply(totalTokens: number, model = "claude-opus-5-5") {
	return {
		role: "assistant",
		provider: "cpa-cheap-claude",
		model,
		stopReason: "toolUse",
		content: [{ type: "toolCall", id: "t", name: "bash", arguments: { command: "ls" } }],
		usage: { input: 0, output: 0, cacheRead: totalTokens, cacheWrite: 0, totalTokens },
	};
}
const toolResult = { role: "toolResult", toolCallId: "t", toolName: "bash", content: [{ type: "text", text: "x".repeat(4000) }] };

// Readings #99 and #100 of the k3s session that showed 27% then 74% of a 1M window.
test("a reading far above what the turn added falls back to the previous one", () => {
	const lastUsageInfo = loadLastUsageInfo();
	assert.equal(lastUsageInfo([reply(260_000), toolResult, reply(744_223)])?.index, 0);
});

test("a reading that grew by what the turn added is kept", () => {
	const lastUsageInfo = loadLastUsageInfo();
	assert.equal(lastUsageInfo([reply(260_000), toolResult, reply(262_500)])?.index, 2);
	assert.equal(lastUsageInfo([reply(744_223), toolResult, reply(267_181)])?.index, 2);
});

test("a model switch allows the tokenizer to double the reading, not more", () => {
	const lastUsageInfo = loadLastUsageInfo();
	assert.equal(lastUsageInfo([reply(100_000, "gpt-6.3-astra"), toolResult, reply(180_000)])?.index, 2);
	// k3s session 01a269b6: gpt read 251k, then claude's first reply claimed 1.3M and started a compaction.
	assert.equal(lastUsageInfo([reply(251_326, "gpt-6.3-astra"), toolResult, reply(1_297_284)])?.index, 0);
});

test("a reading far below the estimate is ignored", () => {
	const lastUsageInfo = loadLastUsageInfo();
	const history = Array.from({ length: 100 }, () => toolResult);
	assert.equal(lastUsageInfo([...history, reply(2)]), undefined);
	assert.equal(lastUsageInfo([...history, reply(150_000), toolResult, reply(2)])?.index, 100);
});

test("the threshold compaction check reads the checked estimate", () => {
	const patched = ignoreImplausibleUsage(chunkSource());
	assert.ok(patched);
	assert.ok(!patched.includes(thresholdTokens));
	assert.match(patched, /contextTokens=estimateContextTokens\(this\.agent\.state\.messages\)\.tokens/);
});

// k3s session 01a26a7c: two inflated readings in a row, then the true size.
test("a second inflated reading in a row is checked against the last accepted one", () => {
	const lastUsageInfo = loadLastUsageInfo();
	assert.equal(lastUsageInfo([reply(299_797), toolResult, reply(842_713), toolResult, reply(848_940)])?.index, 0);
	assert.equal(lastUsageInfo([reply(299_797), toolResult, reply(842_713), reply(848_940), reply(304_223)])?.index, 4);
});

test("a wrong baseline stops hiding readings after 8 responses", () => {
	const lastUsageInfo = loadLastUsageInfo();
	const readings = [reply(2), ...Array.from({ length: 8 }, () => reply(300_000))];
	assert.equal(lastUsageInfo(readings.slice(0, 8))?.index, 0);
	assert.equal(lastUsageInfo(readings)?.index, 8);
});

// k3s session 01a26a7c: twelve 2-token readings, then 1.09M, which started a compaction at ~25%.
test("a run of too-low readings does not leave an inflated one without a baseline", () => {
	const lastUsageInfo = loadLastUsageInfo();
	const history = Array.from({ length: 100 }, () => toolResult);
	const zeros = Array.from({ length: 12 }, () => reply(2));
	assert.equal(lastUsageInfo([...history, reply(300_000), ...zeros, toolResult, reply(1_093_356)])?.index, 100);
});
