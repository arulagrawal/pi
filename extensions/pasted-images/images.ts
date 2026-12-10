import { closeSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";

export type SupportedImageMime = "image/png" | "image/jpeg" | "image/webp" | "image/gif";

export interface PastedImageEntry {
	readonly id: number;
	readonly placeholder: string;
	readonly path: string;
	readonly mimeType: SupportedImageMime;
}

export interface PastedImageAttachment {
	readonly type: "image";
	readonly data: string;
	readonly mimeType: SupportedImageMime;
}

export type ImageProbe = (resolvedPath: string) => SupportedImageMime | undefined;
export type ImageReader = (resolvedPath: string) => { readonly bytes: Uint8Array; readonly mimeType: SupportedImageMime } | undefined;

const IMAGE_EXTENSION_RE = /\.(?:png|jpe?g|webp|gif)$/i;
const PLACEHOLDER_RE = /\[pasted image (\d+)\]/g;
const MIN_IMAGE_BYTES = 12;
const IMAGE_HEADER_BYTES = 16;
export const MAX_IMAGE_BYTES = 25 * 1024 * 1024;

export function detectImageMimeFromBytes(bytes: Uint8Array): SupportedImageMime | undefined {
	if (bytes.length < MIN_IMAGE_BYTES) return undefined;
	if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
		return "image/png";
	}
	if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
		return "image/jpeg";
	}
	if (
		bytes[0] === 0x47 &&
		bytes[1] === 0x49 &&
		bytes[2] === 0x46 &&
		bytes[3] === 0x38 &&
		(bytes[4] === 0x37 || bytes[4] === 0x39) &&
		bytes[5] === 0x61
	) {
		return "image/gif";
	}
	if (
		bytes[0] === 0x52 &&
		bytes[1] === 0x49 &&
		bytes[2] === 0x46 &&
		bytes[3] === 0x46 &&
		bytes[8] === 0x57 &&
		bytes[9] === 0x45 &&
		bytes[10] === 0x42 &&
		bytes[11] === 0x50
	) {
		return "image/webp";
	}
	return undefined;
}

/** Shared size gate: both the probe and the reader reject directories, runt files, and files over the cap. */
function imageFileSize(resolvedPath: string): number | undefined {
	try {
		const stat = statSync(resolvedPath);
		if (!stat.isFile() || stat.size < MIN_IMAGE_BYTES || stat.size > MAX_IMAGE_BYTES) return undefined;
		return stat.size;
	} catch {
		return undefined;
	}
}

/** Reads a whole image file, or returns undefined when it is not a supported image of an acceptable size. */
export function readImageFile(
	resolvedPath: string,
): { readonly bytes: Uint8Array; readonly mimeType: SupportedImageMime } | undefined {
	if (imageFileSize(resolvedPath) === undefined) return undefined;
	try {
		const bytes = readFileSync(resolvedPath);
		const mimeType = detectImageMimeFromBytes(bytes);
		return mimeType ? { bytes, mimeType } : undefined;
	} catch {
		return undefined;
	}
}

/**
 * Header-only probe for the paste path. Turning pasted text into a chip only needs the magic bytes, so this
 * reads 16 bytes instead of loading a full screenshot (up to the size cap) just to name its mime type.
 */
export function probeImageFile(resolvedPath: string): SupportedImageMime | undefined {
	if (imageFileSize(resolvedPath) === undefined) return undefined;
	try {
		const fd = openSync(resolvedPath, "r");
		try {
			const header = new Uint8Array(IMAGE_HEADER_BYTES);
			const bytesRead = readSync(fd, header, 0, IMAGE_HEADER_BYTES, 0);
			return detectImageMimeFromBytes(header.subarray(0, bytesRead));
		} finally {
			closeSync(fd);
		}
	} catch {
		return undefined;
	}
}

export function tokenizeShellPaths(input: string): string[] {
	const tokens: string[] = [];
	let current = "";
	let quote: "'" | '"' | undefined;
	let escaped = false;

	for (let i = 0; i < input.length; i++) {
		const ch = input[i]!;
		if (escaped) {
			current += ch;
			escaped = false;
			continue;
		}
		if (quote === "'") {
			if (ch === "'") {
				quote = undefined;
			} else {
				current += ch;
			}
			continue;
		}
		if (quote === '"') {
			if (ch === '"') {
				quote = undefined;
			} else if (ch === "\\" && i + 1 < input.length) {
				const next = input[i + 1]!;
				if (next === '"' || next === "\\" || next === "$" || next === "`") {
					current += next;
					i++;
				} else {
					current += ch;
				}
			} else {
				current += ch;
			}
			continue;
		}
		if (ch === "\\") {
			escaped = true;
			continue;
		}
		if (ch === "'" || ch === '"') {
			quote = ch;
			continue;
		}
		if (/\s/.test(ch)) {
			if (current.length > 0) {
				tokens.push(current);
				current = "";
			}
			continue;
		}
		current += ch;
	}

	if (escaped) current += "\\";
	if (current.length > 0) tokens.push(current);
	return tokens;
}

export function normalizeCandidateImagePath(rawToken: string, cwd = process.cwd()): string | undefined {
	let candidate = rawToken.trim();
	if (!candidate) return undefined;

	if (candidate.startsWith("file://")) {
		try {
			const url = new URL(candidate);
			if (url.protocol !== "file:") return undefined;
			candidate = decodeURIComponent(url.pathname);
		} catch {
			return undefined;
		}
	}

	if (!IMAGE_EXTENSION_RE.test(candidate)) return undefined;

	if (candidate === "~") return undefined;
	if (candidate.startsWith("~/")) {
		return resolve(homedir(), candidate.slice(2));
	}
	if (candidate.startsWith("/") || candidate.startsWith("./") || candidate.startsWith("../")) {
		return resolve(cwd, candidate);
	}
	return undefined;
}

export class PastedImageRegistry {
	private nextId = 1;
	private readonly byId = new Map<number, PastedImageEntry>();
	private readonly byPath = new Map<string, PastedImageEntry>();

	clear(): void {
		this.nextId = 1;
		this.byId.clear();
		this.byPath.clear();
	}

	get(id: number): PastedImageEntry | undefined {
		return this.byId.get(id);
	}

	register(resolvedPath: string, mimeType: SupportedImageMime): PastedImageEntry {
		const existing = this.byPath.get(resolvedPath);
		if (existing) return existing;

		const id = this.nextId++;
		const entry: PastedImageEntry = {
			id,
			placeholder: `[pasted image ${id}]`,
			path: resolvedPath,
			mimeType,
		};
		this.byId.set(id, entry);
		this.byPath.set(resolvedPath, entry);
		return entry;
	}

	rewritePastedText(
		pastedText: string,
		probe: ImageProbe,
		cwd = process.cwd(),
	): { readonly text: string; readonly entries: readonly PastedImageEntry[] } {
		const trimmed = pastedText.trim();
		if (!trimmed) return { text: pastedText, entries: [] };

		const tokens = tokenizeShellPaths(trimmed);
		if (tokens.length === 0) return { text: pastedText, entries: [] };

		const resolvedList: { readonly path: string; readonly mimeType: SupportedImageMime }[] = [];
		for (const token of tokens) {
			const resolvedPath = normalizeCandidateImagePath(token, cwd);
			if (!resolvedPath) return { text: pastedText, entries: [] };
			const mimeType = probe(resolvedPath);
			if (!mimeType) return { text: pastedText, entries: [] };
			resolvedList.push({ path: resolvedPath, mimeType });
		}

		const entries = resolvedList.map((item) => this.register(item.path, item.mimeType));
		const leadingSpace = /^\s/.test(pastedText) ? " " : "";
		const trailingSpace = /\s$/.test(pastedText) ? " " : "";
		const joined = entries.map((entry) => entry.placeholder).join(" ");
		return {
			text: `${leadingSpace}${joined}${trailingSpace}`,
			entries,
		};
	}

	resolvePromptAttachments(
		promptText: string,
		reader: ImageReader,
		cwd = process.cwd(),
	): { readonly text: string; readonly images: readonly PastedImageAttachment[] } {
		const attachedPaths = new Set<string>();
		const images: PastedImageAttachment[] = [];

		const attachPath = (resolvedPath: string): PastedImageEntry | undefined => {
			const loaded = reader(resolvedPath);
			if (!loaded || loaded.bytes.length === 0 || loaded.bytes.length > MAX_IMAGE_BYTES) {
				return undefined;
			}
			const entry = this.register(resolvedPath, loaded.mimeType);
			if (!attachedPaths.has(entry.path)) {
				attachedPaths.add(entry.path);
				images.push({
					type: "image",
					data: Buffer.from(loaded.bytes).toString("base64"),
					mimeType: loaded.mimeType,
				});
			}
			return entry;
		};

		for (const match of promptText.matchAll(PLACEHOLDER_RE)) {
			const id = Number(match[1]);
			const entry = this.byId.get(id);
			if (entry) {
				attachPath(entry.path);
			}
		}

		const rewrittenText = rewriteInlineImagePathsInPrompt(promptText, cwd, attachPath);
		return { text: rewrittenText, images };
	}
}

function rewriteInlineImagePathsInPrompt(
	promptText: string,
	cwd: string,
	attachPath: (resolvedPath: string) => PastedImageEntry | undefined,
): string {
	// Match shell-escaped or plain absolute/home/file:// image paths not already inside placeholders.
	const rawPathRe = /(?:file:\/\/(?:\\.|[^\s"'`])+|[~/](?:\\.|[^\s"'`])+|\.\.?\/(?:\\.|[^\s"'`])+)\.(?:png|jpe?g|webp|gif)\b/gi;
	return promptText.replace(rawPathRe, (rawMatch) => {
		const unescaped = tokenizeShellPaths(rawMatch)[0] ?? rawMatch;
		const resolvedPath = normalizeCandidateImagePath(unescaped, cwd);
		if (!resolvedPath) return rawMatch;
		const entry = attachPath(resolvedPath);
		return entry ? entry.placeholder : rawMatch;
	});
}

export interface BracketedPasteBufferState {
	inPaste: boolean;
	buffer: string;
}

export function processBracketedPasteChunk(
	data: string,
	state: BracketedPasteBufferState,
	transformPaste: (pastedContent: string) => string,
): { readonly emit: string; readonly pending: boolean } {
	const START = "\x1b[200~";
	const END = "\x1b[201~";

	let remaining = data;
	let output = "";

	while (remaining.length > 0) {
		if (!state.inPaste) {
			const startIdx = remaining.indexOf(START);
			if (startIdx === -1) {
				output += remaining;
				break;
			}
			output += remaining.slice(0, startIdx);
			remaining = remaining.slice(startIdx + START.length);
			state.inPaste = true;
			state.buffer = "";
		} else {
			const endIdx = remaining.indexOf(END);
			if (endIdx === -1) {
				state.buffer += remaining;
				remaining = "";
				break;
			}
			state.buffer += remaining.slice(0, endIdx);
			const transformed = transformPaste(state.buffer);
			output += `${START}${transformed}${END}`;
			state.inPaste = false;
			state.buffer = "";
			remaining = remaining.slice(endIdx + END.length);
		}
	}

	return { emit: output, pending: state.inPaste };
}
