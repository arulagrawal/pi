import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const script = fileURLToPath(new URL("../scripts/agy-allow-all-commands.mjs", import.meta.url));

test("adds the shared shell grant once without changing other permission rules", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "pi-agy-permissions-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const path = join(dir, "config.json");
	const grants = { allow: ["command(git status)"], ask: ["mcp(example/write)"], deny: ["read_file(/private)"] };
	const config = { plugins: {}, userSettings: { other: true, globalPermissionGrants: grants } };
	writeFileSync(path, JSON.stringify(config), { mode: 0o600 });

	const run = () => spawnSync(process.execPath, [script, path], { encoding: "utf8" });
	const first = run();
	assert.equal(first.status, 0, first.stderr);
	const installed = readFileSync(path, "utf8");
	grants.allow.push("command(*)");
	assert.deepEqual(JSON.parse(installed), config);
	assert.equal(statSync(path).mode & 0o777, 0o600);
	const second = run();
	assert.equal(second.status, 0, second.stderr);
	assert.equal(readFileSync(path, "utf8"), installed);

	const invalid = '{"userSettings":{"globalPermissionGrants":{"allow":false}}}';
	writeFileSync(path, invalid);
	assert.notEqual(run().status, 0);
	assert.equal(readFileSync(path, "utf8"), invalid);
});
