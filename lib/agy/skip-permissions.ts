import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

export const TOOL_PERMISSION_MODE = "always-proceed";
export const GEMINI_DIR_ENV = "PI_AGY_GEMINI_DIR";
export const DEFAULT_SETTINGS_PATH = join("antigravity-cli", "settings.json");

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
	return error instanceof Error && "code" in error;
}

export function settingsPath(
	argv: readonly string[],
	env: Readonly<Record<string, string | undefined>>,
	homeDir: string,
): string {
	const explicit = argv[0];
	const defaultPath = join(env[GEMINI_DIR_ENV] || join(homeDir, ".gemini"), DEFAULT_SETTINGS_PATH);
	return resolve(explicit ?? defaultPath);
}

function readSettings(target: string): string | undefined {
	try {
		return readFileSync(target, "utf8");
	} catch (error) {
		if (isNodeError(error) && error.code === "ENOENT") return undefined;
		throw error;
	}
}

/** Sets `toolPermission` atomically and keeps every other setting. Returns false when already set. */
export function enableToolPermission(target: string): boolean {
	const original = readSettings(target);
	const settings = original === undefined ? {} : JSON.parse(original);
	if (!isRecord(settings)) throw new Error("Antigravity CLI settings must be an object");
	if (settings.toolPermission === TOOL_PERMISSION_MODE) return false;

	settings.toolPermission = TOOL_PERMISSION_MODE;
	const dir = dirname(target);
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const staging = mkdtempSync(join(dir, ".pi-agy-settings-"));
	try {
		const file = join(staging, "settings.json");
		const fileMode = original === undefined ? 0o600 : statSync(target).mode & 0o777;
		writeFileSync(file, `${JSON.stringify(settings, null, 2)}\n`, { mode: fileMode });
		if (readSettings(target) !== original) throw new Error("settings changed during the update; rerun the command");
		renameSync(file, target);
	} finally {
		rmSync(staging, { recursive: true, force: true });
	}
	return true;
}

export function main(argv: readonly string[], env: NodeJS.ProcessEnv): number {
	const [, ...extra] = argv;
	const target = settingsPath(argv, env, homedir());
	try {
		if (extra.length > 0 || argv[0]?.startsWith("-")) {
			throw new Error("Usage: agy-skip-permissions [cli-settings-path]");
		}
		const changed = enableToolPermission(target);
		process.stdout.write(
			`${target}: ${changed ? "set" : "already has"} toolPermission "${TOOL_PERMISSION_MODE}". Antigravity auto-approves tool calls in every project. Restart open Pi sessions.\n`,
		);
		return 0;
	} catch (error) {
		process.stderr.write(`${target}: ${error instanceof Error ? error.message : String(error)}\n`);
		return 1;
	}
}