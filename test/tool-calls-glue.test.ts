import assert from "node:assert/strict";
import test from "node:test";
import { createFakePi, createFakeTheme } from "./support/fake-pi.ts";
import { loadExtension } from "./support/pi-runtime.ts";

const extension = await loadExtension("minimal-tool-calls");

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

function setup(nextFallback?: Record<string, unknown>) {
	const fake = createFakePi();
	(extension.default as (pi: unknown) => void)(fake.api);
	assert.equal(fake.toolRenderers.length, 1, "extension must register exactly one tool renderer");

	const build = (toolName: string) =>
		fake.toolRenderers[0]!(toolName, () => nextFallback) as {
			renderShell: string;
			renderCall: (args: unknown, theme: any, context: RenderContext) => { render(width: number): string[] };
			renderResult: (
				result: unknown,
				options: { expanded: boolean },
				theme: any,
				context: RenderContext,
			) => { render(width: number): string[] };
		};

	return { fake, build, theme: createFakeTheme() };
}

function linesOf(component: { render(width: number): string[] }, width = 120): string[] {
	return component.render(width).map((line) => line.trimEnd());
}

function textOf(component: { render(width: number): string[] }): string {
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
		renderResult: () => ({ render: () => ["Agy step completed"] }),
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
			return { render: () => ["fallback output"] };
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
