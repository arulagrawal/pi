import { relative } from "node:path";

export interface ToolCallSummary {
	readonly verb: string;
	readonly detail: string;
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

function summarizeArray(value: unknown): string | undefined {
	if (!Array.isArray(value) || value.length === 0) return undefined;
	const preview = value
		.slice(0, 2)
		.map((item) => (typeof item === "string" ? `"${truncateInline(item, 28)}"` : String(item)))
		.join(" · ");
	return value.length > 2 ? `${value.length} items: ${preview}` : preview;
}

const DELEGATION_TOOLS: ReadonlySet<string> = new Set(["agent", "send_message", "list_agents", "stop_agent", "contact_supervisor"]);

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

export function formatToolRunSummary(toolName: string, summaries: readonly ToolCallSummary[]): ToolCallSummary {
	const name = canonicalToolName(toolName);
	const details = [...new Set(summaries.map(({ detail }) => detail).filter(Boolean))];
	const fileTool = name === "read" || name === "edit" || name === "write";
	const shortPaths = details.map((detail) => tailSegments(detail, 2));
	const labels = fileTool && new Set(shortPaths).size === details.length ? shortPaths : details;
	const preview = labels.slice(0, 3).map((label) => truncateInline(label, 30));
	if (labels.length > preview.length) preview.push(`+${labels.length - preview.length} more`);
	const uniqueFiles = new Set(details.map((detail) => name === "read" ? detail.replace(/:\d+(?:-\d+|\+)$/, "") : detail));
	const unit = fileTool && uniqueFiles.size === summaries.length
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
	const lower = canonicalToolName(toolName);

	if (lower === "bash" || lower === "powershell") {
		const cmd = readString(args, "command", "cmd") ?? readTitle(args) ?? "...";
		return { verb: "Ran", detail: truncateInline(cmd) };
	}

	if (lower === "read") {
		const path = readString(args, "path", "file_path") ?? readTitle(args) ?? "...";
		const offset =
			typeof args.offset === "number" ? args.offset : typeof args.line === "number" ? args.line : undefined;
		const limit = typeof args.limit === "number" ? args.limit : undefined;
		const suffix =
			offset !== undefined && limit !== undefined
				? `:${offset}-${offset + limit - 1}`
				: offset !== undefined
					? `:${offset}+`
					: "";
		return { verb: "Read", detail: `${compactPath(path, cwd)}${suffix}` };
	}

	if (lower === "edit") {
		const path = readString(args, "path", "file_path") ?? readTitle(args) ?? "...";
		return { verb: "Edited", detail: compactPath(path, cwd) };
	}

	if (lower === "write") {
		const path = readString(args, "path", "file_path") ?? readTitle(args) ?? "...";
		return { verb: "Wrote", detail: compactPath(path, cwd) };
	}

	if (lower === "grep" || lower === "find" || lower === "ls" || lower === "search") {
		const pattern = readString(args, "pattern", "query", "path") ?? readTitle(args) ?? ".";
		return { verb: "Explored", detail: truncateInline(pattern) };
	}

	if (lower === "web_search") {
		const query = readString(args, "query") ?? summarizeArray(args.queries) ?? "...";
		return { verb: "Searched", detail: truncateInline(query) };
	}

	if (lower === "fetch_content" || lower === "get_search_content") {
		const target = readString(args, "url", "path") ?? summarizeArray(args.urls) ?? "...";
		return { verb: "Fetched", detail: truncateInline(target) };
	}

	if (lower === "todo" || lower === "todo_complete_all") {
		const action = readString(args, "action", "op") ?? (lower === "todo_complete_all" ? "complete all" : "update");
		const subject = readString(args, "text", "title", "id");
		return {
			verb: "Todo",
			detail: truncateInline(subject ? `${action}: ${subject}` : action),
		};
	}

	if (DELEGATION_TOOLS.has(lower) || lower.includes("subagent") || lower === "bg_wait") {
		const agent =
			readString(args, "agent", "agentRole", "role", "name") ??
			readString(args, "task", "prompt", "action", "title") ??
			lower;
		return { verb: "Delegated", detail: truncateInline(agent) };
	}

	if (lower === "ask" || lower === "ask_user_question" || lower === "plan_mode_question") {
		return { verb: "Asked", detail: "user input" };
	}

	if (lower === "tool") {
		const target = readString(args, "tool", "title", "command") ?? "tool";
		return { verb: "Tool", detail: truncateInline(target) };
	}

	const firstVal =
		readString(args, "path", "url", "query", "command", "action", "name", "id", "prompt", "task", "claim", "title", "scope", "jobId", "reason") ??
		summarizeArray(args.queries ?? args.urls ?? args.paths ?? args.tools);
	return {
		verb: sentenceCase(lower.replace(/_/g, " ")),
		detail: firstVal ? truncateInline(firstVal) : "",
	};
}
