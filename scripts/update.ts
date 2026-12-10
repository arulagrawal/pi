#!/usr/bin/env node
// Moves every dependency to its latest release, then refreshes the lockfile and the flake.
// One command keeps package.json, package-lock.json, and flake.lock in lockstep:
// the flake reads versions and integrity hashes from package-lock.json, so nothing else is edited.
// Git packages in config/settings.json (pstack) are pinned to the current remote HEAD.
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

type DependencyTable = Record<string, string>;

export interface Manifest {
	dependencies?: DependencyTable;
	devDependencies?: DependencyTable;
	[key: string]: unknown;
}

export interface Bump {
	readonly name: string;
	readonly from: string;
	readonly to: string;
}

const TABLES = ["dependencies", "devDependencies"] as const;

/** Keep the style of the existing range: exact pins stay exact, carets stay carets. */
export function bumpRange(current: string, latest: string): string {
	return current.startsWith("^") ? `^${latest}` : latest;
}

/** Returns the manifest with every dependency moved to `latest[name]`, and the list of changes. */
export function bumpManifest(
	manifest: Manifest,
	latest: Readonly<Record<string, string>>,
): { readonly manifest: Manifest; readonly bumps: readonly Bump[] } {
	const bumps: Bump[] = [];
	const next: Manifest = { ...manifest };
	for (const table of TABLES) {
		const current = manifest[table];
		if (!current) continue;
		const updated: DependencyTable = {};
		for (const [name, range] of Object.entries(current)) {
			const version = latest[name];
			const target = version === undefined ? range : bumpRange(range, version);
			if (target !== range) bumps.push({ name, from: range, to: target });
			updated[name] = target;
		}
		next[table] = updated;
	}
	return { manifest: next, bumps };
}

const GIT_SPEC = /^git:(github\.com\/[^/@]+\/[^/@]+?)(?:@[^/]*)?$/;

/** Repository path (`github.com/owner/repo`) of a `git:` package spec, if it is one. */
export function gitSpecRepository(spec: string): string | undefined {
	return GIT_SPEC.exec(spec)?.[1];
}

/** Pins every `git:` package in the settings template to the commit in `heads[repository]`. */
export function pinGitPackages(
	packages: readonly unknown[],
	heads: Readonly<Record<string, string>>,
): unknown[] {
	return packages.map((entry) => {
		if (typeof entry !== "string") return entry;
		const repository = gitSpecRepository(entry);
		const head = repository === undefined ? undefined : heads[repository];
		return head === undefined ? entry : `git:${repository}@${head}`;
	});
}

function remoteHead(repository: string): string {
	const output = execFileSync("git", ["ls-remote", `https://${repository}.git`, "HEAD"], { encoding: "utf8" });
	const sha = output.split(/\s/)[0] ?? "";
	if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`Could not resolve HEAD of ${repository}`);
	return sha;
}

function pinTemplatePackages(templatePath: string): void {
	const template = JSON.parse(readFileSync(templatePath, "utf8")) as { packages?: unknown[] };
	if (!template.packages) return;
	const repositories = template.packages.flatMap((entry) =>
		typeof entry === "string" ? (gitSpecRepository(entry) ?? []) : [],
	);
	const heads = Object.fromEntries(repositories.map((repository) => [repository, remoteHead(repository)]));
	const pinned = pinGitPackages(template.packages, heads);
	template.packages.forEach((entry, index) => {
		if (entry !== pinned[index]) console.log(`${String(entry)} -> ${String(pinned[index])}`);
	});
	writeFileSync(templatePath, `${JSON.stringify({ ...template, packages: pinned }, null, 2)}\n`);
}

function latestVersion(name: string): string {
	return execFileSync("npm", ["view", name, "version"], { encoding: "utf8" }).trim();
}

function run(command: string, args: readonly string[], cwd: string): void {
	const result = spawnSync(command, args, { cwd, stdio: "inherit" });
	if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} failed (${result.status ?? result.signal})`);
}

function hasNix(): boolean {
	return spawnSync("nix", ["--version"], { stdio: "ignore" }).status === 0;
}

function main(): void {
	const root = join(dirname(fileURLToPath(import.meta.url)), "..");
	const manifestPath = join(root, "package.json");
	const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Manifest;

	const names = TABLES.flatMap((table) => Object.keys(manifest[table] ?? {}));
	const latest = Object.fromEntries(names.map((name) => [name, latestVersion(name)]));
	const { manifest: next, bumps } = bumpManifest(manifest, latest);

	for (const { name, from, to } of bumps) console.log(`${name}: ${from} -> ${to}`);
	if (bumps.length === 0) console.log("Dependencies are already current.");
	writeFileSync(manifestPath, `${JSON.stringify(next, null, 2)}\n`);
	pinTemplatePackages(join(root, "config", "settings.json"));

	// `npm install` reruns the postinstall patches, so a Pi release that moves a patch target fails here.
	run("npm", ["install", "--no-audit", "--no-fund"], root);
	if (hasNix()) {
		run("nix", ["flake", "update"], root);
	} else {
		console.warn("nix is not installed: flake.lock was not refreshed. Run `nix flake update` where nix is available.");
	}
	run("npm", ["run", "check"], root);
	if (hasNix()) run("nix", ["flake", "check", "-L"], root);

	console.log("Updated. Review with: git diff -- package.json package-lock.json flake.lock");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
