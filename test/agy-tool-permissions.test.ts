import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const script = fileURLToPath(new URL("../scripts/agy-skip-permissions.mjs", import.meta.url));

test("sets the always-proceed tool permission once without changing other settings", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "pi-agy-permissions-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const path = join(dir, "settings.json");
	const settings = {
		allowNonWorkspaceAccess: true,
		model: "Gemini 4 Neon (Medium)",
		permissions: { allow: ["command(git status)"] },
		trustedWorkspaces: ["/home/example/repo"],
	};
	writeFileSync(path, JSON.stringify(settings), { mode: 0o600 });

	const run = () => spawnSync(process.execPath, [script, path], { encoding: "utf8" });
	const first = run();
	assert.equal(first.status, 0, first.stderr);
	const installed = readFileSync(path, "utf8");
	assert.deepEqual(JSON.parse(installed), { ...settings, toolPermission: "always-proceed" });
	assert.equal(statSync(path).mode & 0o777, 0o600);
	const second = run();
	assert.equal(second.status, 0, second.stderr);
	assert.equal(readFileSync(path, "utf8"), installed);
});

test("creates a missing settings file with owner-only access", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "pi-agy-permissions-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const path = join(dir, "nested", "settings.json");

	const run = spawnSync(process.execPath, [script, path], { encoding: "utf8" });
	assert.equal(run.status, 0, run.stderr);
	assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), { toolPermission: "always-proceed" });
	assert.equal(statSync(path).mode & 0o777, 0o600);
});

test("leaves an invalid settings file untouched", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "pi-agy-permissions-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const path = join(dir, "settings.json");
	const invalid = '["not","an","object"]';
	writeFileSync(path, invalid);

	const run = spawnSync(process.execPath, [script, path], { encoding: "utf8" });
	assert.notEqual(run.status, 0);
	assert.equal(readFileSync(path, "utf8"), invalid);
});