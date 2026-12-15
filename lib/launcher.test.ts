import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { launchEnvironment, resolveAgentDir, shouldSkipHydration } from "./launcher.ts";

test("--agent-dir wins over PI_CODING_AGENT_DIR, which wins over the default", () => {
	const home = "/home/tester";
	assert.equal(resolveAgentDir([], {}, home), "/home/tester/.pi/agent");
	assert.equal(resolveAgentDir([], { PI_CODING_AGENT_DIR: "~/custom-agent" }, home), "/home/tester/custom-agent");
	assert.equal(
		resolveAgentDir(["--agent-dir", "/tmp/a", "--agent-dir=~/b"], { PI_CODING_AGENT_DIR: "/ignored" }, home),
		"/home/tester/b",
	);
	assert.equal(resolveAgentDir(["--", "--agent-dir", "/after-separator"], {}, home), "/home/tester/.pi/agent");
});

test("version and help skip hydration, other commands do not", () => {
	for (const argv of [["--version"], ["-v"], ["install", "--help"]]) assert.equal(shouldSkipHydration(argv), true);
	for (const argv of [["--", "--version"], ["list"], ["--list-models"], []]) assert.equal(shouldSkipHydration(argv), false);
});

test("the launcher puts its bin on PATH and defaults agy to the wrapper", () => {
	const env = launchEnvironment("/opt/cfg", "/nonexistent-agent-dir", { PATH: "/usr/bin" });
	assert.equal(env.PATH, `/opt/cfg/bin${delimiter}/usr/bin`);
	assert.equal(env.PI_AGY_BIN, "/opt/cfg/bin/agy-pi");
});

test("Claude Code gets 1h prompt caching unless the user already chose a TTL", () => {
	assert.equal(launchEnvironment("/opt/cfg", "/nonexistent", {}).ENABLE_PROMPT_CACHING_1H, "1");
	assert.equal(launchEnvironment("/opt/cfg", "/nonexistent", { ENABLE_PROMPT_CACHING_1H: "0" }).ENABLE_PROMPT_CACHING_1H, "0");
	assert.equal(launchEnvironment("/opt/cfg", "/nonexistent", { FORCE_PROMPT_CACHING_5M: "1" }).ENABLE_PROMPT_CACHING_1H, undefined);
});

test("Claude Code keeps the bridge entrypoint tag unless the user set one", () => {
	assert.equal(launchEnvironment("/opt/cfg", "/nonexistent", {}).CLAUDE_CODE_ENTRYPOINT, "pi-claude-bridge");
	assert.equal(
		launchEnvironment("/opt/cfg", "/nonexistent", { CLAUDE_CODE_ENTRYPOINT: "custom" }).CLAUDE_CODE_ENTRYPOINT,
		"custom",
	);
});

test("an explicit PI_AGY_BIN or an existing configured agyBin is never replaced, a stale one is", () => {
	assert.equal(launchEnvironment("/opt/cfg", "/nonexistent", { PI_AGY_BIN: "/mine/agy" }).PI_AGY_BIN, "/mine/agy");

	const agentDir = mkdtempSync(join(tmpdir(), "pi-launcher-"));
	try {
		const custom = join(agentDir, "custom-agy");
		writeFileSync(custom, "");
		writeFileSync(join(agentDir, "antigravity.json"), JSON.stringify({ agyBin: custom }));
		assert.equal(launchEnvironment("/opt/cfg", agentDir, {}).PI_AGY_BIN, undefined);

		writeFileSync(join(agentDir, "antigravity.json"), JSON.stringify({ agyBin: join(agentDir, "gone") }));
		assert.equal(launchEnvironment("/opt/cfg", agentDir, {}).PI_AGY_BIN, "/opt/cfg/bin/agy-pi");
	} finally {
		rmSync(agentDir, { recursive: true, force: true });
	}
});
