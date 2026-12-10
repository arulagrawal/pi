import type { ImageContent } from "@earendil-works/pi-ai";
import {
	CustomEditor,
	type ExtensionAPI,
	type ExtensionContext,
	type KeybindingsManager,
	type Theme,
} from "@earendil-works/pi-coding-agent";
import type { EditorTheme, TUI } from "@earendil-works/pi-tui";
import {
	PastedImageRegistry,
	probeImageFile,
	processBracketedPasteChunk,
	readImageFile,
	type BracketedPasteBufferState,
} from "./images.ts";
import { interceptSubmit } from "./submit-intercept.ts";

/** Two columns of padding leave room for the accent-colored `> ` prompt prefix. */
const PADDING_X = 2;
/** Below this width the editor has no room for the prompt padding, so it renders plain. */
const MIN_PADDED_WIDTH = 7;
/** The first line below the top border holds the prompt; every later line is continuation. */
const FIRST_PROMPT_LINE = 1;

class PastedImageChipEditor extends CustomEditor {
	private readonly pasteState: BracketedPasteBufferState = { inPaste: false, buffer: "" };
	private readonly registry: PastedImageRegistry;
	private readonly getCwd: () => string;
	private readonly uiTheme: Theme;
	private readonly onModelCommand: (query?: string) => boolean;

	constructor(
		tui: TUI,
		theme: EditorTheme,
		keybindings: KeybindingsManager,
		uiTheme: Theme,
		registry: PastedImageRegistry,
		getCwd: () => string,
		onModelCommand: (query?: string) => boolean,
	) {
		super(tui, theme, keybindings, { paddingX: PADDING_X });
		this.uiTheme = uiTheme;
		this.registry = registry;
		this.getCwd = getCwd;
		this.onModelCommand = onModelCommand;

		interceptSubmit(this, (text) => {
			const trimmed = text.trim();
			if (trimmed !== "/model" && !trimmed.startsWith("/model ")) return false;
			const query = trimmed.startsWith("/model ") ? trimmed.slice(7).trim() : undefined;
			return this.onModelCommand(query);
		});
	}

	override render(width: number): string[] {
		// The host also applies its own editor padding, so restate ours on every render.
		const paddingX = width >= MIN_PADDED_WIDTH ? PADDING_X : 0;
		this.setPaddingX(paddingX);
		const lines = super.render(width);
		if (paddingX === 0) return lines;

		const first = lines[FIRST_PROMPT_LINE];
		if (first === undefined || !first.startsWith("  ")) return lines;
		const out = [...lines];
		out[FIRST_PROMPT_LINE] = `${this.uiTheme.fg("accent", "> ")}${first.slice(PADDING_X)}`;
		return out;
	}

	private formatChipWithSpacing(chipText: string): string {
		const cursor = this.getCursor();
		const line = this.getLines()[cursor.line] ?? "";
		const prevChar = cursor.col > 0 ? line[cursor.col - 1] ?? "" : "";
		const nextChar = line[cursor.col] ?? "";
		const leading = prevChar && !/\s/.test(prevChar) && !/^\s/.test(chipText) ? " " : "";
		const trailing = nextChar && !/\s/.test(nextChar) && !/\s$/.test(chipText) ? " " : "";
		return `${leading}${chipText}${trailing}`;
	}

	override handleInput(data: string): void {
		const { emit } = processBracketedPasteChunk(data, this.pasteState, (pastedContent) => {
			const rewritten = this.registry.rewritePastedText(pastedContent, probeImageFile, this.getCwd());
			return rewritten.entries.length > 0 ? this.formatChipWithSpacing(rewritten.text) : pastedContent;
		});
		if (emit.length > 0) {
			super.handleInput(emit);
		}
	}

	override insertTextAtCursor(text: string): void {
		const rewritten = this.registry.rewritePastedText(text, probeImageFile, this.getCwd());
		super.insertTextAtCursor(
			rewritten.entries.length > 0 ? this.formatChipWithSpacing(rewritten.text) : text,
		);
	}
}

export default function pastedImageChipsExtension(pi: ExtensionAPI): void {
	const registry = new PastedImageRegistry();

	pi.on("session_start", (_event, ctx) => {
		registry.clear();
		if (!ctx.hasUI) return;
		const dispatchModelCommand = (query?: string): boolean => {
			const payload: { query?: string; ctx: ExtensionContext; handled: boolean } = {
				query,
				ctx,
				handled: false,
			};
			pi.events.emit("arul:open-model-picker", payload);
			return payload.handled;
		};
		ctx.ui.setEditorComponent(
			(tui, theme, keybindings) =>
				new PastedImageChipEditor(
					tui,
					theme,
					keybindings,
					ctx.ui.theme,
					registry,
					() => ctx.cwd,
					dispatchModelCommand,
				),
		);
	});

	pi.on("input", (event, ctx) => {
		const resolved = registry.resolvePromptAttachments(event.text, readImageFile, ctx.cwd);
		if (resolved.images.length === 0 && resolved.text === event.text) {
			return { action: "continue" };
		}
		const combinedImages: ImageContent[] = [
			...(event.images ?? []),
			...resolved.images,
		];
		return {
			action: "transform",
			text: resolved.text,
			images: combinedImages,
		};
	});
}
