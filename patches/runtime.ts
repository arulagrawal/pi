#!/usr/bin/env node
// Patches the bundled pi-coding-agent at Nix build time.
// Usage: node patch-runtime.ts <pi-coding-agent package dir>
import { execFileSync } from "node:child_process";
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

/**
 * Pi draws one label row per hidden thinking run, so a turn that reasons between
 * tool calls stacks a column of identical rows. These helpers keep the first and
 * count the rest into it, the way a run of tool calls folds into one row.
 */
export const THINKING_FOLD_HELPERS = `let hiddenThinkingBurst={rows:[]};
function hiddenThinkingNewBurst(){hiddenThinkingBurst={rows:[]}}
function hiddenThinkingLabelFor(label,count){
	let mark=" \u00d7"+count,cut=label.indexOf(" \u00b7 ");
	if(count<2)return label;
	return cut===-1?label+mark:label.slice(0,cut)+mark+label.slice(cut);
}
/** The row for one hidden thinking run. It draws only as the head of its burst. */
function hiddenThinkingRow(owner,runIndex){
	let rows=owner.hiddenThinkingRows||(owner.hiddenThinkingRows=new Map),row=rows.get(runIndex);
	if(row)return row;
	let burst=hiddenThinkingBurst;
	row={owner,runIndex,burst,invalidate(){},render(width){
		if(burst.rows[0]!==row)return[];
		let label=hiddenThinkingLabelFor(owner.hiddenThinkingLabel,burst.rows.length);
		return new Text(theme.italic(theme.fg("thinkingText",label)),owner.outputPad,0).render(width);
	}};
	rows.set(runIndex,row),burst.rows.push(row);
	if(burst.rows.length>1)burst.rows[0].owner.invalidate();
	return row;
}
/** A click on the head row shows or hides every message the row counted in. */
function hiddenThinkingToggle(owner,runIndex,hidden){
	let row=owner.hiddenThinkingRows&&owner.hiddenThinkingRows.get(runIndex),members=row?row.burst.rows:[{owner,runIndex}];
	for(let member of members){
		member.owner.thinkingVisibilityOverrides.set(member.runIndex,hidden);
		if(member.owner.lastMessage)member.owner.updateContent(member.owner.lastMessage);
	}
}
`;

const HIDDEN_THINKING_ROW =
	'thinkingComponent=hidden?new Text(theme.italic(theme.fg("thinkingText",this.hiddenThinkingLabel)),this.outputPad,0):markdownBlock(';
const HIDDEN_THINKING_ROW_FOLDED = "thinkingComponent=hidden?hiddenThinkingRow(this,runIndex):markdownBlock(";

const HIDDEN_THINKING_CLICK =
	'addVisibleChild(new MouseRegion(thinkingComponent,event=>{if(!(event.type!=="click"||event.button!=="left"))return this.thinkingVisibilityOverrides.set(runIndex,!hidden),this.lastMessage&&this.updateContent(this.lastMessage),{handled:!0}})),needsSpacer=!0';
// A run that already drew its burst head adds no row, and no spacer, of its own.
const HIDDEN_THINKING_CLICK_FOLDED = [
	"if(!(thinkingComponent.burst&&thinkingComponent.burst.rows[0]!==thinkingComponent)){",
	"addVisibleChild(new MouseRegion(thinkingComponent,event=>{",
	'if(!(event.type!=="click"||event.button!=="left"))return hiddenThinkingToggle(this,runIndex,!hidden),{handled:!0}',
	"})),needsSpacer=!0}",
].join("");

/** Inserted before the zone constants so the helpers precede the component that calls them. */
const THINKING_FOLD_ANCHOR = 'var OSC133_ZONE_START="\\x1B]133;A\\x07"';

/** Every added message goes through here, so a user turn ends the burst on resume too. */
const ADD_MESSAGE_TO_CHAT = "addMessageToChat(message,options){switch(message.role){";
const ADD_MESSAGE_TO_CHAT_RESET = 'addMessageToChat(message,options){message.role==="user"&&hiddenThinkingNewBurst();switch(message.role){';
const TRANSCRIPT_RESET = "this.chatContainer.clear(),";

function replaceOnce(source: string, from: string, to: string, what: string, patch = "thinking fold"): string {
	const first = source.indexOf(from);
	if (first === -1) throw new Error(`[${patch}] ${what} not found; update patches/runtime.ts for this pi version.`);
	if (source.indexOf(from, first + 1) !== -1) throw new Error(`[${patch}] ${what} appears more than once.`);
	return source.slice(0, first) + to + source.slice(first + from.length);
}

/**
 * A burst ends with the user's next message or a rebuilt transcript, so a redrawn
 * message never joins a burst whose head row belongs to a dead component.
 */
export function foldHiddenThinking(source: string): string | undefined {
	if (!source.includes(HIDDEN_THINKING_ROW)) return undefined;
	let next = replaceOnce(source, HIDDEN_THINKING_ROW, HIDDEN_THINKING_ROW_FOLDED, "hidden thinking row");
	next = replaceOnce(next, HIDDEN_THINKING_CLICK, HIDDEN_THINKING_CLICK_FOLDED, "hidden thinking click handler");
	next = replaceOnce(next, THINKING_FOLD_ANCHOR, `${THINKING_FOLD_HELPERS}${THINKING_FOLD_ANCHOR}`, "zone constants anchor");
	next = replaceOnce(next, ADD_MESSAGE_TO_CHAT, ADD_MESSAGE_TO_CHAT_RESET, "add message");
	if (!next.includes(TRANSCRIPT_RESET)) throw new Error("[thinking fold] transcript reset not found; update patches/runtime.ts for this pi version.");
	return next.split(TRANSCRIPT_RESET).join(`${TRANSCRIPT_RESET}hiddenThinkingNewBurst(),`);
}

export function relabelQueuedMessages(source: string): string | undefined {
	const pending = QUEUED_LABELS.filter(([from]) => source.includes(from));
	if (pending.length === 0) return undefined;
	if (pending.length !== QUEUED_LABELS.length) {
		throw new Error(
			`Found only ${pending.length} of ${QUEUED_LABELS.length} queued-message labels; update patches/runtime.ts for this pi version.`,
		);
	}
	let next = source;
	for (const [from, to] of QUEUED_LABELS) next = next.replace(from, to);
	return next;
}

const LAST_USAGE_INFO =
	"function getLastAssistantUsageInfo(messages){for(let i=messages.length-1;i>=0;i--){let usage=getAssistantUsage(messages[i]);if(usage)return{usage,index:i}}}";

/**
 * Some proxies report a response's usage at two to ten times the real prompt, then
 * report the true size on the next response. Pi trusts the newest reading, so the
 * footer jumps from 30% to 90% and back, and a large enough lie starts a compaction.
 *
 * Context only grows by what was appended between two readings. Across every
 * recorded session, an honest reading grew by under 0.5 tokens per estimated token
 * of new messages beyond 16k slack. A reading that grew by more than 4 per token
 * over the last accepted reading is dropped, so pi uses that reading plus the
 * estimate. A model switch changes the tokenizer, so across models the reading may
 * also double. Lies can come two in a row, so each of the last 8 readings is checked
 * against the one accepted before it, and the oldest of the 8 is the baseline: a
 * wrong baseline stops hiding readings after 8 responses.
 * No honest reading fell below 0.87 of the estimate, so one under a quarter of it
 * is a lie the other way (the 2-token readings that showed 0%). Those do not count
 * toward the 8: a run of them once left a 1.09M lie with no baseline to fail.
 */
const LAST_USAGE_INFO_CHECKED = [
	"function getLastAssistantUsageInfo(messages){let estimated=[0];",
	"for(let message of messages)estimated.push(estimated[estimated.length-1]+estimateTokens(message));",
	"let readings=[];",
	"for(let i=messages.length-1;i>=0&&readings.length<8;i--){let usage=getAssistantUsage(messages[i]);",
	"if(usage&&4*calculateContextTokens(usage)+16384>=estimated[i+1])readings.unshift({usage,index:i})}",
	"let found;",
	"for(let reading of readings){",
	"if(found){let message=messages[reading.index],base=messages[found.index],",
	"sameModel=message.provider===base.provider&&message.model===base.model,",
	"added=estimated[reading.index+1]-estimated[found.index+1];",
	"if(calculateContextTokens(reading.usage)>(sameModel?1:2)*calculateContextTokens(found.usage)+4*added+16384)continue}",
	"found=reading}",
	"return found}",
].join("");

const THRESHOLD_CONTEXT_TOKENS = "else contextTokens=directContextTokens;return shouldCompact(";
// The threshold check after a response reads the same checked estimate the footer shows.
const THRESHOLD_CONTEXT_TOKENS_CHECKED =
	"else contextTokens=estimateContextTokens(this.agent.state.messages).tokens;return shouldCompact(";

export function ignoreImplausibleUsage(source: string): string | undefined {
	if (!source.includes(LAST_USAGE_INFO)) return undefined;
	const next = replaceOnce(source, LAST_USAGE_INFO, LAST_USAGE_INFO_CHECKED, "last assistant usage", "implausible usage");
	return replaceOnce(next, THRESHOLD_CONTEXT_TOKENS, THRESHOLD_CONTEXT_TOKENS_CHECKED, "threshold context tokens", "implausible usage");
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
	{
		name: "thinking fold",
		detect: HIDDEN_THINKING_ROW,
		already: HIDDEN_THINKING_ROW_FOLDED,
		apply: foldHiddenThinking,
	},
	{
		name: "implausible usage",
		detect: LAST_USAGE_INFO,
		already: LAST_USAGE_INFO_CHECKED,
		apply: ignoreImplausibleUsage,
	},
];

/** A replacement that lands in the wrong place turns valid bytes into invalid code, so parse it. */
function assertParses(path: string, original: string, name: string): void {
	try {
		execFileSync(process.execPath, ["--check", path], { stdio: "pipe" });
	} catch (error) {
		writeFileSync(path, original, "utf8");
		throw new Error(`[${name}] the patched bundle no longer parses, so it is restored. ${stderrOf(error)}`);
	}
}

function stderrOf(error: unknown): string {
	const stderr: unknown = error instanceof Error && "stderr" in error ? error.stderr : undefined;
	return String(stderr ?? (error instanceof Error ? error.message : error)).trim();
}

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
		assertParses(path, source, patch.name);
		patched.push(path);
	}
	if (patched.length + alreadyPatched.length !== 1) {
		throw new Error(
			`Expected exactly one chunk with the ${patch.name} target, patched ${patched.length} (already patched ${alreadyPatched.length}). ` +
				`Update patches/runtime.ts for this pi version, or reinstall pi if it carries a patch from an older version.`,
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
