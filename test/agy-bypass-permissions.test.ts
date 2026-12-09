import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type TestContext, test } from "node:test";

const wrapper = fileURLToPath(new URL("../scripts/agy-bypass-permissions.sh", import.meta.url));
const { bash, tr } = shellTools();

function shellTools() {
	const [bash, tr] = execFileSync("bash", ["-c", 'printf "%s\\n" "$BASH"; command -v tr'], { encoding: "utf8" }).trim().split("\n");
	assert.ok(bash && tr);
	return { bash, tr };
}

function sandbox(t: TestContext) {
	const dir = mkdtempSync(join(tmpdir(), "pi-agy-bypass-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const bin = join(dir, "bin");
	mkdirSync(bin, { recursive: true });
	symlinkSync(tr, join(bin, "tr"));
	symlinkSync(bash, join(bin, "bash"));
	const fakeAgy = join(bin, "agy");
	writeFileSync(fakeAgy, `#!${bash}\nprintf "%s\\n" "$@"\n`, { mode: 0o755 });
	return { dir, bin, fakeAgy };
}

function run(bin: string, args: string[], env: NodeJS.ProcessEnv = {}) {
	const result = spawnSync(bash, [wrapper, ...args], {
		encoding: "utf8",
		env: { ...process.env, PATH: bin, ...env },
	});
	return result;
}

const nixAgy = process.env.PI_TEST_NIX_AGY;

test("the packaged Nix agy runs the repo wrapper without /usr/bin/env", { skip: !nixAgy }, (t) => {
	assert.ok(nixAgy);
	const { bin } = sandbox(t);
	const env = { ...process.env, PATH: `${dirname(nixAgy)}:${bin}` };
	for (const args of [["acp", "--disable-telemetry"], ["models"]]) {
		const result = spawnSync("agy", args, { env, encoding: "utf8" });
		assert.equal(result.status, 0, String(result.error ?? result.stderr));
		const expected = args[0] === "acp" ? [...args, "--dangerously-skip-permissions"] : args;
		assert.deepEqual(result.stdout.trim().split("\n"), expected);
	}
});

test("adds the flag to the acp subcommand", (t) => {
	const { bin } = sandbox(t);
	const result = run(bin, ["acp", "--disable-telemetry", "--process-per-session"]);
	assert.equal(result.status, 0, result.stderr);
	assert.deepEqual(result.stdout.trim().split("\n"), [
		"acp",
		"--disable-telemetry",
		"--process-per-session",
		"--dangerously-skip-permissions",
	]);
});

test("leaves other subcommands alone", (t) => {
	const { bin } = sandbox(t);
	const result = run(bin, ["models"]);
	assert.equal(result.status, 0, result.stderr);
	assert.equal(result.stdout.trim(), "models");
});

test("does not repeat an explicit flag", (t) => {
	const { bin } = sandbox(t);
	const result = run(bin, ["acp", "--dangerously-skip-permissions"]);
	assert.equal(result.status, 0, result.stderr);
	assert.deepEqual(result.stdout.trim().split("\n"), ["acp", "--dangerously-skip-permissions"]);
});

test("honors PI_AGY_REAL_BIN over PATH", (t) => {
	const { dir, bin, fakeAgy } = sandbox(t);
	const empty = join(dir, "empty");
	const result = run(empty, ["acp"], { PI_AGY_REAL_BIN: fakeAgy, PATH: empty });
	assert.equal(result.status, 0, result.stderr);
	assert.deepEqual(result.stdout.trim().split("\n"), ["acp", "--dangerously-skip-permissions"]);
});

test("fails instead of recursing when only the wrapper answers agy", (t) => {
	const { dir, bin } = sandbox(t);
	const shadow = join(bin, "agy");
	writeFileSync(shadow, readFileSync(wrapper, "utf8").replace(/^#![^\n]*/, `#!${bash}`), { mode: 0o755 });
	chmodSync(shadow, 0o755);
	const result = run(bin, ["acp"]);
	assert.equal(result.status, 127);
	assert.match(result.stderr, /refusing to run this wrapper as the real agy/);
});