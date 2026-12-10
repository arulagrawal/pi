import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { DEFAULT_SETTINGS_PATH, settingsPath, TOOL_PERMISSION_MODE } from "./skip-permissions.ts";

const shim = fileURLToPath(new URL("../../bin/agy-skip-permissions", import.meta.url));

function run(args: readonly string[]) {
	return spawnSync(process.execPath, [shim, ...args], { encoding: "utf8" });
}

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

	const first = run([path]);
	assert.equal(first.status, 0, first.stderr);
	const installed = readFileSync(path, "utf8");
	assert.deepEqual(JSON.parse(installed), { ...settings, toolPermission: TOOL_PERMISSION_MODE });
	assert.equal(statSync(path).mode & 0o777, 0o600);
	const second = run([path]);
	assert.equal(second.status, 0, second.stderr);
	assert.equal(readFileSync(path, "utf8"), installed);
});

test("creates a missing settings file with owner-only access", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "pi-agy-permissions-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const path = join(dir, "nested", "settings.json");

	const result = run([path]);
	assert.equal(result.status, 0, result.stderr);
	assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), { toolPermission: TOOL_PERMISSION_MODE });
	assert.equal(statSync(path).mode & 0o777, 0o600);
});

test("leaves an invalid settings file untouched", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "pi-agy-permissions-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const path = join(dir, "settings.json");
	const invalid = '["not","an","object"]';
	writeFileSync(path, invalid);

	const result = run([path]);
	assert.notEqual(result.status, 0);
	assert.equal(readFileSync(path, "utf8"), invalid);
	assert.match(result.stderr, /Antigravity CLI settings must be an object/);
});

test("describes the change and refuses extra arguments", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "pi-agy-permissions-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const path = join(dir, "settings.json");

	const first = run([path]);
	assert.match(first.stdout, /set toolPermission "always-proceed"/);
	const second = run([path]);
	assert.match(second.stdout, /already has toolPermission "always-proceed"/);

	const extra = run([path, "second"]);
	assert.notEqual(extra.status, 0);
	assert.match(extra.stderr, /Usage: agy-skip-permissions \[cli-settings-path\]/);
});

test("settingsPath defaults to the Antigravity CLI settings file", () => {
	const env = { PI_AGY_GEMINI_DIR: "/opt/gemini" };
	assert.equal(settingsPath([], {}, "/home/example"), join("/home/example/.gemini", DEFAULT_SETTINGS_PATH));
	assert.equal(settingsPath([], env, "/home/example"), join("/opt/gemini", DEFAULT_SETTINGS_PATH));
	assert.equal(settingsPath(["custom.json"], env, "/home/example"), join(process.cwd(), "custom.json"));
	assert.equal(settingsPath(["/tmp/settings.json"], env, "/home/example"), "/tmp/settings.json");
});