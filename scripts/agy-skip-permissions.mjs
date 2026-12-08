import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

const mode = "always-proceed";
const [settingsPath, ...extra] = process.argv.slice(2);
const target = resolve(
	settingsPath ?? join(process.env.PI_AGY_GEMINI_DIR || join(homedir(), ".gemini"), "antigravity-cli", "settings.json"),
);

function object(value, name) {
	if (value === undefined) return {};
	if (value !== null && typeof value === "object" && !Array.isArray(value)) return value;
	throw new Error(`${name} must be an object`);
}

function readSettings() {
	try {
		return readFileSync(target, "utf8");
	} catch (error) {
		if (error.code === "ENOENT") return undefined;
		throw error;
	}
}

function enable() {
	const original = readSettings();
	const settings = object(original === undefined ? undefined : JSON.parse(original), "Antigravity CLI settings");
	if (settings.toolPermission === mode) return false;

	settings.toolPermission = mode;
	const dir = dirname(target);
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const staging = mkdtempSync(join(dir, ".pi-agy-settings-"));
	try {
		const file = join(staging, "settings.json");
		const fileMode = original === undefined ? 0o600 : statSync(target).mode & 0o777;
		writeFileSync(file, `${JSON.stringify(settings, null, 2)}\n`, { mode: fileMode });
		if (readSettings() !== original) throw new Error("settings changed during the update; rerun the command");
		renameSync(file, target);
	} finally {
		rmSync(staging, { recursive: true, force: true });
	}
	return true;
}

try {
	if (extra.length || settingsPath?.startsWith("-")) {
		throw new Error("Usage: node scripts/agy-skip-permissions.mjs [cli-settings-path]");
	}
	const changed = enable();
	console.log(
		`${target}: ${changed ? "set" : "already has"} toolPermission "${mode}". Antigravity auto-approves tool calls in every project. Restart open Pi sessions.`,
	);
} catch (error) {
	console.error(`${target}: ${error.message}`);
	process.exitCode = 1;
}