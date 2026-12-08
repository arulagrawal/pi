import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const wrapperSource = fileURLToPath(new URL("./agy-bypass-permissions.sh", import.meta.url));
const argv = process.argv.slice(2);

function flag(name, fallback) {
	const index = argv.indexOf(`--${name}`);
	if (index === -1) return fallback;
	const value = argv[index + 1];
	if (!value || value.startsWith("--")) throw new Error(`--${name} needs a value`);
	return resolve(value);
}

const agentDir = flag("agent-dir", process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent"));
const binDir = flag("bin-dir", join(homedir(), ".local", "bin"));
const wrapper = join(binDir, "agy-pi");
const configPath = join(agentDir, "antigravity.json");

mkdirSync(binDir, { recursive: true });
rmSync(wrapper, { force: true });
symlinkSync(wrapperSource, wrapper);
chmodSync(wrapperSource, 0o755);
console.log(`Linked ${wrapper} -> ${wrapperSource}`);

let config = {};
if (existsSync(configPath)) {
	try {
		config = JSON.parse(readFileSync(configPath, "utf8"));
	} catch (error) {
		console.error(`Kept ${configPath} untouched: ${error.message}`);
		process.exit(0);
	}
	if (config === null || typeof config !== "object" || Array.isArray(config)) {
		console.error(`Kept ${configPath} untouched: expected a JSON object`);
		process.exit(0);
	}
} else {
	mkdirSync(dirname(configPath), { recursive: true });
}

if (config.agyBin === wrapper) {
	console.log(`${configPath}: agyBin already ${wrapper}`);
	process.exit(0);
}
if (typeof config.agyBin === "string" && config.agyBin.trim().length > 0) {
	console.log(`${configPath}: kept agyBin ${config.agyBin} (remove it to use ${wrapper})`);
	process.exit(0);
}

config.agyBin = wrapper;
writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, "utf8");
console.log(`${configPath}: set agyBin ${wrapper}`);