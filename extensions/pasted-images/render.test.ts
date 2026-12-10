import assert from "node:assert/strict";
import test from "node:test";
import type { EditorTheme, TUI } from "@earendil-works/pi-tui";
import { Editor } from "@earendil-works/pi-tui";
import type { Theme } from "@earendil-works/pi-coding-agent";
import {
	createFakeCtx,
	createFakeKeybindings,
	createFakePi,
	createFakeTheme,
} from "../../test/support/fake-pi.ts";

import * as extension from "./index.ts";

/**
 * The prompt-prefix implementation this extension used before it asked the
 * editor for two columns of padding. Kept verbatim as the differential oracle:
 * the new editor must render the same lines, only shifted the documented way.
 */
class ReferenceChipEditor extends Editor {
	private outerWidth = 0;
	private lastBottomBorder = "";
	private readonly accent: (text: string) => string;

	constructor(tui: TUI, theme: EditorTheme, accent: (text: string) => string) {
		super(tui, theme);
		this.accent = accent;
	}

	protected override renderTopBorder(width: number, hiddenLineCount: number): string {
		return super.renderTopBorder(this.outerWidth > 0 ? this.outerWidth : width, hiddenLineCount);
	}

	protected override renderBottomBorder(width: number, hiddenLineCount: number): string {
		const rendered = super.renderBottomBorder(
			this.outerWidth > 0 ? this.outerWidth : width,
			hiddenLineCount,
		);
		this.lastBottomBorder = rendered;
		return rendered;
	}

	override render(width: number): string[] {
		if (width <= 6) {
			this.outerWidth = 0;
			return super.render(width);
		}
		this.outerWidth = width;
		this.lastBottomBorder = "";
		const lines = super.render(width - 2);
		this.outerWidth = 0;
		if (lines.length < 3) return lines;

		const bottomIdx = this.lastBottomBorder ? lines.lastIndexOf(this.lastBottomBorder) : lines.length - 1;
		const effectiveBottomIdx = bottomIdx > 0 ? bottomIdx : lines.length - 1;
		const promptPrefix = this.accent("> ");
		const indentPrefix = "  ";

		const out: string[] = [lines[0]!];
		for (let i = 1; i < effectiveBottomIdx; i++) {
			out.push(`${i === 1 ? promptPrefix : indentPrefix}${lines[i]}`);
		}
		out.push(lines[effectiveBottomIdx]!);
		for (let i = effectiveBottomIdx + 1; i < lines.length; i++) {
			out.push(`${indentPrefix}${lines[i]}`);
		}
		return out;
	}
}

function renderTui(): TUI {
	// Rendering reads the terminal size and may request a repaint; nothing else of the TUI is used.
	return { terminal: { columns: 100, rows: 40 }, requestRender() {} } as unknown as TUI;
}

async function mountChipEditor(options: { theme?: Theme } = {}) {
	const fake = createFakePi();
	extension.default(fake.api);
	const holder = createFakeCtx({ hasUI: true, theme: options.theme });
	await fake.fireEvent("session_start", {}, holder.ctx);
	assert.equal(holder.editorCalls.length, 1, "extension must install the chip editor");
	const editor = holder.editorCalls[0]!(renderTui(), createFakeTheme(), createFakeKeybindings());
	return editor;
}

test("the new editor renders the same lines as the prefix implementation", async () => {
	const editor = await mountChipEditor();
	const theme = createFakeTheme();
	const accent = (text: string) => theme.fg("accent", text);
	const editorTheme = theme as unknown as EditorTheme;

	const cases: readonly { readonly width: number; readonly text: string; readonly kind: string }[] = [
		{ width: 40, text: "hello", kind: "one line" },
		{ width: 24, text: "hello", kind: "one line" },
		{ width: 12, text: "hello", kind: "one line" },
		{ width: 40, text: "", kind: "empty prompt" },
		{ width: 24, text: "", kind: "empty prompt" },
		{ width: 40, text: "one\ntwo\nthree", kind: "multi-line" },
		{ width: 24, text: "one\ntwo\nthree", kind: "multi-line" },
		{ width: 12, text: "one\ntwo\nthree", kind: "multi-line" },
		{ width: 40, text: "alpha beta gamma delta epsilon zeta", kind: "wrapped" },
		{ width: 24, text: "alpha beta gamma delta epsilon zeta", kind: "wrapped" },
		{ width: 17, text: "alpha beta gamma delta epsilon zeta", kind: "wrapped" },
		{ width: 6, text: "hello", kind: "narrow" },
		{ width: 6, text: "one\ntwo", kind: "narrow" },
		{ width: 5, text: "hello", kind: "narrow" },
		{ width: 4, text: "hello", kind: "narrow" },
		{ width: 3, text: "hello", kind: "narrow" },
		{ width: 2, text: "hello", kind: "narrow" },
		{ width: 1, text: "hello", kind: "narrow" },
	];

	for (const { width, text, kind } of cases) {
		const reference = new ReferenceChipEditor(renderTui(), editorTheme, accent);
		reference.setText(text);
		editor.setText(text);
		assert.deepEqual(
			editor.render(width),
			reference.render(width),
			`${kind} at width ${width}: text ${JSON.stringify(text)}`,
		);
	}
});

test("only the first prompt line carries the accent prefix", async () => {
	const markedTheme = {
		fg: (color: string, text: string) => (color === "accent" ? `<accent>${text}</accent>` : text),
	} as unknown as Theme;
	const editor = await mountChipEditor({ theme: markedTheme });

	editor.setText("one\ntwo");
	const lines = editor.render(24);

	assert.ok(lines[1]?.startsWith("<accent>> </accent>one"), `prompt line: ${JSON.stringify(lines[1])}`);
	assert.equal(lines[2]?.startsWith("  two"), true, `continuation line: ${JSON.stringify(lines[2])}`);
	assert.doesNotMatch(lines[1] ?? "", /^  /, "the prefix replaces the padding, it does not add to it");
});

test("the prompt padding returns after a narrow render", async () => {
	const editor = await mountChipEditor();
	editor.setText("hello");
	const narrow = editor.render(6);
	assert.equal(narrow[1]?.startsWith("> "), false, "a narrow editor keeps its plain layout");
	assert.equal((editor as Editor).getPaddingX(), 0);

	const wide = editor.render(24);
	assert.equal(wide[1]?.startsWith("> hello"), true, `wide prompt line: ${JSON.stringify(wide[1])}`);
	assert.equal((editor as Editor).getPaddingX(), 2);
});