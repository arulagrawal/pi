import { existsSync, lstatSync, mkdirSync, symlinkSync, unlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const VENDOR_DIR = join(REPO_ROOT, "node_modules", "@earendil-works");
const RUNTIME_PACKAGES = ["pi-tui", "pi-ai", "pi-agent-core", "pi-coding-agent"] as const;

function candidatePiRoots(): readonly string[] {
	return [
		process.env.PI_CODING_AGENT_PACKAGE ?? "",
		join(VENDOR_DIR, "pi-coding-agent"),
		"/home/arul/.local/lib/node_modules/@earendil-works/pi-coding-agent",
	].filter((candidate) => candidate !== "");
}

function resolvePiRoot(): string | undefined {
	for (const candidate of candidatePiRoots()) {
		if (existsSync(join(candidate, "package.json"))) return candidate;
	}
	return undefined;
}

function linkPackage(packageName: string, target: string): void {
	const linkPath = join(VENDOR_DIR, packageName);
	try {
		const stat = lstatSync(linkPath);
		if (stat.isSymbolicLink() && resolve(linkPath, "..", packageName) !== target) {
			unlinkSync(linkPath);
		} else {
			return;
		}
	} catch {
		// Missing link, create it below.
	}
	symlinkSync(target, linkPath, "dir");
}

let linked = false;

/**
 * Extensions import `@earendil-works/*` as bare specifiers, so the repository needs a
 * resolvable node_modules tree before a test can import an extension module. The
 * directory is gitignored and links are idempotent.
 */
export function ensurePiRuntime(): string {
	const piRoot = resolvePiRoot();
	if (!piRoot) {
		throw new Error(
			"Cannot locate @earendil-works/pi-coding-agent. Install pi or set PI_CODING_AGENT_PACKAGE to its package directory.",
		);
	}
	if (linked) return piRoot;

	mkdirSync(VENDOR_DIR, { recursive: true });
	linkPackage("pi-coding-agent", piRoot);
	const nested = join(piRoot, "node_modules", "@earendil-works");
	for (const packageName of RUNTIME_PACKAGES) {
		if (packageName === "pi-coding-agent") continue;
		const target = join(nested, packageName);
		if (existsSync(join(target, "package.json"))) {
			linkPackage(packageName, target);
		}
	}
	linked = true;
	return piRoot;
}

export async function loadExtension(name: string): Promise<{ default: (pi: unknown) => unknown }> {
	ensurePiRuntime();
	const path = join(REPO_ROOT, "extensions", `${name}.ts`);
	return (await import(path)) as { default: (pi: unknown) => unknown };
}