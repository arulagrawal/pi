import assert from "node:assert/strict";
import test from "node:test";
import { bumpManifest, bumpRange, gitSpecRepository, pinGitPackages } from "./update.ts";

test("exact pins stay exact and carets stay carets", () => {
	assert.equal(bumpRange("1.2.3", "1.3.0"), "1.3.0");
	assert.equal(bumpRange("^7.0.2", "7.1.0"), "^7.1.0");
});

test("every dependency table moves to the latest release and the changes are listed", () => {
	const { manifest, bumps } = bumpManifest(
		{
			name: "x",
			dependencies: { "pi-web-access": "0.48.0", "pi-subagents": "0.90.0" },
			devDependencies: { typescript: "^7.0.2" },
		},
		{ "pi-web-access": "0.49.0", "pi-subagents": "0.90.0", typescript: "7.1.0" },
	);
	assert.deepEqual(manifest, {
		name: "x",
		dependencies: { "pi-web-access": "0.49.0", "pi-subagents": "0.90.0" },
		devDependencies: { typescript: "^7.1.0" },
	});
	assert.deepEqual(bumps, [
		{ name: "pi-web-access", from: "0.48.0", to: "0.49.0" },
		{ name: "typescript", from: "^7.0.2", to: "^7.1.0" },
	]);
});

test("a package without a known release is left alone", () => {
	const { manifest, bumps } = bumpManifest({ dependencies: { a: "1.0.0" } }, {});
	assert.deepEqual(manifest, { dependencies: { a: "1.0.0" } });
	assert.deepEqual(bumps, []);
});

test("git specs name their repository with or without a pin", () => {
	assert.equal(gitSpecRepository("git:github.com/arulagrawal/pstack"), "github.com/arulagrawal/pstack");
	assert.equal(gitSpecRepository("git:github.com/arulagrawal/pstack@abc"), "github.com/arulagrawal/pstack");
	assert.equal(gitSpecRepository("npm:pi-web-access"), undefined);
});

test("git packages move to the remote head and everything else is untouched", () => {
	const heads = { "github.com/arulagrawal/pstack": "f".repeat(40) };
	const object = { source: "git:github.com/other/x", extensions: [] };
	assert.deepEqual(
		pinGitPackages(["git:github.com/arulagrawal/pstack@old", "npm:a", object], heads),
		[`git:github.com/arulagrawal/pstack@${"f".repeat(40)}`, "npm:a", object],
	);
});
