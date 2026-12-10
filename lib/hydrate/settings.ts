import { readFileSync } from "node:fs";
import { join } from "node:path";

export type JsonObject = Record<string, unknown>;

export function isJsonObject(value: unknown): value is JsonObject {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The package name this config ships under. Other checkouts of it are superseded by the active one. */
export const CONFIG_PACKAGE_NAME = "arul-pi-config";

/** Packages that used to be installed separately and now live inside this repository. */
export const RETIRED_PACKAGES: readonly string[] = ["pi-cpa"];

/** Skill paths that a package now provides itself. Keeping them would load every skill twice. */
export const RETIRED_SKILL_PATHS: readonly string[] = ["git/github.com/arulagrawal/pstack/pi/skills"];

export interface MergeSettingsInput {
	readonly existing: JsonObject;
	readonly template: JsonObject;
	/** Absolute path of the active config package. It is listed first in `packages`. */
	readonly root: string;
	/** Dependency names that ship inside `<root>/node_modules` as Pi packages. */
	readonly bundled: readonly string[];
	/** Whether a local path is another checkout of this config package. */
	readonly isConfigRoot: (dir: string) => boolean;
}

/** Dependencies of the config manifest are the Pi packages it bundles. */
export function bundledPackageNames(manifest: unknown): string[] {
	if (!isJsonObject(manifest) || !isJsonObject(manifest.dependencies)) return [];
	return Object.keys(manifest.dependencies);
}

/** Package name of a `npm:<name>[@version]` spec. */
export function npmPackageName(spec: string): string | undefined {
	if (!spec.startsWith("npm:")) return undefined;
	const body = spec.slice("npm:".length).trim();
	const versionAt = body.indexOf("@", body.startsWith("@") ? 1 : 0);
	const name = versionAt === -1 ? body : body.slice(0, versionAt);
	return name.length > 0 ? name : undefined;
}

/** Repository name of a `git:github.com/<owner>/<repo>[@ref]` spec. */
export function gitPackageName(spec: string): string | undefined {
	return /^git:github\.com\/[^/]+\/([^/@]+?)(?:\.git)?(?:@.*)?$/.exec(spec.trim())?.[1];
}

function packageSource(entry: unknown): string | undefined {
	if (typeof entry === "string") return entry;
	if (isJsonObject(entry) && typeof entry.source === "string") return entry.source;
	return undefined;
}

function entryKey(entry: unknown): string {
	return typeof entry === "string" ? entry : JSON.stringify(entry);
}

function isSuperseded(entry: unknown, names: ReadonlySet<string>, isConfigRoot: (dir: string) => boolean): boolean {
	const source = packageSource(entry);
	if (!source) return false;

	const name = npmPackageName(source) ?? gitPackageName(source);
	if (name !== undefined && names.has(name)) return true;
	if (source.startsWith("npm:") || source.startsWith("git:")) return false;

	if (/^\/nix\/store\/[^/]*arul-pi-config(?:\/|$)/.test(source)) return true;
	for (const bundled of names) {
		if (source.endsWith(`/node_modules/${bundled}`)) return true;
	}
	return isConfigRoot(source);
}

export function readsAsConfigRoot(dir: string): boolean {
	try {
		const manifest: unknown = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
		return isJsonObject(manifest) && manifest.name === CONFIG_PACKAGE_NAME;
	} catch {
		return false;
	}
}

function stringList(value: unknown): string[] {
	return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function packageName(entry: unknown): string | undefined {
	const source = packageSource(entry);
	return source === undefined ? undefined : (npmPackageName(source) ?? gitPackageName(source));
}

/**
 * Template values are defaults: whatever the user already set wins. `packages` and
 * `skills` are unions, with this config's own packages first. A package the template
 * lists, or bundles, replaces any older copy the user has (another pin, a moved checkout,
 * a previous Nix store path), because the template owns its versions.
 */
export function mergeSettings(input: MergeSettingsInput): JsonObject {
	const { existing, template, root, bundled, isConfigRoot } = input;
	const templatePackages = Array.isArray(template.packages) ? template.packages : [];
	const listed = templatePackages.flatMap((entry) => packageName(entry) ?? []);
	const superseded = new Set([...bundled, ...RETIRED_PACKAGES, ...listed]);

	const own: unknown[] = [root, ...bundled.map((name) => join(root, "node_modules", name))];
	const existingPackages = Array.isArray(existing.packages) ? existing.packages : [];
	const kept = existingPackages.filter((entry) => !isSuperseded(entry, superseded, isConfigRoot));

	const seen = new Set<string>();
	const packages = [...own, ...templatePackages, ...kept].filter((entry) => {
		const key = entryKey(entry);
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	});

	return {
		...template,
		...existing,
		skills: [...new Set([...stringList(template.skills), ...stringList(existing.skills)])].filter(
			(path) => !RETIRED_SKILL_PATHS.includes(path),
		),
		packages,
	};
}
