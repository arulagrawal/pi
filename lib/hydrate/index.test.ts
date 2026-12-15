import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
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
	readonly dependencies?: Record<string, string>;
}

function writeRoot(dir: string, { settings = {}, files = {}, dependencies = {} }: FakeRoot = {}): string {
	mkdirSync(join(dir, "config"), { recursive: true });
	writeFileSync(
		join(dir, "package.json"),
		JSON.stringify({ name: "arul-pi-config", dependencies: { "pi-web-access": "1", ...dependencies } }),
	);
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
	assert.equal(existsSync(join(agentDir, "auth.json")), false);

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

test("web-search.json preserves a legacy pi-web-access config instead of shadowing it", (t) => {
	const base = tempDir(t);
	const home = join(base, "home");
	const legacyDir = join(home, ".pi");
	mkdirSync(legacyDir, { recursive: true });
	const legacyPath = join(legacyDir, "web-search.json");
	const legacyText = JSON.stringify({ openaiApiKey: "user-key" });
	writeFileSync(legacyPath, legacyText);
	const agentDir = join(legacyDir, "agent");
	const root = writeRoot(join(base, "root"), { files: { "web-search.json": '{"toolActivation":"eager"}\n' } });

	const result = hydrateAgentDir({ agentDir, root, home, env: {} });

	assert.equal(result.files["web-search.json"], "preserved-user-edit");
	assert.equal(readFileSync(legacyPath, "utf8"), legacyText);
	assert.equal(existsSync(join(agentDir, "web-search.json")), false);
});

test("web-search.json is created at pi-web-access's XDG config path", (t) => {
	const base = tempDir(t);
	const home = join(base, "home");
	const xdg = join(base, "xdg");
	const agentDir = join(home, ".pi", "agent");
	const root = writeRoot(join(base, "root"), { files: { "web-search.json": '{"toolActivation":"eager"}\n' } });

	const result = hydrateAgentDir({ agentDir, root, home, env: { XDG_CONFIG_HOME: xdg } });

	assert.equal(result.files["web-search.json"], "created");
	assert.deepEqual(JSON.parse(readFileSync(join(xdg, "pi", "web-search.json"), "utf8")), { toolActivation: "eager" });
	assert.equal(existsSync(join(agentDir, "web-search.json")), false);
});

test("web-search.json preserves an existing XDG config", (t) => {
	const base = tempDir(t);
	const home = join(base, "home");
	const xdg = join(base, "xdg");
	const xdgDir = join(xdg, "pi");
	mkdirSync(xdgDir, { recursive: true });
	const xdgPath = join(xdgDir, "web-search.json");
	const xdgText = JSON.stringify({ openaiApiKey: "xdg-key" });
	writeFileSync(xdgPath, xdgText);
	const agentDir = join(home, ".pi", "agent");
	const root = writeRoot(join(base, "root"), { files: { "web-search.json": '{"toolActivation":"eager"}\n' } });

	const result = hydrateAgentDir({ agentDir, root, home, env: { XDG_CONFIG_HOME: xdg } });

	assert.equal(result.files["web-search.json"], "preserved-user-edit");
	assert.equal(readFileSync(xdgPath, "utf8"), xdgText);
	assert.equal(existsSync(join(agentDir, "web-search.json")), false);
});

test("an explicit agent dir keeps its own web-search.json regardless of XDG or legacy configs", (t) => {
	const base = tempDir(t);
	const home = join(base, "home");
	const xdg = join(base, "xdg");
	mkdirSync(join(home, ".pi"), { recursive: true });
	writeFileSync(join(home, ".pi", "web-search.json"), JSON.stringify({ openaiApiKey: "legacy" }));
	mkdirSync(join(xdg, "pi"), { recursive: true });
	writeFileSync(join(xdg, "pi", "web-search.json"), JSON.stringify({ openaiApiKey: "xdg" }));
	const agentDir = join(base, "custom-agent");
	const root = writeRoot(join(base, "root"), { files: { "web-search.json": '{"toolActivation":"eager"}\n' } });

	const result = hydrateAgentDir({ agentDir, root, home, env: { XDG_CONFIG_HOME: xdg } });

	assert.equal(result.files["web-search.json"], "created");
	assert.equal(readFileSync(join(agentDir, "web-search.json"), "utf8"), '{"toolActivation":"eager"}\n');
});

test("hydrating claude-bridge stores its entrypoint tag in auth.json", (t) => {
	const base = tempDir(t);
	const agentDir = join(base, "agent");
	const root = writeRoot(join(base, "root"), { dependencies: { "pi-claude-bridge": "1" } });

	hydrateAgentDir({ agentDir, root });

	const authPath = join(agentDir, "auth.json");
	assert.equal(statSync(authPath).mode & 0o777, 0o600);
	assert.deepEqual(JSON.parse(readFileSync(authPath, "utf8")), {
		"claude-bridge": {
			type: "api_key",
			key: "not-used",
			env: { CLAUDE_CODE_ENTRYPOINT: "pi-claude-bridge" },
		},
	});
});

test("hydrating auth.json keeps other credentials and a user entrypoint", (t) => {
	const base = tempDir(t);
	const agentDir = join(base, "agent");
	mkdirSync(agentDir, { recursive: true });
	const authPath = join(agentDir, "auth.json");
	const original = JSON.stringify({
		"openai-codex": { type: "api_key", key: "codex-key" },
		"claude-bridge": {
			type: "api_key",
			key: "not-used",
			env: { CLAUDE_CODE_ENTRYPOINT: "custom", HTTPS_PROXY: "http://proxy" },
		},
	}, null, 2) + "\n";
	writeFileSync(authPath, original);
	const root = writeRoot(join(base, "root"), { dependencies: { "pi-claude-bridge": "1" } });

	const result = hydrateAgentDir({ agentDir, root });

	assert.equal(result.authUpdated, false);
	assert.equal(readFileSync(authPath, "utf8"), original);
});

test("hydrating auth.json adds the entrypoint next to an existing claude-bridge env", (t) => {
	const base = tempDir(t);
	const agentDir = join(base, "agent");
	mkdirSync(agentDir, { recursive: true });
	const authPath = join(agentDir, "auth.json");
	writeFileSync(authPath, JSON.stringify({
		"openai-codex": { type: "api_key", key: "codex-key" },
		"claude-bridge": { type: "api_key", key: "custom-key", env: { HTTPS_PROXY: "http://proxy" } },
	}));
	const root = writeRoot(join(base, "root"), { dependencies: { "pi-claude-bridge": "1" } });

	const result = hydrateAgentDir({ agentDir, root });
	const auth = JSON.parse(readFileSync(authPath, "utf8"));

	assert.equal(result.authUpdated, true);
	assert.deepEqual(auth["openai-codex"], { type: "api_key", key: "codex-key" });
	assert.deepEqual(auth["claude-bridge"], {
		type: "api_key",
		key: "custom-key",
		env: { HTTPS_PROXY: "http://proxy", CLAUDE_CODE_ENTRYPOINT: "pi-claude-bridge" },
	});
});

test("a malformed auth.json is left untouched and reported", (t) => {
	const base = tempDir(t);
	const agentDir = join(base, "agent");
	mkdirSync(agentDir, { recursive: true });
	const authPath = join(agentDir, "auth.json");
	writeFileSync(authPath, "{ not valid json");
	const root = writeRoot(join(base, "root"), { dependencies: { "pi-claude-bridge": "1" } });

	const result = hydrateAgentDir({ agentDir, root });

	assert.equal(result.authUpdated, false);
	assert.match(result.authSkippedReason ?? "", /auth\.json/);
	assert.equal(readFileSync(authPath, "utf8"), "{ not valid json");
});

test("hydrating auth.json respects an explicit shell entrypoint outside Claude Code", (t) => {
	const base = tempDir(t);
	const agentDir = join(base, "agent");
	const root = writeRoot(join(base, "root"), { dependencies: { "pi-claude-bridge": "1" } });

	hydrateAgentDir({ agentDir, root, env: { CLAUDE_CODE_ENTRYPOINT: "custom-shell" } });

	const auth = JSON.parse(readFileSync(join(agentDir, "auth.json"), "utf8"));
	assert.equal(auth["claude-bridge"].env.CLAUDE_CODE_ENTRYPOINT, "custom-shell");
});

test("hydrating auth.json still tags bridge traffic when Pi runs inside Claude Code", (t) => {
	const base = tempDir(t);
	const agentDir = join(base, "agent");
	const root = writeRoot(join(base, "root"), { dependencies: { "pi-claude-bridge": "1" } });

	hydrateAgentDir({
		agentDir,
		root,
		env: { CLAUDECODE: "1", CLAUDE_CODE_ENTRYPOINT: "sdk-ts" },
	});

	const auth = JSON.parse(readFileSync(join(agentDir, "auth.json"), "utf8"));
	assert.equal(auth["claude-bridge"].env.CLAUDE_CODE_ENTRYPOINT, "pi-claude-bridge");
});
