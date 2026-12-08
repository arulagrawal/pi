import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

const rule = "command(*)";
const [configPath, ...extra] = process.argv.slice(2);
const target = resolve(configPath ?? join(process.env.PI_AGY_GEMINI_DIR || join(homedir(), ".gemini"), "config", "config.json"));

function object(value, name) {
	if (value === undefined) return {};
	if (value !== null && typeof value === "object" && !Array.isArray(value)) return value;
	throw new Error(`${name} must be an object`);
}

function readConfig() {
	try {
		return readFileSync(target, "utf8");
	} catch (error) {
		if (error.code === "ENOENT") return undefined;
		throw error;
	}
}

function enable() {
	const original = readConfig();
	const config = object(original === undefined ? undefined : JSON.parse(original), "Antigravity config");
	const settings = object(config.userSettings, "userSettings");
	const grants = object(settings.globalPermissionGrants, "globalPermissionGrants");
	const allow = grants.allow === undefined ? [] : grants.allow;
	if (!Array.isArray(allow) || allow.some((entry) => typeof entry !== "string")) {
		throw new Error("globalPermissionGrants.allow must be an array of strings");
	}
	if (allow.includes(rule)) return false;

	config.userSettings = settings;
	settings.globalPermissionGrants = grants;
	grants.allow = [...allow, rule];
	const dir = dirname(target);
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const staging = mkdtempSync(join(dir, ".pi-agy-config-"));
	try {
		const file = join(staging, "config.json");
		const mode = original === undefined ? 0o600 : statSync(target).mode & 0o777;
		writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`, { mode });
		if (readConfig() !== original) throw new Error("config changed during the update; rerun the command");
		renameSync(file, target);
	} finally {
		rmSync(staging, { recursive: true, force: true });
	}
	return true;
}

try {
	if (extra.length || configPath?.startsWith("-")) throw new Error("Usage: node scripts/agy-allow-all-commands.mjs [shared-config-path]");
	const changed = enable();
	console.log(`${target}: ${changed ? "added" : "already has"} ${rule}. This applies across Antigravity clients and projects. Restart open Pi sessions.`);
} catch (error) {
	console.error(`${target}: ${error.message}`);
	process.exitCode = 1;
}
