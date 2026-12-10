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
	assert.deepEqual(linesOf(component), ["  line one", "  line two"]);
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
	assert.deepEqual(linesOf(component), ["fallback output"]);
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

test("ctrl+o opens a folded run back into its own rows", async () => {
	const reads = [
		callMessage(toolCall("t1", "read", { path: "/repo/src/a.ts" }), toolCall("t2", "read", { path: "/repo/src/b.ts" })),
		toolResultEntry("t1"),
		toolResultEntry("t2"),
	];
	const { build, theme } = await resumedSession("expanded", reads);
	const read = build("read");

	const head = read.renderCall({ path: "/repo/src/a.ts" }, theme, renderContext({ cwd: "/repo", toolCallId: "t1", expanded: true }));
	assert.equal(textOf(head), "● Read (src/a.ts)");

	const member = read.renderCall({ path: "/repo/src/b.ts" }, theme, renderContext({ cwd: "/repo", toolCallId: "t2", expanded: true }));
	assert.equal(textOf(member), "● Read (src/b.ts)");

	const output = { content: [{ type: "text", text: "file body" }] };
	const body = read.renderResult(output, { expanded: true }, theme, renderContext({ cwd: "/repo", toolCallId: "t2" }));
	assert.deepEqual(linesOf(body), ["  file body"]);
});

test("a call that has not finished yet keeps its own row", async () => {
	const entries = [
		callMessage(toolCall("t1", "read", { path: "/repo/a.ts" }), toolCall("t2", "read", { path: "/repo/b.ts" })),
		toolResultEntry("t1"),
		toolResultEntry("t2"),
		callMessage(toolCall("t3", "read", { path: "/repo/c.ts" })),
	];
	const { build, theme } = await resumedSession("pending", entries);
	const read = build("read");

	const head = read.renderCall({ path: "/repo/a.ts" }, theme, renderContext({ cwd: "/repo", toolCallId: "t1" }));
	assert.match(textOf(head), /Read 2 files/);

	const running = read.renderCall({ path: "/repo/c.ts" }, theme, renderContext({ cwd: "/repo", toolCallId: "t3", isPartial: true }));
	assert.equal(textOf(running), "● Read (c.ts)");
});

test("without a session every call keeps its own row", () => {
	const { build, theme } = setup();
	const read = build("read");
	const first = read.renderCall({ path: "/repo/src/a.ts" }, theme, renderContext({ cwd: "/repo", toolCallId: "t1" }));
	assert.equal(textOf(first), "● Read (src/a.ts) (ctrl+o to expand)");
});
