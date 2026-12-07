import { closeSync, openSync, readFileSync, readSync, statSync } from "node:fs";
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
	detectImageMimeFromBytes,
	PastedImageRegistry,
	processBracketedPasteChunk,
	type BracketedPasteBufferState,
	type ImageProbe,
	type ImageReader,
} from "../src/pasted-images.ts";

const MAX_PROBE_BYTES = 16;
const MAX_IMAGE_FILE_BYTES = 25 * 1024 * 1024;

const probeDiskImage: ImageProbe = (resolvedPath) => {
	try {
		const stat = statSync(resolvedPath);
		if (!stat.isFile() || stat.size < 12 || stat.size > MAX_IMAGE_FILE_BYTES) {
			return undefined;
		}
		const fd = openSync(resolvedPath, "r");
		try {
			const header = new Uint8Array(MAX_PROBE_BYTES);
			const bytesRead = readSync(fd, header, 0, MAX_PROBE_BYTES, 0);
			return detectImageMimeFromBytes(header.subarray(0, bytesRead));
		} finally {
			closeSync(fd);
		}
	} catch {
		return undefined;
	}
};

const readDiskImage: ImageReader = (resolvedPath) => {
	try {
		const stat = statSync(resolvedPath);
		if (!stat.isFile() || stat.size < 12 || stat.size > MAX_IMAGE_FILE_BYTES) {
			return undefined;
		}
		const bytes = readFileSync(resolvedPath);
		const mimeType = detectImageMimeFromBytes(bytes);
		if (!mimeType) return undefined;
		return { bytes, mimeType };
	} catch {
		return undefined;
	}
};

class PastedImageChipEditor extends CustomEditor {
	private readonly pasteState: BracketedPasteBufferState = { inPaste: false, buffer: "" };
	private readonly registry: PastedImageRegistry;
	private readonly getCwd: () => string;
	private readonly uiTheme: Theme;
	private readonly onModelCommand: (query?: string) => boolean;
	private outerWidth = 0;
	private lastBottomBorder = "";

	constructor(
		tui: TUI,
		theme: EditorTheme,
		keybindings: KeybindingsManager,
		uiTheme: Theme,
		registry: PastedImageRegistry,
		getCwd: () => string,
		onModelCommand: (query?: string) => boolean,
	) {
		super(tui, theme, keybindings);
		this.uiTheme = uiTheme;
		this.registry = registry;
		this.getCwd = getCwd;
		this.onModelCommand = onModelCommand;

		let delegateSubmit: ((text: string) => void) | undefined;
		Object.defineProperty(this, "onSubmit", {
			configurable: true,
			enumerable: true,
			get: (): ((text: string) => void) | undefined => {
				if (!delegateSubmit) return undefined;
				return (text: string) => {
					const trimmed = text.trim();
					if (trimmed === "/model" || trimmed.startsWith("/model ")) {
						const query = trimmed.startsWith("/model ") ? trimmed.slice(7).trim() : undefined;
						if (this.onModelCommand(query)) {
							return;
						}
					}
					delegateSubmit?.(text);
				};
			},
			set: (fn: ((text: string) => void) | undefined) => {
				delegateSubmit = fn;
			},
		});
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
		const promptPrefix = this.uiTheme.fg("accent", "> ");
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
			const rewritten = this.registry.rewritePastedText(pastedContent, probeDiskImage, this.getCwd());
			return rewritten.entries.length > 0 ? this.formatChipWithSpacing(rewritten.text) : pastedContent;
		});
		if (emit.length > 0) {
			super.handleInput(emit);
		}
	}

	override insertTextAtCursor(text: string): void {
		const rewritten = this.registry.rewritePastedText(text, probeDiskImage, this.getCwd());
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
		const resolved = registry.resolvePromptAttachments(event.text, readDiskImage, ctx.cwd);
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
