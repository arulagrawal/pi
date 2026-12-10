import { relative } from "node:path";

export interface ToolCallSummary {
	readonly verb: string;
	readonly detail: string;
	/** The compacted path a file tool acts on, without the line-range suffix. */
	readonly path?: string;
}

const MAX_DETAIL_LEN = 72;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function truncateInline(text: string, maxLen = MAX_DETAIL_LEN): string {
	const oneLine = text.replace(/\s+/g, " ").trim();
	if (oneLine.length <= maxLen) return oneLine;
	return `${oneLine.slice(0, maxLen - 3)}...`;
}

function tailSegments(rawPath: string, count: number): string {
	const segments = rawPath.split("/").filter(Boolean);
	return segments.slice(-count).join("/") || rawPath;
}

function compactPath(rawPath: string, cwd: string): string {
	const trimmed = rawPath.trim();
	if (!trimmed) return "";
	if (cwd && trimmed.startsWith(`${cwd}/`)) {
		const rel = relative(cwd, trimmed);
		if (rel && rel.length <= MAX_DETAIL_LEN) return rel;
	}
	if (trimmed.length <= MAX_DETAIL_LEN) return trimmed;
	return tailSegments(trimmed, 2);
}

function readString(args: Record<string, unknown>, ...keys: string[]): string | undefined {
	for (const key of keys) {
		const val = args[key];
		if (typeof val === "string" && val.trim().length > 0) {
			return val.trim();
		}
	}
	return undefined;
}

const TITLE_ACTION_PREFIX = /^(?:run|read|view|edit|write|create|search|grep|find)\s+/i;

/** Harness mirror tools often carry only a title such as "Run ls"; drop the action word the verb already says. */
function readTitle(args: Record<string, unknown>): string | undefined {
	const title = readString(args, "title");
	return title?.replace(TITLE_ACTION_PREFIX, "") || undefined;
}

/** The path a file tool acts on: pi's `path`, an MCP-style `file_path`, or a harness title. */
function pathArg(args: Record<string, unknown>, fallback = "..."): string {
	return readString(args, "path", "file_path") ?? readTitle(args) ?? fallback;
}

function summarizeArray(value: unknown): string | undefined {
	if (!Array.isArray(value) || value.length === 0) return undefined;
	const preview = value
		.slice(0, 2)
		.map((item) => (typeof item === "string" ? `"${truncateInline(item, 28)}"` : String(item)))
		.join(" · ");
	return value.length > 2 ? `${value.length} items: ${preview}` : preview;
}

function sentenceCase(text: string): string {
	return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Maps harness-specific names (`agy_bash`, `mcp__server__read`) onto the canonical pi tool name. */
export function canonicalToolName(toolName: string): string {
	return toolName
		.toLowerCase()
		.replace(/^mcp__.+__/, "")
		.replace(/^agy_/, "");
}

/** Harness tools that ship their own renderer; their rows are not ours to draw. */
const PASS_THROUGH_TOOLS: ReadonlySet<string> = new Set(["agy_run"]);

export function isPassThroughTool(toolName: string): boolean {
	return PASS_THROUGH_TOOLS.has(toolName);
}

function fileSummary(verb: string, args: Record<string, unknown>, cwd: string): ToolCallSummary {
	const path = compactPath(pathArg(args), cwd);
	return { verb, detail: path, path };
}

interface SummaryRule {
	readonly names: readonly string[];
	/** Matches names the list cannot spell out, such as any `subagent`-flavoured tool. */
	readonly matches?: (name: string) => boolean;
	readonly summarize: (args: Record<string, unknown>, name: string, cwd: string) => ToolCallSummary;
}

const SUMMARY_RULES: readonly SummaryRule[] = [
	{
		names: ["bash", "powershell"],
		summarize: (args) => ({ verb: "Ran", detail: truncateInline(readString(args, "command", "cmd") ?? readTitle(args) ?? "...") }),
	},
	{
		names: ["read"],
		summarize: (args, _name, cwd) => {
			const path = compactPath(pathArg(args), cwd);
			const offset =
				typeof args.offset === "number" ? args.offset : typeof args.line === "number" ? args.line : undefined;
			const limit = typeof args.limit === "number" ? args.limit : undefined;
			const suffix =
				offset !== undefined && limit !== undefined
					? `:${offset}-${offset + limit - 1}`
					: offset !== undefined
						? `:${offset}+`
						: "";
			return { verb: "Read", detail: `${path}${suffix}`, path };
		},
	},
	{
		names: ["edit"],
		summarize: (args, _name, cwd) => fileSummary("Edited", args, cwd),
	},
	{
		names: ["write"],
		summarize: (args, _name, cwd) => fileSummary("Wrote", args, cwd),
	},
	{
		names: ["grep", "find", "ls", "search"],
		summarize: (args) => ({
			verb: "Explored",
			detail: truncateInline(readString(args, "pattern", "query", "path") ?? readTitle(args) ?? "."),
		}),
	},
	{
		names: ["web_search"],
		summarize: (args) => ({
			verb: "Searched",
			detail: truncateInline(readString(args, "query") ?? summarizeArray(args.queries) ?? "..."),
		}),
	},
	{
		names: ["fetch_content", "get_search_content"],
		summarize: (args) => ({
			verb: "Fetched",
			detail: truncateInline(readString(args, "url", "path") ?? summarizeArray(args.urls) ?? "..."),
		}),
	},
	{
		names: ["todo", "todo_complete_all"],
		summarize: (args, name) => {
			const action = readString(args, "action", "op") ?? (name === "todo_complete_all" ? "complete all" : "update");
			const subject = readString(args, "text", "title", "id");
			return { verb: "Todo", detail: truncateInline(subject ? `${action}: ${subject}` : action) };
		},
	},
	{
		names: ["agent", "send_message", "list_agents", "stop_agent", "contact_supervisor", "bg_wait"],
		matches: (name) => name.includes("subagent"),
		summarize: (args, name) => {
			const agent =
				readString(args, "agent", "agentRole", "role", "name") ??
				readString(args, "task", "prompt", "action", "title") ??
				name;
			return { verb: "Delegated", detail: truncateInline(agent) };
		},
	},
	{
		names: ["ask", "ask_user_question", "plan_mode_question"],
		summarize: () => ({ verb: "Asked", detail: "user input" }),
	},
	{
		names: ["tool"],
		summarize: (args) => ({ verb: "Tool", detail: truncateInline(readString(args, "tool", "title", "command") ?? "tool") }),
	},
];

function fallbackSummary(args: Record<string, unknown>, name: string): ToolCallSummary {
	const firstVal =
		readString(args, "path", "url", "query", "command", "action", "name", "id", "prompt", "task", "claim", "title", "scope", "jobId", "reason") ??
		summarizeArray(args.queries ?? args.urls ?? args.paths ?? args.tools);
	return {
		verb: sentenceCase(name.replace(/_/g, " ")),
		detail: firstVal ? truncateInline(firstVal) : "",
	};
}

export function formatToolRunSummary(toolName: string, summaries: readonly ToolCallSummary[]): ToolCallSummary {
	const name = canonicalToolName(toolName);
	const details = [...new Set(summaries.map(({ detail }) => detail).filter(Boolean))];
	const fileTool = name === "read" || name === "edit" || name === "write";
	const shortPaths = details.map((detail) => tailSegments(detail, 2));
	const labels = fileTool && new Set(shortPaths).size === details.length ? shortPaths : details;
	const preview = labels.slice(0, 3).map((label) => truncateInline(label, 30));
	if (labels.length > preview.length) preview.push(`+${labels.length - preview.length} more`);
	const targets = new Set(summaries.map((summary) => summary.path ?? summary.detail));
	const unit = fileTool && targets.size === summaries.length
		? "files"
		: name === "bash" || name === "powershell"
			? "commands"
			: "times";
	return {
		verb: `${summaries[0]?.verb ?? "Tool"} ${summaries.length} ${unit}`,
		detail: preview.join(", "),
	};
}

export function formatToolCallSummary(
	toolName: string,
	rawArgs: unknown,
	cwd: string,
): ToolCallSummary {
	const args = isRecord(rawArgs) ? rawArgs : {};
	const name = canonicalToolName(toolName);
	const rule = SUMMARY_RULES.find((candidate) => candidate.names.includes(name) || candidate.matches?.(name) === true);
	return rule ? rule.summarize(args, name, cwd) : fallbackSummary(args, name);
}
