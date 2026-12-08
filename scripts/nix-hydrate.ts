import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
	extractBundledNpmNames,
	hydrateAgentDir,
	resolveTargetAgentDir,
	shouldSkipHydration,
} from "../src/nix-hydrate.ts";

const argv = process.argv.slice(2);
const sepIndex = argv.indexOf("--");
const ownArgs = sepIndex === -1 ? argv : argv.slice(0, sepIndex);
const piArgs = sepIndex === -1 ? [] : argv.slice(sepIndex + 1);

if (shouldSkipHydration(piArgs)) {
	process.exit(0);
}

let storePackageDir = "";
let storeNodeModulesDir = "";
let runtimeManifestPath = "";

for (let i = 0; i < ownArgs.length; i += 1) {
	const flag = ownArgs[i];
	const value = ownArgs[i + 1];
	if (flag === "--store-package-dir" && value) {
		storePackageDir = value;
		i += 1;
	} else if (flag === "--store-node-modules-dir" && value) {
		storeNodeModulesDir = value;
		i += 1;
	} else if (flag === "--runtime-manifest" && value) {
		runtimeManifestPath = value;
		i += 1;
	}
}

if (!storePackageDir || !storeNodeModulesDir || !runtimeManifestPath) {
	console.error(
		"Usage: nix-hydrate.ts --store-package-dir <dir> --store-node-modules-dir <dir> --runtime-manifest <file> -- [pi args...]",
	);
	process.exit(2);
}

const runtimeManifest = JSON.parse(readFileSync(runtimeManifestPath, "utf8")) as unknown;
const bundledNpmNames = extractBundledNpmNames(runtimeManifest);
const agentDir = resolveTargetAgentDir(piArgs, process.env, homedir());

const result = hydrateAgentDir({
	agentDir,
	configDir: join(storePackageDir, "config"),
	storePackageDir,
	storeNodeModulesDir,
	bundledNpmNames,
});

if (result.settingsSkippedReason) {
	console.error(`Warning: kept ${join(agentDir, "settings.json")} untouched (${result.settingsSkippedReason}).`);
}
