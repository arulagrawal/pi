import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type TestContext, test } from "node:test";

const script = fileURLToPath(new URL("../scripts/agy-install-bypass.mjs", import.meta.url));
const wrapperSource = fileURLToPath(new URL("../scripts/agy-bypass-permissions.sh", import.meta.url));

function sandbox(t: TestContext) {
	const dir = mkdtempSync(join(tmpdir(), "pi-agy-install-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const agentDir = join(dir, "agent");
	const binDir = join(dir, "bin");
	const configPath = join(agentDir, "antigravity.json");
	const wrapper = join(binDir, "agy-pi");
	const run = () =>
		spawnSync(process.execPath, [script, "--agent-dir", agentDir, "--bin-dir", binDir], { encoding: "utf8" });
	const writeConfig = (value: unknown) => {
		mkdirSync(dirname(configPath), { recursive: true });
		writeFileSync(configPath, typeof value === "string" ? value : JSON.stringify(value));
	};
	return { configPath, wrapper, run, writeConfig };
}

test("links the wrapper and records agyBin without dropping other settings", (t) => {
	const { configPath, wrapper, run, writeConfig } = sandbox(t);
	writeConfig({ agyExecutionMode: "accept-edits" });

	const result = run();
	assert.equal(result.status, 0, result.stderr);
	assert.deepEqual(JSON.parse(readFileSync(configPath, "utf8")), {
		agyExecutionMode: "accept-edits",
		agyBin: wrapper,
	});
	assert.ok(lstatSync(wrapper).isSymbolicLink());
	assert.equal(readlinkSync(wrapper), wrapperSource);
});

test("is idempotent", (t) => {
	const { configPath, run } = sandbox(t);
	assert.equal(run().status, 0);
	const installed = readFileSync(configPath, "utf8");
	assert.equal(run().status, 0);
	assert.equal(readFileSync(configPath, "utf8"), installed);
});

test("keeps a different agyBin", (t) => {
	const { configPath, run, writeConfig } = sandbox(t);
	writeConfig({ agyBin: "/opt/custom/agy" });

	const result = run();
	assert.equal(result.status, 0, result.stderr);
	assert.equal(JSON.parse(readFileSync(configPath, "utf8")).agyBin, "/opt/custom/agy");
	assert.match(result.stdout, /kept agyBin \/opt\/custom\/agy/);
});

test("creates a missing antigravity.json", (t) => {
	const { configPath, wrapper, run } = sandbox(t);
	const result = run();
	assert.equal(result.status, 0, result.stderr);
	assert.deepEqual(JSON.parse(readFileSync(configPath, "utf8")), { agyBin: wrapper });
});

test("leaves invalid JSON untouched", (t) => {
	const { configPath, run, writeConfig } = sandbox(t);
	writeConfig("{ not json");

	const result = run();
	assert.equal(result.status, 0, result.stderr);
	assert.equal(readFileSync(configPath, "utf8"), "{ not json");
	assert.match(result.stderr, /Kept .*antigravity\.json untouched/);
});