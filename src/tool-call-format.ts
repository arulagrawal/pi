import { basename, relative } from "node:path";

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

function compactPath(rawPath: string, cwd: string): string {
	const trimmed = rawPath.trim();
	if (!trimmed) return "";
	if (cwd && trimmed.startsWith(`${cwd}/`)) {
		const rel = relative(cwd, trimmed);
		if (rel && rel.length <= MAX_DETAIL_LEN) return rel;
	}
	if (trimmed.length <= MAX_DETAIL_LEN) return trimmed;
	return basename(trimmed);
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

function summarizeArray(value: unknown): string | undefined {
	if (!Array.isArray(value) || value.length === 0) return undefined;
	const preview = value
		.slice(0, 2)
		.map((item) => (typeof item === "string" ? `"${truncateInline(item, 28)}"` : String(item)))
		.join(" · ");
	return value.length > 2 ? `${value.length} items: ${preview}` : preview;
}

export function formatToolCallSummary(
	toolName: string,
	rawArgs: unknown,
	cwd: string,
): ToolCallSummary {
	const args = isRecord(rawArgs) ? rawArgs : {};
	const lower = toolName.toLowerCase();

	if (lower === "bash" || lower === "powershell") {
		const cmd = readString(args, "command", "cmd") ?? "...";
		return { verb: "Ran", detail: truncateInline(cmd) };
	}

	if (lower === "read") {
		const path = readString(args, "path", "file_path") ?? "...";
		const offset = typeof args.offset === "number" ? args.offset : undefined;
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
		const path = readString(args, "path", "file_path") ?? "...";
		return { verb: "Edited", detail: compactPath(path, cwd) };
	}

	if (lower === "write") {
		const path = readString(args, "path", "file_path") ?? "...";
		return { verb: "Wrote", detail: compactPath(path, cwd) };
	}

	if (lower === "grep" || lower === "find" || lower === "ls") {
		const pattern = readString(args, "pattern", "query", "path") ?? ".";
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

	if (lower.includes("subagent") || lower === "bg_wait") {
		const agent = readString(args, "agent", "role", "name") ?? readString(args, "task", "prompt") ?? lower;
		return { verb: "Delegated", detail: truncateInline(agent) };
	}

	if (lower === "ask" || lower === "plan_mode_question") {
		return { verb: "Asked", detail: "user input" };
	}

	const firstVal =
		readString(args, "path", "url", "query", "command", "action", "name", "id") ??
		summarizeArray(args.queries ?? args.urls ?? args.paths ?? args.tools);
	return {
		verb: toolName.replace(/_/g, " "),
		detail: firstVal ? truncateInline(firstVal) : "",
	};
}
