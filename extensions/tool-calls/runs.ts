/**
 * Folds runs of consecutive tool calls into groups the transcript can draw as one
 * row. A tool row's renderer only sees its own call, so the group has to be
 * derived from the session branch: the calls, their results, and what sits
 * between them.
 */

export interface SessionEntryLike {
	readonly type?: string;
	readonly message?: {
		readonly role?: string;
		readonly content?: unknown;
		readonly toolCallId?: string;
		readonly isError?: boolean;
	};
}

export interface ToolRunMember {
	readonly toolCallId: string;
	readonly args: unknown;
}

export interface ToolRun {
	readonly toolName: string;
	readonly members: readonly ToolRunMember[];
}

interface Call {
	readonly id: string;
	readonly name: string;
	readonly args: unknown;
}

type Part = Record<string, unknown>;

function partsOf(content: unknown): readonly Part[] {
	if (!Array.isArray(content)) return [];
	return content.filter((value): value is Part => typeof value === "object" && value !== null);
}

function isToolCall(part: Part): part is Part & { id: string; name: string } {
	return part.type === "toolCall" && typeof part.id === "string" && typeof part.name === "string";
}

function hasVisibleText(parts: readonly Part[]): boolean {
	return parts.some((part) => part.type === "text" && typeof part.text === "string" && part.text.trim() !== "");
}

function hasImage(parts: readonly Part[]): boolean {
	return parts.some((part) => part.type === "image");
}

/**
 * Returns only the runs worth folding, which is two or more calls. A single call
 * keeps its own row. Runs break on anything the user or the assistant said, on a
 * failed call, on a call that has not finished, and on a call that returned an
 * image, because those stay visible on their own.
 */
export function groupToolRuns(entries: readonly SessionEntryLike[]): ToolRun[] {
	const calls: Call[] = [];
	const startsRun = new Set<string>();
	const finished = new Set<string>();
	const unusable = new Set<string>();
	let boundary = true;

	for (const entry of entries) {
		if (entry.type !== "message" || !entry.message) continue;
		const message = entry.message;

		if (message.role === "toolResult") {
			if (typeof message.toolCallId !== "string") continue;
			const parts = partsOf(message.content);
			if (message.isError === true || hasImage(parts)) unusable.add(message.toolCallId);
			else finished.add(message.toolCallId);
			continue;
		}

		if (message.role !== "assistant") {
			boundary = true;
			continue;
		}

		const parts = partsOf(message.content);
		if (hasVisibleText(parts)) boundary = true;
		for (const part of parts) {
			if (!isToolCall(part)) continue;
			calls.push({ id: part.id, name: part.name, args: part.arguments });
			if (boundary) startsRun.add(part.id);
			boundary = false;
		}
	}

	const runs: ToolRun[] = [];
	let current: { toolName: string; members: ToolRunMember[] } | undefined;
	const flush = () => {
		if (current && current.members.length > 1) runs.push({ toolName: current.toolName, members: current.members });
		current = undefined;
	};

	for (const call of calls) {
		const usable = finished.has(call.id) && !unusable.has(call.id);
		if (!usable) {
			flush();
			continue;
		}
		if (!current || current.toolName !== call.name || startsRun.has(call.id)) {
			flush();
			current = { toolName: call.name, members: [] };
		}
		current.members.push({ toolCallId: call.id, args: call.args });
	}
	flush();
	return runs;
}