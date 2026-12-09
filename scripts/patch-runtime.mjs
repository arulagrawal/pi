#!/usr/bin/env node
// Patches the bundled pi-coding-agent at Nix build time.
// Usage: node patch-runtime.mjs <pi-coding-agent package dir>
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const EXTENSION_ISSUES_BLOCK =
	"this.loadedResourcesContainer.addChild(new ThemedText(()=>`${theme.fg(\"warning\",\"[Extension issues]\")}\n${warningLines()}`,0,0))";

// Collapsed by default to one summary line; the startup expand key (ctrl+o) shows the full list.
const COLLAPSED_EXTENSION_ISSUES_BLOCK =
	"this.loadedResourcesContainer.addChild(new ExpandableText(()=>{let errors=extensionDiagnostics.filter(d=>d.type===\"error\").length,warnings=extensionDiagnostics.length-errors,counts=[errors>0?`${errors} error${errors===1?\"\":\"s\"}`:\"\",warnings>0?`${warnings} warning${warnings===1?\"\":\"s\"}`:\"\"].filter(Boolean).join(\", \");return`${theme.fg(\"warning\",\"[Extension issues]\")} ${theme.fg(\"dim\",`${counts} (${keyText(\"app.tools.expand\")} to expand)`)}`},()=>`${theme.fg(\"warning\",\"[Extension issues]\")}\n${warningLines()}`,this.getStartupExpansionState(),0,0))";

/**
 * Pending rows say what they are: not yet delivered, and when they will be.
 * A bare "Follow-up:" row reads as already sent.
 */
const QUEUED_LABELS = [
	["`Steering: ${message}`", "`Queued for the next step: ${message}`"],
	["`Follow-up: ${message}`", "`Queued until this turn ends: ${message}`"],
];

export function collapseExtensionIssues(source) {
	const first = source.indexOf(EXTENSION_ISSUES_BLOCK);
	if (first === -1) return undefined;
	if (source.indexOf(EXTENSION_ISSUES_BLOCK, first + 1) !== -1) {
		throw new Error("[Extension issues] block appears more than once");
	}
	return source.replace(EXTENSION_ISSUES_BLOCK, COLLAPSED_EXTENSION_ISSUES_BLOCK);
}

export function relabelQueuedMessages(source) {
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

export function createToolTranscript(Container, ToolExecutionComponent, AssistantMessageComponent) {
	const runEntry = Symbol.for("arul-pi.collapsed-tool-run");
	const display = new Container();
	const rows = new WeakMap();

	return new class extends Container {
		render(width) {
			const projected = [];
			let run = [];
			const flush = () => {
				if (run.length === 0) return;
				if (run.length === 1) projected.push(run[0].tool);
				if (run.length > 1) {
					const first = run[0].tool;
					let row = rows.get(first);
					if (!row) {
						row = {
							render: (width) => ["", row.run[0].entry.renderRun(row.run.map(({ entry }) => entry.summary), width)],
							handleMouse(event) {
								if (event.y !== 1 || event.type !== "click" || event.button !== "left") return;
								for (const { tool } of row.run) tool.setExpanded(true);
								return { handled: true };
							},
						};
						rows.set(first, row);
					}
					row.run = run;
					projected.push(row);
				}
				run = [];
			};

			for (const child of this.children) {
				if (child instanceof AssistantMessageComponent && child.render(width).length === 0) continue;
				const entry = child instanceof ToolExecutionComponent && child.result && !child.isPartial &&
					!child.expanded && !child.result.isError && child.imageComponents.length === 0 &&
					child.callRendererComponent?.[runEntry];
				if (!entry || (run.length && run[0].tool.toolName !== child.toolName)) flush();
				if (entry) run.push({ tool: child, entry });
				else projected.push(child);
			}
			flush();
			display.children = projected;
			return display.render(width);
		}

		handleMouse(event) {
			return display.handleMouse(event);
		}
	}();
}

const CHAT_CONTAINER = "this.chatContainer=new Container,";
const TOOL_TRANSCRIPT = `this.chatContainer=(${createToolTranscript})(Container,ToolExecutionComponent,AssistantMessageComponent),`;

function groupToolCalls(source) {
	if (source.split(CHAT_CONTAINER).length !== 2) throw new Error("Expected exactly one chat container");
	return source.replace(CHAT_CONTAINER, () => TOOL_TRANSCRIPT);
}

const PATCHES = [
	{
		name: "extension issues summary",
		detect: EXTENSION_ISSUES_BLOCK,
		already: COLLAPSED_EXTENSION_ISSUES_BLOCK,
		apply: collapseExtensionIssues,
	},
	{
		name: "queued message labels",
		detect: QUEUED_LABELS[0][0],
		already: QUEUED_LABELS[0][1],
		apply: relabelQueuedMessages,
	},
	{
		name: "collapsed tool runs",
		detect: CHAT_CONTAINER,
		already: TOOL_TRANSCRIPT,
		apply: groupToolCalls,
	},
];

function patchChunks(chunksDir, patch) {
	const patched = [];
	const alreadyPatched = [];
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
			`Expected exactly one chunk with the ${patch.name} target, patched ${patched.length} (already patched ${alreadyPatched.length}). Update scripts/patch-runtime.mjs for this pi version.`,
		);
	}
	return patched;
}

export function patchRuntime(packageDir) {
	const chunksDir = join(packageDir, "dist", "bundle", "chunks");
	const patched = new Set();
	for (const patch of PATCHES) {
		for (const path of patchChunks(chunksDir, patch)) patched.add(path);
	}
	return [...patched];
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
	const packageDir = process.argv[2];
	if (!packageDir) {
		console.error("Usage: patch-runtime.mjs <pi-coding-agent package dir>");
		process.exit(2);
	}
	const patched = patchRuntime(packageDir);
	if (patched.length === 0) {
		console.log("already patched");
	} else {
		for (const path of patched) console.log(`patched ${path}`);
	}
}
