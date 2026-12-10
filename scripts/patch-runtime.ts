#!/usr/bin/env node
// Patches the bundled pi-coding-agent at Nix build time.
// Usage: node patch-runtime.ts <pi-coding-agent package dir>
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

interface Patch {
	readonly name: string;
	readonly detect: string;
	readonly already: string;
	readonly apply: (source: string) => string | undefined;
}

const EXTENSION_ISSUES_BLOCK =
	"this.loadedResourcesContainer.addChild(new ThemedText(()=>`${theme.fg(\"warning\",\"[Extension issues]\")}\n${warningLines()}`,0,0))";

// Collapsed by default to one summary line; the startup expand key (ctrl+o) shows the full list.
const COLLAPSED_EXTENSION_ISSUES_BLOCK =
	"this.loadedResourcesContainer.addChild(new ExpandableText(()=>{let errors=extensionDiagnostics.filter(d=>d.type===\"error\").length,warnings=extensionDiagnostics.length-errors,counts=[errors>0?`${errors} error${errors===1?\"\":\"s\"}`:\"\",warnings>0?`${warnings} warning${warnings===1?\"\":\"s\"}`:\"\"].filter(Boolean).join(\", \");return`${theme.fg(\"warning\",\"[Extension issues]\")} ${theme.fg(\"dim\",`${counts} (${keyText(\"app.tools.expand\")} to expand)`)}`},()=>`${theme.fg(\"warning\",\"[Extension issues]\")}\n${warningLines()}`,this.getStartupExpansionState(),0,0))";

/**
 * Pending rows say what they are: not yet delivered, and when they will be.
 * A bare "Follow-up:" row reads as already sent.
 */
const STEERING_LABEL = ["`Steering: ${message}`", "`Queued for the next step: ${message}`"] as const;
const FOLLOW_UP_LABEL = ["`Follow-up: ${message}`", "`Queued until this turn ends: ${message}`"] as const;
const QUEUED_LABELS = [STEERING_LABEL, FOLLOW_UP_LABEL] as const;

export function collapseExtensionIssues(source: string): string | undefined {
	const first = source.indexOf(EXTENSION_ISSUES_BLOCK);
	if (first === -1) return undefined;
	if (source.indexOf(EXTENSION_ISSUES_BLOCK, first + 1) !== -1) {
		throw new Error("[Extension issues] block appears more than once");
	}
	return source.replace(EXTENSION_ISSUES_BLOCK, COLLAPSED_EXTENSION_ISSUES_BLOCK);
}

export function relabelQueuedMessages(source: string): string | undefined {
	const pending = QUEUED_LABELS.filter(([from]) => source.includes(from));
	if (pending.length === 0) return undefined;
	if (pending.length !== QUEUED_LABELS.length) {
		throw new Error(
			`Found only ${pending.length} of ${QUEUED_LABELS.length} queued-message labels; update scripts/patch-runtime.mjs for this pi version.`,
		);
	}
	let next = source;
	for (const [from, to] of QUEUED_LABELS) next = next.replace(from, to);
	return next;
}

const PATCHES: readonly Patch[] = [
	{
		name: "extension issues summary",
		detect: EXTENSION_ISSUES_BLOCK,
		already: COLLAPSED_EXTENSION_ISSUES_BLOCK,
		apply: collapseExtensionIssues,
	},
	{
		name: "queued message labels",
		detect: STEERING_LABEL[0],
		already: STEERING_LABEL[1],
		apply: relabelQueuedMessages,
	},
];

function patchChunks(chunksDir: string, patch: Patch): string[] {
	const patched: string[] = [];
	const alreadyPatched: string[] = [];
	for (const name of readdirSync(chunksDir)) {
		if (!name.endsWith(".js")) continue;
		const path = join(chunksDir, name);
		const source = readFileSync(path, "utf8");
		if (source.includes(patch.already)) {
			alreadyPatched.push(path);
			continue;
		}
		if (!source.includes(patch.detect)) continue;
		const next = patch.apply(source);
		if (next === undefined) continue;
		writeFileSync(path, next, "utf8");
		patched.push(path);
	}
	if (patched.length + alreadyPatched.length !== 1) {
		throw new Error(
			`Expected exactly one chunk with the ${patch.name} target, patched ${patched.length} (already patched ${alreadyPatched.length}). ` +
				`Update scripts/patch-runtime.ts for this pi version, or reinstall pi if it carries a patch from an older version.`,
		);
	}
	return patched;
}

export function patchRuntime(packageDir: string): string[] {
	const chunksDir = join(packageDir, "dist", "bundle", "chunks");
	const patched = new Set<string>();
	for (const patch of PATCHES) {
		for (const path of patchChunks(chunksDir, patch)) patched.add(path);
	}
	return [...patched];
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
	const packageDir = process.argv[2];
	if (!packageDir) {
		console.error("Usage: patch-runtime.ts <pi-coding-agent package dir>");
		process.exit(2);
	}
	const patched = patchRuntime(packageDir);
	if (patched.length === 0) {
		console.log("already patched");
	} else {
		for (const path of patched) console.log(`patched ${path}`);
	}
}
