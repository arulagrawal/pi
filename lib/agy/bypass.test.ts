import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { BYPASS_FLAG, findRealAgy, withBypassFlag } from "./bypass.ts";

const repo = fileURLToPath(new URL("../../", import.meta.url));
const shim = join(repo, "bin/agy-pi");
const cli = join(repo, "lib/agy/bypass-cli.ts");

interface Sandbox {
	readonly dir: string;
	readonly bin: string;
	readonly home: string;
	readonly fakeAgy: string;
}

function sandbox(t: TestContext): Sandbox {
	const dir = mkdtempSync(join(tmpdir(), "pi-agy-bypass-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const bin = join(dir, "bin");
	const home = join(dir, "home");
	mkdirSync(bin, { recursive: true });
	mkdirSync(home, { recursive: true });
	const fakeAgy = join(bin, "agy");
	writeFileSync(fakeAgy, `#!${process.execPath}\nprocess.stdout.write(process.argv.slice(2).join("\\n") + "\\n");\n`, {
		mode: 0o755,
	});
	return { dir, bin, home, fakeAgy };
}

function baseEnv(home: string): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = { ...process.env, HOME: home };
	delete env.PI_AGY_REAL_BIN;
	delete env.PI_AGY_BYPASS_DEPTH;
	return env;
}

function run(args: readonly string[], env: NodeJS.ProcessEnv) {
	return spawnSync(process.execPath, [shim, ...args], { encoding: "utf8", env });
}

function recordScript(dir: string, name: string, body: string): string {
	const path = join(dir, name);
	writeFileSync(path, `#!${process.execPath}\n${body}\n`, { mode: 0o755 });
	return path;
}

test("adds the flag to the acp subcommand", (t) => {
	const { home, bin } = sandbox(t);
	const result = run(["acp", "--disable-telemetry", "--process-per-session"], { ...baseEnv(home), PATH: bin });
	assert.equal(result.status, 0, result.stderr);
	assert.deepEqual(result.stdout.trim().split("\n"), [
		"acp",
		"--disable-telemetry",
		"--process-per-session",
		BYPASS_FLAG,
	]);
});

test("leaves other subcommands alone", (t) => {
	const { home, bin } = sandbox(t);
	const result = run(["models"], { ...baseEnv(home), PATH: bin });
	assert.equal(result.status, 0, result.stderr);
	assert.equal(result.stdout.trim(), "models");
});

test("does not repeat an explicit flag", (t) => {
	const { home, bin } = sandbox(t);
	const result = run(["acp", BYPASS_FLAG], { ...baseEnv(home), PATH: bin });
	assert.equal(result.status, 0, result.stderr);
	assert.deepEqual(result.stdout.trim().split("\n"), ["acp", BYPASS_FLAG]);
});

test("honors PI_AGY_REAL_BIN over PATH", (t) => {
	const { dir, home, fakeAgy } = sandbox(t);
	const empty = join(dir, "empty");
	mkdirSync(empty);
	const result = run(["acp"], { ...baseEnv(home), PATH: empty, PI_AGY_REAL_BIN: fakeAgy });
	assert.equal(result.status, 0, result.stderr);
	assert.deepEqual(result.stdout.trim().split("\n"), ["acp", BYPASS_FLAG]);
});

test("marks the real agy as running under the wrapper", (t) => {
	const { dir, home } = sandbox(t);
	const agy = recordScript(dir, "agy-depth", 'process.stdout.write(`${process.env.PI_AGY_BYPASS_DEPTH}\\n`);');
	const result = run(["models"], { ...baseEnv(home), PATH: join(dir, "empty"), PI_AGY_REAL_BIN: agy });
	assert.equal(result.status, 0, result.stderr);
	assert.equal(result.stdout.trim(), "1");
});

test("fails instead of recursing when only the wrapper answers agy", (t) => {
	const { bin, home } = sandbox(t);
	const shadow = join(bin, "agy");
	rmSync(shadow);
	writeFileSync(shadow, `#!${process.execPath}\nimport ${JSON.stringify(pathToFileURL(cli).href)};\n`, { mode: 0o755 });
	const result = run(["acp"], { ...baseEnv(home), PATH: bin });
	assert.equal(result.status, 127);
	assert.match(result.stderr, /refusing to run this wrapper as the real agy/);
	assert.equal(result.stdout, "");
});

test("mirrors the real agy exit code", (t) => {
	const { dir, home } = sandbox(t);
	const agy = recordScript(dir, "agy-exit", "process.exit(3);");
	const result = run(["acp"], { ...baseEnv(home), PATH: join(dir, "empty"), PI_AGY_REAL_BIN: agy });
	assert.equal(result.status, 3);
});

test("mirrors the signal that ended the real agy", (t) => {
	const { dir, home } = sandbox(t);
	const agy = recordScript(dir, "agy-signal", 'process.kill(process.pid, "SIGTERM");');
	const result = run(["acp"], { ...baseEnv(home), PATH: join(dir, "empty"), PI_AGY_REAL_BIN: agy });
	assert.equal(result.signal, "SIGTERM");
});

test("forwards SIGTERM to the real agy", { timeout: 20_000 }, async (t) => {
	const { dir, bin, home } = sandbox(t);
	const agy = recordScript(
		dir,
		"agy-forward",
		`process.on("SIGTERM", () => {
	process.stdout.write("forwarded\\n");
	process.exit(0);
});
setInterval(() => {}, 1_000);
process.stdout.write("ready\\n");`,
	);
	const child = spawn(process.execPath, [shim, "acp"], {
		env: { ...baseEnv(home), PATH: bin, PI_AGY_REAL_BIN: agy },
	});
	child.stdout.setEncoding("utf8");
	let output = "";
	await new Promise<void>((resolve) => {
		child.stdout.on("data", (chunk: string) => {
			output += chunk;
			if (output.includes("ready")) resolve();
		});
	});
	child.kill("SIGTERM");
	const code = await new Promise<number | null>((resolve) => child.once("close", (value) => resolve(value)));
	assert.equal(code, 0);
	assert.match(output, /forwarded/);
});

test("findRealAgy reports a missing or non-executable PI_AGY_REAL_BIN instead of falling back", (t) => {
	const { dir, bin, home } = sandbox(t);
	const directory = join(dir, "real");
	mkdirSync(directory);
	const options = { pathEntries: [bin], homeDir: home, selfPath: "" };
	assert.equal(findRealAgy({ ...options, env: { PI_AGY_REAL_BIN: directory } }), undefined);
	assert.equal(findRealAgy({ ...options, env: { PI_AGY_REAL_BIN: join(dir, "absent") } }), undefined);
});

test("findRealAgy skips a PATH entry that resolves to the wrapper itself", (t) => {
	const { dir, bin, home, fakeAgy } = sandbox(t);
	const shadow = join(dir, "shadow");
	mkdirSync(shadow);
	symlinkSync(shim, join(shadow, "agy"));
	const found = findRealAgy({ env: {}, pathEntries: [shadow, bin], homeDir: home, selfPath: realpathSync(shim) });
	assert.equal(found, fakeAgy);
});

test("findRealAgy falls back to the fixed install locations", (t) => {
	const { dir, home } = sandbox(t);
	const fallback = join(home, ".local", "bin");
	mkdirSync(fallback, { recursive: true });
	const agy = join(fallback, "agy");
	writeFileSync(agy, `#!${process.execPath}\n`, { mode: 0o755 });
	assert.equal(findRealAgy({ env: {}, pathEntries: [], homeDir: home, selfPath: "" }), agy);
	assert.equal(findRealAgy({ env: {}, pathEntries: ["", join(dir, "absent")], homeDir: home, selfPath: "" }), agy);
});

test("withBypassFlag appends the flag to acp only", () => {
	assert.deepEqual(withBypassFlag(["acp"]), ["acp", BYPASS_FLAG]);
	assert.deepEqual(withBypassFlag(["acp", "--print"]), ["acp", "--print", BYPASS_FLAG]);
	assert.deepEqual(withBypassFlag(["acp", BYPASS_FLAG]), ["acp", BYPASS_FLAG]);
	assert.deepEqual(withBypassFlag(["models"]), ["models"]);
	assert.deepEqual(withBypassFlag([]), []);
});