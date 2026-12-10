import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
	detectImageMimeFromBytes,
	normalizeCandidateImagePath,
	PastedImageRegistry,
	probeImageFile,
	processBracketedPasteChunk,
	readImageFile,
	tokenizeShellPaths,
	type BracketedPasteBufferState,
} from "./images.ts";

const PNG_HEADER = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const JPEG_HEADER = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
const TEXT_BYTES = new TextEncoder().encode("not an image at all");

test("detectImageMimeFromBytes verifies magic bytes", () => {
	assert.equal(detectImageMimeFromBytes(PNG_HEADER), "image/png");
	assert.equal(detectImageMimeFromBytes(JPEG_HEADER), "image/jpeg");
	assert.equal(detectImageMimeFromBytes(TEXT_BYTES), undefined);
});

test("tokenizeShellPaths unescapes Rex backslash-escaped screenshot paths", () => {
	const rexPaste =
		"/home/arul/.local/state/rex/uploads/654561-ad2e4a5ce0a8bc02/01a25218-d71a-7be0-8858-78ef7e1b3a90/999af228-986c-4327-98f7-acacdb35a63d/Screenshot\\ 2026-12-07\\ at\\ 23.31.30.png";
	const tokens = tokenizeShellPaths(rexPaste);
	assert.deepEqual(tokens, [
		"/home/arul/.local/state/rex/uploads/654561-ad2e4a5ce0a8bc02/01a25218-d71a-7be0-8858-78ef7e1b3a90/999af228-986c-4327-98f7-acacdb35a63d/Screenshot 2026-12-07 at 23.31.30.png",
	]);
});

test("normalizeCandidateImagePath handles file URLs and quoted paths", () => {
	assert.equal(
		normalizeCandidateImagePath("file:///tmp/my%20shot.png"),
		"/tmp/my shot.png",
	);
	assert.equal(normalizeCandidateImagePath("/tmp/notes.txt"), undefined);
});

test("PastedImageRegistry rewrites single and batched pasted image paths to [pasted image N]", () => {
	const registry = new PastedImageRegistry();
	const known = new Map<string, "image/png" | "image/jpeg">([
		["/home/arul/.local/state/rex/uploads/a/Screenshot 2026-12-07 at 23.31.30.png", "image/png"],
		["/tmp/second.jpg", "image/jpeg"],
	]);
	const probe = (p: string) => known.get(p);

	const first = registry.rewritePastedText(
		"/home/arul/.local/state/rex/uploads/a/Screenshot\\ 2026-12-07\\ at\\ 23.31.30.png",
		probe,
	);
	assert.equal(first.text, "[pasted image 1]");
	assert.equal(first.entries.length, 1);

	const batch = registry.rewritePastedText(
		"\"/home/arul/.local/state/rex/uploads/a/Screenshot 2026-12-07 at 23.31.30.png\" /tmp/second.jpg ",
		probe,
	);
	assert.equal(batch.text, "[pasted image 1] [pasted image 2] ");
	assert.equal(batch.entries.length, 2);
});

test("PastedImageRegistry leaves normal text pastes untouched even if they mention an image path", () => {
	const registry = new PastedImageRegistry();
	const probe = () => "image/png" as const;
	const text = "please inspect /tmp/foo.png for contrast issues";
	const result = registry.rewritePastedText(text, probe);
	assert.equal(result.text, text);
	assert.equal(result.entries.length, 0);
});

test("resolvePromptAttachments attaches image bytes for placeholders and raw inline paths", () => {
	const registry = new PastedImageRegistry();
	registry.register("/tmp/first.png", "image/png");

	const files = new Map<string, { bytes: Uint8Array; mimeType: "image/png" | "image/jpeg" }>([
		["/tmp/first.png", { bytes: PNG_HEADER, mimeType: "image/png" }],
		["/tmp/Screenshot 1.jpg", { bytes: JPEG_HEADER, mimeType: "image/jpeg" }],
	]);
	const reader = (p: string) => files.get(p);

	const resolved = registry.resolvePromptAttachments(
		"Compare [pasted image 1] with /tmp/Screenshot\\ 1.jpg please",
		reader,
	);
	assert.equal(resolved.text, "Compare [pasted image 1] with [pasted image 2] please");
	assert.equal(resolved.images.length, 2);
	assert.equal(resolved.images[0]?.mimeType, "image/png");
	assert.equal(resolved.images[1]?.mimeType, "image/jpeg");
});

test("readImageFile and probeImageFile agree on disk images and reject non-images", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "pi-image-files-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const pngPath = join(dir, "shot.png");
	writeFileSync(pngPath, PNG_HEADER);

	const loaded = readImageFile(pngPath);
	assert.equal(loaded?.mimeType, "image/png");
	assert.deepEqual(Array.from(loaded?.bytes ?? []), Array.from(PNG_HEADER));
	assert.equal(probeImageFile(pngPath), "image/png");

	const textPath = join(dir, "notes.txt");
	writeFileSync(textPath, TEXT_BYTES);
	const runtPath = join(dir, "runt.png");
	writeFileSync(runtPath, PNG_HEADER.subarray(0, 4));
	for (const rejected of [textPath, runtPath, join(dir, "missing.png")]) {
		assert.equal(readImageFile(rejected), undefined, `${rejected} must not be read as an image`);
		assert.equal(probeImageFile(rejected), undefined, `${rejected} must not probe as an image`);
	}
});

test("processBracketedPasteChunk buffers split chunks and rewrites only paste payload", () => {
	const state: BracketedPasteBufferState = { inPaste: false, buffer: "" };
	const c1 = processBracketedPasteChunk("hi \x1b[200~/tmp/my\\ ", state, () => "[pasted image 1]");
	assert.equal(c1.emit, "hi ");
	assert.equal(c1.pending, true);

	const c2 = processBracketedPasteChunk("shot.png\x1b[201~!", state, (pasted) => {
		assert.equal(pasted, "/tmp/my\\ shot.png");
		return "[pasted image 1]";
	});
	assert.equal(c2.emit, "\x1b[200~[pasted image 1]\x1b[201~!");
	assert.equal(c2.pending, false);
});
