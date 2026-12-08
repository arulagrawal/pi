import { type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Key } from "@earendil-works/pi-tui";
import {
	BOUNDARY_KEY,
	buildDeliveryPromptBlock,
	buildUserContent,
	countDelivery,
	countRoute,
	DELIVERY_CONTEXT_TYPE,
	deliveryForRoute,
	EMPTY_COUNTS,
	formatQueueNotice,
	IMMEDIATE_PREFIX,
	routeStreamingInput,
	SEND_NOW_KEY,
	type QueueCounts,
} from "../src/message-delivery.ts";

const IDLE_POLL_MS = 20;
const IDLE_TIMEOUT_MS = 10_000;

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function pendingTotal(counts: QueueCounts): number {
	return counts.queued + counts.boundary;
}

/**
 * Deliver the editor's text now, after stopping whatever the model is doing.
 *
 * Aborting returns any message pi had queued into the editor, so the editor
 * holds "queued messages, then whatever was being typed". Sending that text in
 * one new turn is what makes both a queued message and a freshly typed one
 * reach the model immediately.
 */
async function sendNow(
	pi: ExtensionAPI,
	ctx: ExtensionContext,
	counts: QueueCounts,
): Promise<{ counts: QueueCounts; interrupted: boolean; sent: boolean }> {
	const typed = ctx.ui.getEditorText().trim();

	if (ctx.isIdle()) {
		if (!typed) {
			ctx.ui.notify("Nothing to send", "info");
			return { counts, interrupted: false, sent: false };
		}
		ctx.ui.setEditorText("");
		pi.sendUserMessage(typed, { expandPromptTemplates: true });
		return { counts, interrupted: false, sent: true };
	}

	if (!typed && pendingTotal(counts) === 0) {
		ctx.ui.notify("Nothing to send now", "info");
		return { counts, interrupted: false, sent: false };
	}

	ctx.abort();
	const deadline = Date.now() + IDLE_TIMEOUT_MS;
	while (!ctx.isIdle() && Date.now() < deadline) await sleep(IDLE_POLL_MS);

	const pending = ctx.ui.getEditorText().trim();
	if (!pending) {
		ctx.ui.notify("Nothing to send now", "info");
		return { counts: EMPTY_COUNTS, interrupted: true, sent: false };
	}

	ctx.ui.setEditorText("");
	const text = pending.startsWith("/") ? pending : `${IMMEDIATE_PREFIX} ${pending}`;
	pi.sendUserMessage(text, { expandPromptTemplates: true });
	return { counts: EMPTY_COUNTS, interrupted: true, sent: true };
}

export default function messageDeliveryExtension(pi: ExtensionAPI): void {
	let counts: QueueCounts = EMPTY_COUNTS;

	pi.on("input", async (event, ctx) => {
		const route = routeStreamingInput(event);
		if (route === "pass") return;

		// Handled here, not forwarded: pi would otherwise deliver Enter at the
		// next boundary, which is what Alt+Enter is for now.
		counts = countRoute(counts, route);
		pi.sendUserMessage(buildUserContent(event.text, event.images), {
			deliverAs: deliveryForRoute(route),
			expandPromptTemplates: true,
		});
		ctx.ui.notify(formatQueueNotice(counts), "info");
		return { action: "handled" };
	});

	pi.registerShortcut(Key.ctrl("q"), {
		description: `Send the typed or queued message now, interrupting the model (${SEND_NOW_KEY}); Enter waits for the turn, ${BOUNDARY_KEY} goes to the next step`,
		handler: async (ctx) => {
			const result = await sendNow(pi, ctx, counts);
			counts = result.counts;
			if (result.sent) {
				ctx.ui.notify(result.interrupted ? "Interrupted the model and sent now" : "Sent", "info");
			}
		},
	});

	// A delivered message leaves the queue, so the count drops exactly when the
	// model actually receives it.
	pi.on("message_start", async (event) => {
		if (event.message.role !== "user") return;
		counts = countDelivery(counts);
	});

	pi.on("agent_settled", async () => {
		counts = EMPTY_COUNTS;
	});

	pi.on("session_start", async () => {
		counts = EMPTY_COUNTS;
	});

	pi.on("before_agent_start", async (event) => {
		if (event.messageType !== "user") return;
		return {
			message: {
				customType: DELIVERY_CONTEXT_TYPE,
				content: buildDeliveryPromptBlock(),
				display: false,
			},
		};
	});
}
