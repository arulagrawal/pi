import type { ImageContent, TextContent } from "@earendil-works/pi-ai";

/**
 * How a submit that happens while the model is running reaches the model.
 *
 * - `pass`     is left to Pi (idle submits, RPC, other extensions).
 * - `queue`    waits until the running turn finishes (default for Enter).
 * - `boundary` is inserted at the next tool or request boundary, without ending the turn.
 */
export type SubmitRoute = "pass" | "queue" | "boundary";

/** Leading marker for a message that interrupted a running turn. */
export const IMMEDIATE_PREFIX = "[sent immediately]";

/** Custom message type carrying the delivery note to the model. */
export const DELIVERY_CONTEXT_TYPE = "message-delivery-context";

export const BOUNDARY_KEY = "ctrl+enter";
export const SEND_NOW_KEY = "ctrl+q";

export interface StreamingInput {
	readonly source: string;
	readonly streamingBehavior?: "steer" | "followUp" | undefined;
}

/**
 * Map a keybinding to its delivery route.
 *
 * Interactive Enter arrives as `steer` and Ctrl+Enter as `followUp`, so the two
 * swap: Enter defers to the end of the turn, Ctrl+Enter inserts mid-turn. Input
 * from other sources (extensions, RPC) keeps whatever behaviour it asked for.
 */
export function routeStreamingInput(input: StreamingInput): SubmitRoute {
	if (input.source !== "interactive") return "pass";
	if (input.streamingBehavior === "steer") return "queue";
	if (input.streamingBehavior === "followUp") return "boundary";
	return "pass";
}

export function deliveryForRoute(route: Exclude<SubmitRoute, "pass">): "steer" | "followUp" {
	return route === "queue" ? "followUp" : "steer";
}

export interface QueueCounts {
	readonly queued: number;
	readonly boundary: number;
}

export const EMPTY_COUNTS: QueueCounts = { queued: 0, boundary: 0 };

export function countRoute(counts: QueueCounts, route: SubmitRoute): QueueCounts {
	if (route === "queue") return { ...counts, queued: counts.queued + 1 };
	if (route === "boundary") return { ...counts, boundary: counts.boundary + 1 };
	return counts;
}

/** Drop one delivered message, preferring the older `boundary` entry. */
export function countDelivery(counts: QueueCounts): QueueCounts {
	if (counts.boundary > 0) return { ...counts, boundary: counts.boundary - 1 };
	if (counts.queued > 0) return { ...counts, queued: counts.queued - 1 };
	return counts;
}

function plural(count: number, noun: string): string {
	return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/**
 * Spoken immediately when a message is held back, so nobody mistakes it for sent.
 */
export function formatQueueNotice(counts: QueueCounts): string {
	const parts: string[] = [];
	if (counts.queued > 0) parts.push(`${plural(counts.queued, "message")} waiting for the model`);
	if (counts.boundary > 0) parts.push(`${plural(counts.boundary, "message")} for the next step`);
	return `${parts.join(", ")} · not sent yet · ${SEND_NOW_KEY} sends now`;
}

/**
 * Mark text as having interrupted a running turn. Already-marked text is left
 * alone, and a slash command keeps its leading `/` so pi still runs it as a
 * command instead of sending it as a prompt.
 */
export function withImmediatePrefix(text: string): string {
	const body = text.trim();
	if (body.startsWith("/") || body.startsWith(IMMEDIATE_PREFIX)) return body;
	return `${IMMEDIATE_PREFIX} ${body}`;
}

export function buildUserContent(
	text: string,
	images: readonly ImageContent[] | undefined,
): string | (TextContent | ImageContent)[] {
	if (!images || images.length === 0) return text;
	return [{ type: "text", text }, ...images];
}

/**
 * Note for the model: deferred messages appear after a delay, and an interrupted
 * turn never finished. Without this it reads a late message as if it were
 * answered already.
 */
export function buildDeliveryPromptBlock(): string {
	return [
		"[MESSAGE DELIVERY]",
		"A user message that arrives while you are working may reach you late:",
		"either after your turn finishes, or at a tool boundary.",
		`A message starting with "${IMMEDIATE_PREFIX}" cut your previous response short,`,
		"so treat that unfinished work as superseded and re-read the message before continuing.",
		"A message with no marker may still have been written before you finished.",
	].join(" ");
}
