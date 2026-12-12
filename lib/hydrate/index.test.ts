import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { hydrateAgentDir } from "./index.ts";

const repo = fileURLToPath(new URL("../..", import.meta.url));

function tempDir(t: TestContext): string {
	const dir = mkdtempSync(join(tmpdir(), "pi-hydrate-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

interface FakeRoot {
	readonly settings?: object;
	readonly files?: Record<string, string>;
}

function writeRoot(dir: string, { settings = {}, files = {} }: FakeRoot = {}): string {
	mkdirSync(join(dir, "config"), { recursive: true });
	writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "arul-pi-config", dependencies: { "pi-web-access": "1" } }));
	writeFileSync(join(dir, "config", "settings.json"), JSON.stringify(settings));
	for (const [name, content] of Object.entries(files)) {
		mkdirSync(join(dir, "config", name, ".."), { recursive: true });
		writeFileSync(join(dir, "config", name), content);
	}
	return dir;
}

test("first run creates settings and managed files, second run changes nothing", (t) => {
	const base = tempDir(t);
	const root = writeRoot(join(base, "root"), {
		settings: { defaultModel: "m", packages: ["git:github.com/arulagrawal/pstack"] },
		files: { "AGENTS.md": "# v1\n", "keybindings.json": "{}\n", "antigravity.json": "{}\n" },
	});
	const agentDir = join(base, "agent");

	const first = hydrateAgentDir({ agentDir, root });
	assert.equal(first.settingsUpdated, true);
	assert.deepEqual(first.files, { "AGENTS.md": "created", "keybindings.json": "created", "antigravity.json": "created" });
	const settings = JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8"));
	assert.deepEqual(settings.packages, [root, join(root, "node_modules/pi-web-access"), "git:github.com/arulagrawal/pstack"]);

	const second = hydrateAgentDir({ agentDir, root });
	assert.equal(second.settingsUpdated, false);
	assert.deepEqual(Object.values(second.files), ["unchanged", "unchanged", "unchanged"]);
});

test("a managed file in a subdirectory creates its directory", (t) => {
	const base = tempDir(t);
	const agentDir = join(base, "agent");
	const root = writeRoot(join(base, "root"), { files: { "extensions/subagent/config.json": "{\"inlineToolDisplay\":\"summary\"}\n" } });

	const first = hydrateAgentDir({ agentDir, root });

	assert.deepEqual(first.files, { "extensions/subagent/config.json": "created" });
	assert.match(readFileSync(join(agentDir, "extensions", "subagent", "config.json"), "utf8"), /summary/);
});

test("untouched managed files follow the template and edited ones are kept", (t) => {
	const base = tempDir(t);
	const agentDir = join(base, "agent");
	const v1 = writeRoot(join(base, "v1"), { files: { "AGENTS.md": "# v1\n", "keybindings.json": '{"v":1}\n' } });
	hydrateAgentDir({ agentDir, root: v1 });
	writeFileSync(join(agentDir, "AGENTS.md"), "# mine\n");

	const v2 = writeRoot(join(base, "v2"), { files: { "AGENTS.md": "# v2\n", "keybindings.json": '{"v":2}\n' } });
	const result = hydrateAgentDir({ agentDir, root: v2 });

	assert.deepEqual(result.files, { "AGENTS.md": "preserved-user-edit", "keybindings.json": "updated" });
	assert.equal(readFileSync(join(agentDir, "AGENTS.md"), "utf8"), "# mine\n");
	assert.equal(readFileSync(join(agentDir, "keybindings.json"), "utf8"), '{"v":2}\n');
	const settings = JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8"));
	assert.equal(settings.packages[0], v2);
});

test("a settings file that is not valid JSON is left untouched and reported", (t) => {
	const base = tempDir(t);
	const root = writeRoot(join(base, "root"));
	const agentDir = join(base, "agent");
	mkdirSync(agentDir);
	writeFileSync(join(agentDir, "settings.json"), "{ not valid json");

	const result = hydrateAgentDir({ agentDir, root });

	assert.equal(result.settingsUpdated, false);
	assert.match(result.settingsSkippedReason ?? "", /JSON/);
	assert.equal(readFileSync(join(agentDir, "settings.json"), "utf8"), "{ not valid json");
});

test("every agent profile in this repository installs and survives a user override", (t) => {
	const agentDir = join(tempDir(t), "agent");
	hydrateAgentDir({ agentDir, root: repo });

	const templates = join(repo, "config", "agents");
	const profiles = readdirSync(templates).filter((file) => file.endsWith(".md"));
	assert.deepEqual(readdirSync(join(agentDir, "agents")), profiles);

	const overridden = join(agentDir, "agents", profiles[0] ?? "");
	writeFileSync(overridden, "# My profile\n");
	hydrateAgentDir({ agentDir, root: repo });
	assert.equal(readFileSync(overridden, "utf8"), "# My profile\n");
});
