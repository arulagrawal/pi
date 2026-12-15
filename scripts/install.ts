#!/usr/bin/env node
// Installs this checkout as the local Pi: installs dependencies, links `pi` onto PATH,
// and hydrates the agent directory the same way the Nix package does at launch.
import { spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, readlinkSync, rmSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { hydrateAgentDir } from "../lib/hydrate/index.ts";
import { resolveAgentDirSpec } from "../lib/launcher.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const binDir = join(homedir(), ".local", "bin");
const link = join(binDir, "pi");
const target = join(root, "bin", "pi");

function pointsAt(path: string, destination: string): boolean {
	try {
		return lstatSync(path).isSymbolicLink() && resolve(dirname(path), readlinkSync(path)) === destination;
	} catch {
		return false;
	}
}

const install = spawnSync("npm", ["ci", "--no-audit", "--no-fund"], { cwd: root, stdio: "inherit" });
if (install.status !== 0) process.exit(install.status ?? 1);

mkdirSync(binDir, { recursive: true });
if (!pointsAt(link, target)) {
	rmSync(link, { force: true });
	symlinkSync(target, link);
	console.log(`Linked ${link} -> ${target}`);
}

const home = homedir();
const agentDirSpec = resolveAgentDirSpec(process.argv.slice(2), process.env, home);
const agentDir = agentDirSpec.dir;
const env = agentDirSpec.explicit ? { ...process.env, PI_CODING_AGENT_DIR: agentDir } : process.env;
const { files, settingsSkippedReason, authSkippedReason } = hydrateAgentDir({ agentDir, root, home, env });
if (settingsSkippedReason) console.warn(`Kept ${join(agentDir, "settings.json")} untouched (${settingsSkippedReason}).`);
if (authSkippedReason) console.warn(`Kept ${join(agentDir, "auth.json")} untouched (${authSkippedReason}).`);
console.log(`Hydrated ${agentDir}:`, files);
console.log("Add CPA keys inside Pi with /login. Make sure ~/.local/bin is on PATH.");
