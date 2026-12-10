import assert from "node:assert/strict";
import { test } from "node:test";
import { bundledPackageNames, gitPackageName, mergeSettings, npmPackageName } from "./settings.ts";

test("npmPackageName reads scoped, unscoped, and versioned specs", () => {
	assert.equal(npmPackageName("npm:pi-web-access"), "pi-web-access");
	assert.equal(npmPackageName("npm:pi-web-access@0.48.0"), "pi-web-access");
	assert.equal(npmPackageName("npm:@narumitw/pi-plan-mode"), "@narumitw/pi-plan-mode");
	assert.equal(npmPackageName("npm:@narumitw/pi-plan-mode@0.65.0"), "@narumitw/pi-plan-mode");
	assert.equal(npmPackageName("git:github.com/arulagrawal/pstack"), undefined);
	assert.equal(npmPackageName("/nix/store/abc-pi"), undefined);
});

test("gitPackageName reads the repository from GitHub specs", () => {
	assert.equal(gitPackageName("git:github.com/arulagrawal/pstack"), "pstack");
	assert.equal(gitPackageName("git:github.com/arulagrawal/pstack@v1"), "pstack");
	assert.equal(gitPackageName("git:github.com/arulagrawal/pstack.git"), "pstack");
	assert.equal(gitPackageName("npm:pstack"), undefined);
});

test("bundledPackageNames lists dependencies only", () => {
	const manifest = { dependencies: { a: "1", "@s/b": "2" }, devDependencies: { c: "3" } };
	assert.deepEqual(bundledPackageNames(manifest), ["a", "@s/b"]);
	assert.deepEqual(bundledPackageNames({}), []);
	assert.deepEqual(bundledPackageNames(null), []);
});

const ROOT = "/nix/store/new-arul-pi-config";
const BUNDLED = ["pi-web-access", "@narumitw/pi-plan-mode"];

test("merge keeps user settings and custom packages and replaces stale copies of bundled ones", () => {
	const merged = mergeSettings({
		template: {
			defaultProvider: "claude-bridge",
			defaultModel: "claude-sonnet-5-5",
			skills: ["pstack/skills"],
			packages: ["git:github.com/arulagrawal/pstack"],
		},
		existing: {
			defaultProvider: "openai-codex",
			skills: ["custom/skills"],
			packages: [
				"/home/arul/repos/pi",
				"/nix/store/old-arul-pi-config",
				"/nix/store/old-runtime/lib/node_modules/pi-web-access",
				"npm:pi-web-access@0.40.0",
				"git:github.com/arulagrawal/pi-cpa",
				"npm:user-plugin",
				{ source: "npm:user-filtered", extensions: [] },
			],
		},
		root: ROOT,
		bundled: BUNDLED,
		isConfigRoot: (dir) => dir === "/home/arul/repos/pi",
	});

	assert.equal(merged.defaultProvider, "openai-codex");
	assert.equal(merged.defaultModel, "claude-sonnet-5-5");
	assert.deepEqual(merged.skills, ["pstack/skills", "custom/skills"]);
	assert.deepEqual(merged.packages, [
		ROOT,
		`${ROOT}/node_modules/pi-web-access`,
		`${ROOT}/node_modules/@narumitw/pi-plan-mode`,
		"git:github.com/arulagrawal/pstack",
		"npm:user-plugin",
		{ source: "npm:user-filtered", extensions: [] },
	]);
});

test("merge does not list a package twice", () => {
	const merged = mergeSettings({
		template: { packages: ["git:github.com/arulagrawal/pstack"] },
		existing: { packages: ["git:github.com/arulagrawal/pstack"] },
		root: ROOT,
		bundled: [],
		isConfigRoot: () => false,
	});
	assert.deepEqual(merged.packages, [ROOT, "git:github.com/arulagrawal/pstack"]);
});

test("a package the template pins replaces the user's older pin of it", () => {
	const merged = mergeSettings({
		template: { packages: ["git:github.com/arulagrawal/pstack@abc123"] },
		existing: { packages: ["git:github.com/arulagrawal/pstack", "git:github.com/arulagrawal/pstack@old", "npm:other"] },
		root: ROOT,
		bundled: [],
		isConfigRoot: () => false,
	});
	assert.deepEqual(merged.packages, [ROOT, "git:github.com/arulagrawal/pstack@abc123", "npm:other"]);
});

test("a skills path that a package now provides is dropped from existing settings", () => {
	const merged = mergeSettings({
		template: { packages: ["git:github.com/arulagrawal/pstack@abc123"] },
		existing: { skills: ["git/github.com/arulagrawal/pstack/pi/skills", "my/skills"] },
		root: ROOT,
		bundled: [],
		isConfigRoot: () => false,
	});
	assert.deepEqual(merged.skills, ["my/skills"]);
});
