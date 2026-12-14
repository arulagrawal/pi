import assert from "node:assert/strict";
import test from "node:test";
import type { ExtensionContext, Theme, ToolRenderers } from "@earendil-works/pi-coding-agent";
import { createFakePi, createFakeTheme } from "../../test/support/fake-pi.ts";

import * as extension from "./index.ts";

interface RenderContext {
	cwd: string;
	argsComplete: boolean;
	isPartial: boolean;
	executionStarted: boolean;
	durationMs?: number;
	isError: boolean;
	expanded: boolean;
	[key: string]: unknown;
}

function renderContext(overrides: Partial<RenderContext> = {}): RenderContext {
	return {
		cwd: "/home/arul/repos/pi",
		argsComplete: true,
		isPartial: false,
		executionStarted: true,
		isError: false,
		expanded: false,
		...overrides,
	};
}

interface RenderedRenderer {
	renderShell: string;
	renderCall: (args: unknown, theme: Theme, context: RenderContext) => Renderable;
	renderResult: (
		result: unknown,
		options: { expanded: boolean },
		theme: Theme,
		context: RenderContext,
	) => Renderable;
}

interface Renderable {
	render(width: number): readonly string[];
	handleMouse?(event: unknown): unknown;
}

function click(component: Renderable): void {
	component.handleMouse?.({ type: "click", button: "left" });
}

function setup(nextFallback?: Partial<ToolRenderers>) {
	const fake = createFakePi();
	extension.default(fake.api);
	assert.equal(fake.toolRenderers.length, 1, "extension must register exactly one tool renderer");

	const build = (toolName: string) =>
		// The renderers read more context than the test stub provides; assertions only cover the stub's fields.
		fake.toolRenderers[0]!(toolName, () => nextFallback) as unknown as RenderedRenderer;

	return { fake, build, theme: createFakeTheme() };
}

function linesOf(component: Renderable, width = 120): string[] {
	return component.render(width).map((line) => line.trimEnd());
}

function textOf(component: Renderable): string {
	return linesOf(component).join("\n");
}

test("renderCall renders a finished call with verb, detail, and expand hint", () => {
	const { build, theme } = setup();
	const renderers = build("read");
	assert.equal(renderers.renderShell, "self");

	const line = textOf(
		renderers.renderCall({ path: "src/tool-call-format.ts" }, theme, renderContext()),
	);
	assert.match(line, /● Read \(src\/tool-call-format\.ts\)/);
	assert.match(line, /\(ctrl\+o to expand\)/);
});

test("renderCall omits the expand hint while the call is still running", () => {
	const { build, theme } = setup();
	const renderers = build("bash");

	const partial = textOf(
		renderers.renderCall({ command: "npm test" }, theme, renderContext({ argsComplete: false })),
	);
	assert.match(partial, /● Ran \(npm test\)/);
	assert.doesNotMatch(partial, /ctrl\+o to expand/);

	const noDuration = textOf(
		renderers.renderCall(
			{ command: "npm test" },
			theme,
			renderContext({ executionStarted: false, durationMs: undefined }),
		),
	);
	assert.doesNotMatch(noDuration, /ctrl\+o to expand/);
});

test("renderCall shows the expand hint once a duration is known", () => {
	const { build, theme } = setup();
	const renderers = build("bash");
	const line = textOf(
		renderers.renderCall(
			{ command: "npm test" },
			theme,
			renderContext({ executionStarted: false, durationMs: 42 }),
		),
	);
	assert.match(line, /ctrl\+o to expand/);
});

test("individual changes show the todo id, status and number of edit blocks", () => {
	const { build, theme } = setup();
	const draw = (name: string, args: unknown) => textOf(build(name).renderCall(args, theme, renderContext({ expanded: true })));
	assert.equal(draw("todo", { action: "update", id: 3, status: "completed" }), "● Todo (#3 completed)");
	assert.equal(draw("edit", { path: "a.ts", edits: [{}, {}] }), "● 2 edits (a.ts)");
});

test("an expanded schedule wakeup shows the full prompt", () => {
	const { build, theme } = setup();
	const renderers = build("schedule_wakeup");
	const prompt = "30-minute progress update on the live tcg_nl test. Pull the audit DB, check the latest rows, and report new failures.";
	const collapsed = textOf(renderers.renderCall({ delaySeconds: 1800, prompt }, theme, renderContext()));
	assert.match(collapsed, /\.\.\.\)/);
	const expanded = linesOf(renderers.renderCall({ delaySeconds: 1800, prompt }, theme, renderContext({ expanded: true })), 200);
	assert.deepEqual(expanded, [`● Schedule wakeup (${prompt})`]);
});

test("renderCall tolerates unknown tools and empty args", () => {
	const { build, theme } = setup();
	const renderers = build("mystery_tool");
	const line = textOf(renderers.renderCall({}, theme, renderContext()));
	assert.match(line, /● /);
	assert.doesNotMatch(line, /undefined/);
});

test("collapsed error results show only the first line, truncated to 120 characters", () => {
	const { build, theme } = setup();
	const renderers = build("bash");
	const longLine = "x".repeat(400);
	const component = renderers.renderResult(
		{ content: [{ type: "text", text: `${longLine}\nsecond line` }] },
		{ expanded: false },
		theme,
		renderContext({ isError: true }),
	);
	const lines = linesOf(component, 200);
	assert.equal(lines.length, 1);
	assert.ok(lines[0]!.includes("x".repeat(120)), "first line must be kept");
	assert.ok(!lines[0]!.includes("x".repeat(121)), "first line must be truncated to 120 characters");
	assert.ok(!lines.join("\n").includes("second line"), "later lines must be dropped when collapsed");
});

test("agy_run keeps its live progress renderer when collapsed", () => {
	const { build, theme } = setup({
		renderShell: "self",
		renderResult: () => ({ render: () => ["Agy step completed"], invalidate() {} }),
	});
	const result = build("agy_run").renderResult(
		{ content: [{ type: "text", text: "Agy step completed" }] },
		{ expanded: false }, theme, renderContext({ isPartial: true }),
	);
	assert.deepEqual(linesOf(result), ["Agy step completed"]);
});

test("collapsed successful results render nothing", () => {
	const { build, theme } = setup();
	const renderers = build("bash");
	const component = renderers.renderResult(
		{ content: [{ type: "text", text: "all good" }] },
		{ expanded: false },
		theme,
		renderContext(),
	);
	assert.deepEqual(linesOf(component), []);
});

test("expanded results indent text when no fallback renderer exists", () => {
	const { build, theme } = setup();
	const renderers = build("bash");
	const component = renderers.renderResult(
		{ content: [{ type: "text", text: "line one\nline two" }] },
		{ expanded: true },
		theme,
		renderContext(),
	);
	assert.deepEqual(linesOf(component), ["  │ line one", "  │ line two"]);
});

test("expanded results delegate to the previous renderer when one exists", () => {
	const fallbackCalls: unknown[] = [];
	const { build, theme } = setup({
		renderResult: (...args: unknown[]) => {
			fallbackCalls.push(args);
			return { render: () => ["fallback output"], invalidate() {} };
		},
	});
	const renderers = build("bash");
	const result = { content: [{ type: "text", text: "ignored" }] };
	const component = renderers.renderResult(result, { expanded: true }, theme, renderContext());

	assert.equal(fallbackCalls.length, 1);
	assert.deepEqual(linesOf(component), ["  │ fallback output"]);
});

test("expanded bash output stays grouped under each command, including wrapped rows", () => {
	const { build, theme } = setup({
		renderResult: () => ({ render: (width) => ["a".repeat(width), "next"], invalidate() {} }),
	});
	const bash = build("bash");
	const ctx = renderContext({ expanded: true, args: { command: "npm test" } });
	const output = bash.renderResult({ content: [] }, { expanded: true }, theme, ctx);
	assert.deepEqual(linesOf(output, 10), ["  │ aaaaaa", "  │ next"]);
});

test("expanded results with no text render nothing", () => {
	const { build, theme } = setup();
	const renderers = build("bash");
	const component = renderers.renderResult(
		{ content: [{ type: "image", data: "..." }] },
		{ expanded: true },
		theme,
		renderContext(),
	);
	assert.deepEqual(linesOf(component), []);
});
test("renderCall looks identical for native, Antigravity, and MCP-bridged tool names", () => {
	const { build, theme } = setup();
	const render = (name: string, args: Record<string, unknown>) =>
		textOf(build(name).renderCall(args, theme, renderContext()));

	const native = render("bash", { command: "gh repo create x --private" });
	assert.match(native, /● Ran \(gh repo create x --private\) \(ctrl\+o to expand\)/);
	assert.equal(render("agy_bash", { command: "gh repo create x --private", kind: "execute" }), native);
	assert.equal(render("mcp__custom-tools__bash", { command: "gh repo create x --private" }), native);
	assert.equal(render("agy_bash", { title: "Run gh repo create x --private" }), native);
});

interface SessionStub {
	getSessionId(): string;
	getLeafId(): string;
	getEntries(): readonly unknown[];
	getBranch(): readonly unknown[];
}

function sessionStub(id: string, entries: readonly unknown[]): SessionStub {
	const withIds = entries.map((entry, index) => ({ id: `${id}-${index}`, ...(entry as object) }));
	return {
		getSessionId: () => id,
		getLeafId: () => `${id}-${withIds.length - 1}`,
		getEntries: () => withIds,
		getBranch: () => withIds,
	};
}

function toolCall(id: string, name: string, args: Record<string, unknown> = {}): Record<string, unknown> {
	return { type: "toolCall", id, name, arguments: args };
}

function callMessage(...parts: Record<string, unknown>[]): Record<string, unknown> {
	return { type: "message", message: { role: "assistant", content: parts } };
}

function toolResultEntry(toolCallId: string): Record<string, unknown> {
	return { type: "message", message: { role: "toolResult", toolCallId, isError: false, content: [{ type: "text", text: "ok" }] } };
}

async function resumedSession(id: string, entries: readonly unknown[]) {
	const context = setup();
	// A stub session manager is deliberate: the renderers only read the branch and its ids.
	await context.fake.fireEvent(
		"session_start",
		{ reason: "resume" },
		{ sessionManager: sessionStub(id, entries) } as unknown as ExtensionContext,
	);
	return context;
}

const androidSetup = 'export ANDROID_HOME=/opt/homebrew/share/android-commandlinetools; export PATH="$ANDROID_HOME/platform-tools:$PATH"; ';

test("a folded run shows the commands after shared setup on one row", async () => {
	const commands = ["adb devices", "adb get-state", "adb shell id"];
	const { build, theme } = await resumedSession("commands", [
		callMessage(...commands.map((cmd, i) => toolCall(`t${i}`, "bash", { command: androidSetup + cmd }))),
		...commands.map((_, i) => toolResultEntry(`t${i}`)),
	]);
	const head = build("bash").renderCall({ command: androidSetup + commands[0] }, theme, renderContext({ toolCallId: "t0" }));
	assert.deepEqual(linesOf(head, 80), ["● Ran 3 commands (adb devices, adb get-state, adb shell id) (ctrl+o to expand)"]);
	assert.deepEqual(linesOf(head, 55), ["● Ran 3 commands (adb de…ces, adb ge…ate, adb sh… id)"]);
});

test("a single command previews the action and expands to the full invocation", () => {
	const { build, theme } = setup();
	const command = androidSetup + "adb devices";
	const bash = build("bash");
	assert.equal(textOf(bash.renderCall({ command }, theme, renderContext())), "● Ran (adb devices) (ctrl+o to expand)");
	assert.deepEqual(linesOf(bash.renderCall({ command }, theme, renderContext({ expanded: true })), 200), [`● Ran (${command})`]);
});

test("a run of read calls folds into one row and hides every result", async () => {
	const reads = [
		callMessage(toolCall("t1", "read", { path: "/repo/src/a.ts" }), toolCall("t2", "read", { path: "/repo/src/b.ts" })),
		toolResultEntry("t1"),
		toolResultEntry("t2"),
	];
	const { build, theme } = await resumedSession("folds", reads);
	const read = build("read");
	const head = read.renderCall({ path: "/repo/src/a.ts" }, theme, renderContext({ cwd: "/repo", toolCallId: "t1" }));
	assert.equal(textOf(head), "● Read 2 files (src/a.ts, src/b.ts) (ctrl+o to expand)");

	const member = read.renderCall({ path: "/repo/src/b.ts" }, theme, renderContext({ cwd: "/repo", toolCallId: "t2" }));
	assert.deepEqual(linesOf(member), []);

	for (const id of ["t1", "t2"]) {
		const output = { content: [{ type: "text", text: "file body" }] };
		assert.deepEqual(linesOf(read.renderResult(output, { expanded: false }, theme, renderContext({ cwd: "/repo", toolCallId: id }))), []);
	}
});

test("ctrl+o opens a folded run into a command list with one output", async () => {
	const reads = [
		callMessage(toolCall("t1", "read", { path: "/repo/src/a.ts" }), toolCall("t2", "read", { path: "/repo/src/b.ts" })),
		toolResultEntry("t1"),
		toolResultEntry("t2"),
	];
	const { build, theme } = await resumedSession("expanded", reads);
	const read = build("read");
	const output = { content: [{ type: "text", text: "file body" }] };

	const head = read.renderCall({ path: "/repo/src/a.ts" }, theme, renderContext({ cwd: "/repo", toolCallId: "t1", expanded: true }));
	assert.deepEqual(linesOf(head), [
		"● Read 2 files · click a command for its output · ctrl+o to collapse",
		"▾ 1/2 ● Read (src/a.ts)",
	]);
	assert.deepEqual(linesOf(read.renderResult(output, { expanded: false }, theme, renderContext({ cwd: "/repo", toolCallId: "t1" }))), [
		"  file body",
	]);

	const member = read.renderCall({ path: "/repo/src/b.ts" }, theme, renderContext({ cwd: "/repo", toolCallId: "t2" }));
	assert.deepEqual(linesOf(member), ["▸ 2/2 ● Read (src/b.ts)"]);
	assert.deepEqual(linesOf(read.renderResult(output, { expanded: false }, theme, renderContext({ cwd: "/repo", toolCallId: "t2" }))), []);

	click(member);
	assert.deepEqual(linesOf(read.renderCall({ path: "/repo/src/b.ts" }, theme, renderContext({ cwd: "/repo", toolCallId: "t2" }))), [
		"▾ 2/2 ● Read (src/b.ts)",
	]);
	assert.deepEqual(linesOf(read.renderResult(output, { expanded: false }, theme, renderContext({ cwd: "/repo", toolCallId: "t2" }))), [
		"  file body",
	]);
	assert.deepEqual(linesOf(read.renderResult(output, { expanded: false }, theme, renderContext({ cwd: "/repo", toolCallId: "t1" }))), []);
});

test("expanding a folded run from its head reveals member rows and opens one output at a time", async () => {
	const commands = ["echo a", "echo b", "echo c"];
	const { build, theme } = await resumedSession("click-expand", [
		callMessage(...commands.map((command, i) => toolCall(`t${i}`, "bash", { command }))),
		...commands.map((_, i) => toolResultEntry(`t${i}`)),
	]);
	const bash = build("bash");
	const invalidated: string[] = [];
	const ctx = (id: string, expanded = false) =>
		renderContext({ cwd: "/repo", toolCallId: id, expanded, invalidate: () => invalidated.push(id) });

	const head = bash.renderCall({ command: "echo a" }, theme, ctx("t0"));
	assert.match(textOf(head), /Ran 3 commands/);
	for (const id of ["t0", "t1", "t2"]) {
		bash.renderCall({ command: "echo a" }, theme, ctx(id));
		if (id !== "t0") assert.deepEqual(linesOf(bash.renderCall({ command: "echo a" }, theme, ctx(id))), []);
	}

	const expandedHead = bash.renderCall({ command: "echo a" }, theme, ctx("t0", true));
	assert.match(textOf(expandedHead), /click a command for its output/);
	assert.deepEqual([...new Set(invalidated)].sort(), ["t1", "t2"]);
	const member = bash.renderCall({ command: "echo b" }, theme, ctx("t1"));
	assert.deepEqual(linesOf(member), ["▸ 2/3 ● Ran (echo b)"]);
	const memberOutput = { content: [{ type: "text", text: "ok" }] };
	assert.deepEqual(linesOf(bash.renderResult(memberOutput, { expanded: false }, theme, ctx("t1"))), []);

	click(member);
	assert.deepEqual(linesOf(bash.renderCall({ command: "echo b" }, theme, ctx("t1"))), ["▾ 2/3 ● Ran (echo b)"]);
	assert.deepEqual(linesOf(bash.renderResult(memberOutput, { expanded: false }, theme, ctx("t1"))), ["  │ ok"]);
	assert.deepEqual(
		linesOf(bash.renderResult({ content: [{ type: "text", text: "a" }] }, { expanded: false }, theme, ctx("t0"))),
		[],
	);

	bash.renderCall({ command: "echo a" }, theme, ctx("t0", false));
	assert.deepEqual(linesOf(bash.renderCall({ command: "echo b" }, theme, ctx("t1"))), []);
});

test("a call that is still running folds into its run with no expand hint", async () => {
	const entries = [
		callMessage(toolCall("t1", "read", { path: "/repo/a.ts" }), toolCall("t2", "read", { path: "/repo/b.ts" })),
		toolResultEntry("t1"),
		toolResultEntry("t2"),
		callMessage(toolCall("t3", "read", { path: "/repo/c.ts" })),
	];
	const { build, theme } = await resumedSession("pending", entries);
	const read = build("read");

	const head = read.renderCall({ path: "/repo/a.ts" }, theme, renderContext({ cwd: "/repo", toolCallId: "t1" }));
	assert.equal(textOf(head), "● Read 3 files (a.ts, b.ts, c.ts)");

	const running = read.renderCall({ path: "/repo/c.ts" }, theme, renderContext({ cwd: "/repo", toolCallId: "t3", isPartial: true }));
	assert.deepEqual(linesOf(running), []);
});

test("without a session every call keeps its own row", () => {
	const { build, theme } = setup();
	const read = build("read");
	const first = read.renderCall({ path: "/repo/src/a.ts" }, theme, renderContext({ cwd: "/repo", toolCallId: "t1" }));
	assert.equal(textOf(first), "● Read (src/a.ts) (ctrl+o to expand)");
});

/**
 * Drives the extension the way the host does: the model streams a message, tools
 * run, results land, and the message is saved to the branch last. Each row
 * is drawn at the moment the host would draw it.
 */
async function liveTranscript() {
	const entries: Record<string, unknown>[] = [];
	const session = {
		getSessionId: () => "live",
		getLeafId: () => `live-${entries.length - 1}`,
		getEntries: () => entries,
		getBranch: () => entries,
	};
	const { fake, build, theme } = setup();
	// A stub session manager is deliberate: the renderers only read the branch and its ids.
	await fake.fireEvent("session_start", { reason: "new" }, { sessionManager: session } as unknown as ExtensionContext);

	const redraws: string[] = [];
	const ctx = {} as unknown as ExtensionContext;
	return {
		redraws,
		/** The model streams a message holding these parts. */
		stream: (...parts: Record<string, unknown>[]) =>
			fake.fireEvent("message_update", { type: "message_update", message: { role: "assistant", content: parts } }, ctx),
		/** The host finishes a tool. */
		finish: (toolCallId: string, options: { isError?: boolean; image?: boolean } = {}) =>
			fake.fireEvent(
				"tool_execution_end",
				{
					type: "tool_execution_end",
					toolCallId,
					isError: options.isError ?? false,
					result: { content: options.image ? [{ type: "image" }] : [{ type: "text", text: "ok" }] },
				},
				ctx,
			),
		/** The host saves a message to the branch. */
		save: (entry: Record<string, unknown>) => entries.push({ id: `live-${entries.length}`, ...entry }),
		/** The host draws a row. */
		draw: (toolName: string, toolCallId: string, args: Record<string, unknown>) =>
			linesOf(
				build(toolName).renderCall(args, theme, renderContext({ cwd: "/repo", toolCallId, invalidate: () => redraws.push(toolCallId) })),
			),
	};
}

test("a row that joins a run is never drawn on its own", async () => {
	const live = await liveTranscript();

	await live.stream(toolCall("t1", "bash", { command: "echo a" }));
	assert.deepEqual(live.draw("bash", "t1", { command: "echo a" }), ["● Ran (echo a) (ctrl+o to expand)"]);
	await live.finish("t1");
	live.save(callMessage(toolCall("t1", "bash", { command: "echo a" })));
	live.save(toolResultEntry("t1"));

	await live.stream(toolCall("t2", "bash", { command: "echo b" }));
	assert.deepEqual(live.redraws, ["t1"], "the first row is redrawn into the run before the new row exists");
	assert.deepEqual(live.draw("bash", "t2", { command: "echo b" }), [], "the new row is hidden from its first frame");
	assert.deepEqual(live.draw("bash", "t1", { command: "echo a" }), ["● Ran 2 commands (echo a, echo b)"]);

	live.save(callMessage(toolCall("t2", "bash", { command: "echo b" })));
	await live.finish("t2");
	live.save(toolResultEntry("t2"));
	assert.deepEqual(live.redraws, ["t1", "t1"], "finishing the last call refreshes the run");
	assert.deepEqual(live.draw("bash", "t1", { command: "echo a" }), ["● Ran 2 commands (echo a, echo b) (ctrl+o to expand)"]);
	assert.deepEqual(live.draw("bash", "t2", { command: "echo b" }), []);
});

test("a call that follows new assistant text starts its own row and leaves earlier rows alone", async () => {
	const live = await liveTranscript();
	await live.stream(toolCall("t1", "read", { path: "/repo/a.ts" }));
	live.draw("read", "t1", { path: "/repo/a.ts" });
	await live.finish("t1");
	live.save(callMessage(toolCall("t1", "read", { path: "/repo/a.ts" })));
	live.save(toolResultEntry("t1"));

	await live.stream({ type: "text", text: "Now the next file." }, toolCall("t2", "read", { path: "/repo/b.ts" }));
	assert.deepEqual(live.redraws, []);
	assert.deepEqual(live.draw("read", "t2", { path: "/repo/b.ts" }), ["● Read (b.ts) (ctrl+o to expand)"]);
});

test("a call that fails steps out of its run and shows its own row", async () => {
	const live = await liveTranscript();
	await live.stream(toolCall("t1", "bash", { command: "ok" }));
	live.draw("bash", "t1", { command: "ok" });
	await live.finish("t1");
	live.save(callMessage(toolCall("t1", "bash", { command: "ok" })));
	live.save(toolResultEntry("t1"));
	await live.stream(toolCall("t2", "bash", { command: "boom" }));
	live.draw("bash", "t2", { command: "boom" });
	live.draw("bash", "t1", { command: "ok" });
	live.redraws.length = 0;

	await live.finish("t2", { isError: true });
	assert.deepEqual([...live.redraws].sort(), ["t1", "t2"]);
	assert.deepEqual(live.draw("bash", "t1", { command: "ok" }), ["● Ran (ok) (ctrl+o to expand)"]);
	assert.match(live.draw("bash", "t2", { command: "boom" }).join("\n"), /Ran \(boom\)/);
});

for (const [tool, first, second, expected] of [
	["todo", { action: "update", id: 2, status: "completed" }, { action: "update", id: 3, status: "in-progress" }, "● 2 todo changes (#2 completed, #3 in progress)"],
	["edit", { path: "/repo/a.ts", edits: [{}, {}] }, { path: "/repo/a.ts", edits: [{}] }, "● 3 edits in 1 file (a.ts)"],
	["edit", { path: "/repo/a.ts" }, { path: "/repo/b.ts" }, "● Edited 2 files (a.ts, b.ts)"],
	["write", { path: "/repo/a.ts" }, { path: "/repo/b.ts" }, "● Wrote 2 files (a.ts, b.ts)"],
	["grep", { pattern: "foo" }, { pattern: "bar" }, "● Explored 2 times (foo, bar)"],
	["web_search", { query: "one" }, { query: "two" }, "● Searched 2 times (one, two)"],
	["mcp__custom-tools__bash", { command: "ls" }, { command: "pwd" }, "● Ran 2 commands (ls, pwd)"],
] as const) {
	test(`${tool} calls fold at draw time like any other tool`, async () => {
		const live = await liveTranscript();
		await live.stream(toolCall("t1", tool, first));
		live.draw(tool, "t1", first);
		await live.finish("t1");
		live.save(callMessage(toolCall("t1", tool, first)));
		live.save(toolResultEntry("t1"));

		await live.stream(toolCall("t2", tool, second));
		assert.deepEqual(live.draw(tool, "t2", second), []);
		assert.deepEqual(live.draw(tool, "t1", first), [expected]);
	});
}
