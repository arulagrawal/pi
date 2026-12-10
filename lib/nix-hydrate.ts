import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const MANAGED_CONFIG_FILES = [
	"AGENTS.md",
	"keybindings.json",
	"antigravity.json",
] as const;

export const NIX_MANAGED_STATE_FILE = ".nix-managed.json";

export interface NixManagedState {
	readonly managedFileHashes: Record<string, string>;
}

export interface MergeNixSettingsInput {
	readonly existing: Record<string, unknown>;
	readonly template: Record<string, unknown>;
	readonly storePackageDir: string;
	readonly storeNodeModulesDir: string;
	readonly bundledNpmNames: readonly string[];
	readonly isArulPiConfigDir: (dir: string) => boolean;
}

export interface HydrateAgentDirOptions {
	readonly agentDir: string;
	readonly configDir: string;
	readonly storePackageDir: string;
	readonly storeNodeModulesDir: string;
	readonly bundledNpmNames: readonly string[];
}

export type ManagedFileAction = "created" | "updated" | "unchanged" | "preserved-user-edit";

export interface HydrateAgentDirResult {
	readonly settingsUpdated: boolean;
	readonly settingsSkippedReason?: string;
	readonly files: Record<string, ManagedFileAction>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sha256(content: Buffer | string): string {
	return createHash("sha256").update(content).digest("hex");
}

function expandHome(rawPath: string, homeDir: string): string {
	if (rawPath === "~") return homeDir;
	if (rawPath.startsWith("~/")) return join(homeDir, rawPath.slice(2));
	return rawPath;
}

export function resolveTargetAgentDir(
	argv: readonly string[],
	env: Readonly<Record<string, string | undefined>>,
	homeDir: string,
): string {
	let cliAgentDir: string | undefined;

	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === "--") break;
		if (arg === "--agent-dir") {
			const next = argv[i + 1];
			if (next !== undefined) {
				cliAgentDir = next;
				i += 1;
			}
			continue;
		}
		if (arg !== undefined && arg.startsWith("--agent-dir=")) {
			cliAgentDir = arg.slice("--agent-dir=".length);
		}
	}

	const raw = cliAgentDir || env.PI_CODING_AGENT_DIR;
	if (raw && raw.trim().length > 0) {
		return expandHome(raw.trim(), homeDir);
	}
	return join(homeDir, ".pi", "agent");
}

export function shouldSkipHydration(argv: readonly string[]): boolean {
	for (const arg of argv) {
		if (arg === "--") break;
		if (arg === "--version" || arg === "-v" || arg === "--help" || arg === "-h") {
			return true;
		}
	}
	return false;
}

export const PI_CODING_AGENT_PKG = "@earendil-works/pi-coding-agent";

export function extractBundledNpmNames(runtimeManifest: unknown): string[] {
	if (!isRecord(runtimeManifest) || !isRecord(runtimeManifest.dependencies)) {
		return [];
	}
	const gitPackages = Array.isArray(runtimeManifest.bundledGitPackages)
		? runtimeManifest.bundledGitPackages.filter((name): name is string => typeof name === "string")
		: [];
	return [
		...Object.keys(runtimeManifest.dependencies).filter((name) => name !== PI_CODING_AGENT_PKG),
		...gitPackages,
	];
}

/** Returns the repo name of a `git:github.com/<owner>/<repo>` spec, ignoring any `@ref` suffix. */
export function extractGitPackageName(spec: string): string | undefined {
	const match = /^git:github\.com\/[^/]+\/([^/@]+?)(?:\.git)?(?:@.*)?$/.exec(spec.trim());
	return match?.[1];
}

export function extractNpmPackageName(spec: string): string | undefined {
	if (!spec.startsWith("npm:")) return undefined;
	const body = spec.slice("npm:".length).trim();
	if (body.length === 0) return undefined;

	if (body.startsWith("@")) {
		const slashIdx = body.indexOf("/");
		if (slashIdx === -1) return undefined;
		const versionAt = body.indexOf("@", slashIdx + 1);
		return versionAt === -1 ? body : body.slice(0, versionAt);
	}

	const versionAt = body.indexOf("@");
	return versionAt === -1 ? body : body.slice(0, versionAt);
}

function getPackageSource(entry: unknown): string | undefined {
	if (typeof entry === "string") return entry;
	if (isRecord(entry) && typeof entry.source === "string") return entry.source;
	return undefined;
}

function packageKey(entry: unknown): string {
	return typeof entry === "string" ? entry : JSON.stringify(entry);
}

export function isSupersededPackageEntry(
	entry: unknown,
	bundledNpmNames: ReadonlySet<string>,
	isArulPiConfigDir: (dir: string) => boolean,
): boolean {
	const source = getPackageSource(entry);
	if (!source) return false;

	const npmName = extractNpmPackageName(source) ?? extractGitPackageName(source);
	if (npmName && bundledNpmNames.has(npmName)) {
		return true;
	}

	if (source.startsWith("/nix/store/")) {
		if (/^\/nix\/store\/[^/]*arul-pi-config(?:\/|$)/.test(source)) {
			return true;
		}
		for (const name of bundledNpmNames) {
			if (source.endsWith(`/node_modules/${name}`)) {
				return true;
			}
		}
	}

	if (!source.startsWith("npm:") && !source.startsWith("git:") && isArulPiConfigDir(source)) {
		return true;
	}

	return false;
}

export function mergeNixSettings(input: MergeNixSettingsInput): Record<string, unknown> {
	const {
		existing,
		template,
		storePackageDir,
		storeNodeModulesDir,
		bundledNpmNames,
		isArulPiConfigDir,
	} = input;

	const bundledSet = new Set(bundledNpmNames);
	const templatePackages = Array.isArray(template.packages) ? template.packages : [];
	const existingPackages = Array.isArray(existing.packages) ? existing.packages : [];

	const resolvedTemplatePackages: unknown[] = [storePackageDir];
	const emittedBundled = new Set<string>();

	for (const entry of templatePackages) {
		const source = getPackageSource(entry);
		const npmName = source ? (extractNpmPackageName(source) ?? extractGitPackageName(source)) : undefined;
		if (npmName && bundledSet.has(npmName)) {
			emittedBundled.add(npmName);
			const storePath = join(storeNodeModulesDir, npmName);
			if (typeof entry === "string") {
				resolvedTemplatePackages.push(storePath);
			} else if (isRecord(entry)) {
				resolvedTemplatePackages.push({ ...entry, source: storePath });
			}
		} else {
			resolvedTemplatePackages.push(entry);
		}
	}

	for (const name of bundledNpmNames) {
		if (!emittedBundled.has(name)) {
			resolvedTemplatePackages.push(join(storeNodeModulesDir, name));
		}
	}

	const keptExistingPackages = existingPackages.filter(
		(entry) => !isSupersededPackageEntry(entry, bundledSet, isArulPiConfigDir),
	);

	const seen = new Set<string>();
	const mergedPackages: unknown[] = [];
	for (const entry of [...resolvedTemplatePackages, ...keptExistingPackages]) {
		const key = packageKey(entry);
		if (seen.has(key)) continue;
		seen.add(key);
		mergedPackages.push(entry);
	}

	const templateSkills = Array.isArray(template.skills)
		? template.skills.filter((s): s is string => typeof s === "string")
		: [];
	const existingSkills = Array.isArray(existing.skills)
		? existing.skills.filter((s): s is string => typeof s === "string")
		: [];
	const mergedSkills = [...new Set([...templateSkills, ...existingSkills])];

	return {
		...template,
		...existing,
		skills: mergedSkills,
		packages: mergedPackages,
	};
}

function defaultIsArulPiConfigDir(dir: string): boolean {
	try {
		const pkgPath = join(dir, "package.json");
		if (!existsSync(pkgPath)) return false;
		const parsed = JSON.parse(readFileSync(pkgPath, "utf8")) as unknown;
		return isRecord(parsed) && parsed.name === "arul-pi-config";
	} catch {
		return false;
	}
}

function readManagedState(statePath: string): NixManagedState {
	try {
		if (!existsSync(statePath)) return { managedFileHashes: {} };
		const parsed = JSON.parse(readFileSync(statePath, "utf8")) as unknown;
		if (isRecord(parsed) && isRecord(parsed.managedFileHashes)) {
			const hashes: Record<string, string> = {};
			for (const [k, v] of Object.entries(parsed.managedFileHashes)) {
				if (typeof v === "string") hashes[k] = v;
			}
			return { managedFileHashes: hashes };
		}
	} catch {
		// Treat unreadable marker as empty state so we never clobber user edits.
	}
	return { managedFileHashes: {} };
}

export function hydrateAgentDir(options: HydrateAgentDirOptions): HydrateAgentDirResult {
	const {
		agentDir,
		configDir,
		storePackageDir,
		storeNodeModulesDir,
		bundledNpmNames,
	} = options;

	mkdirSync(agentDir, { recursive: true });

	const templateSettingsPath = join(configDir, "settings.json");
	const targetSettingsPath = join(agentDir, "settings.json");
	const templateSettings = JSON.parse(readFileSync(templateSettingsPath, "utf8")) as Record<string, unknown>;

	let settingsUpdated = false;
	let settingsSkippedReason: string | undefined;

	let existingSettings: Record<string, unknown> | undefined = {};
	let existingSettingsRaw: string | undefined;

	if (existsSync(targetSettingsPath)) {
		existingSettingsRaw = readFileSync(targetSettingsPath, "utf8");
		try {
			const parsed = JSON.parse(existingSettingsRaw) as unknown;
			if (isRecord(parsed)) {
				existingSettings = parsed;
			} else {
				existingSettings = undefined;
				settingsSkippedReason = "existing settings.json is not a JSON object";
			}
		} catch (error) {
			existingSettings = undefined;
			settingsSkippedReason = `existing settings.json is invalid JSON: ${error instanceof Error ? error.message : String(error)}`;
		}
	}

	if (existingSettings !== undefined) {
		const merged = mergeNixSettings({
			existing: existingSettings,
			template: templateSettings,
			storePackageDir,
			storeNodeModulesDir,
			bundledNpmNames,
			isArulPiConfigDir: defaultIsArulPiConfigDir,
		});
		const nextRaw = `${JSON.stringify(merged, null, 2)}\n`;
		if (nextRaw !== existingSettingsRaw) {
			writeFileSync(targetSettingsPath, nextRaw, "utf8");
			settingsUpdated = true;
		}
	}

	const statePath = join(agentDir, NIX_MANAGED_STATE_FILE);
	const prevState = readManagedState(statePath);
	const nextHashes: Record<string, string> = { ...prevState.managedFileHashes };
	const fileActions: Record<string, ManagedFileAction> = {};
	let stateDirty = false;

	const profilesDir = join(configDir, "agents");
	const profiles = existsSync(profilesDir)
		? readdirSync(profilesDir, { withFileTypes: true })
			.filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
			.map((entry) => join("agents", entry.name))
		: [];
	if (profiles.length > 0) mkdirSync(join(agentDir, "agents"), { recursive: true });

	for (const fileName of [...MANAGED_CONFIG_FILES, ...profiles]) {
		const srcPath = join(configDir, fileName);
		if (!existsSync(srcPath)) continue;

		const srcContent = readFileSync(srcPath);
		const srcHash = sha256(srcContent);
		const dstPath = join(agentDir, fileName);

		if (!existsSync(dstPath)) {
			writeFileSync(dstPath, srcContent, { mode: 0o644 });
			nextHashes[fileName] = srcHash;
			stateDirty = true;
			fileActions[fileName] = "created";
			continue;
		}

		const dstHash = sha256(readFileSync(dstPath));
		if (dstHash === srcHash) {
			if (nextHashes[fileName] !== srcHash) {
				nextHashes[fileName] = srcHash;
				stateDirty = true;
			}
			fileActions[fileName] = "unchanged";
			continue;
		}

		if (prevState.managedFileHashes[fileName] === dstHash) {
			writeFileSync(dstPath, srcContent, { mode: 0o644 });
			nextHashes[fileName] = srcHash;
			stateDirty = true;
			fileActions[fileName] = "updated";
			continue;
		}

		fileActions[fileName] = "preserved-user-edit";
	}

	if (stateDirty) {
		writeFileSync(
			statePath,
			`${JSON.stringify({ managedFileHashes: nextHashes }, null, 2)}\n`,
			"utf8",
		);
	}

	return {
		settingsUpdated,
		...(settingsSkippedReason ? { settingsSkippedReason } : {}),
		files: fileActions,
	};
}
