import { type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Key } from "@earendil-works/pi-tui";
import { isExternalHarnessProvider } from "../../lib/external-harness.ts";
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
	routeStreamingInput,
	SEND_NOW_KEY,
	withImmediatePrefix,
	type QueueCounts,
} from "./delivery.ts";

function pendingTotal(counts: QueueCounts): number {
	return counts.queued + counts.boundary;
}

/**
 * A Ctrl+Q interrupt send is pending from the abort until the agent settles.
 * The abort returns queued messages to the editor, so the flush there sends
 * the editor text, typed and queued alike, as one interrupted turn.
 */
type InterruptSend =
	| { readonly status: "idle" }
	| { readonly status: "awaiting-settle" };

export default function messageDeliveryExtension(pi: ExtensionAPI): void {
	let counts: QueueCounts = EMPTY_COUNTS;
	let interruptSend: InterruptSend = { status: "idle" };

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
		handler: (ctx) => {
			const typed = ctx.ui.getEditorText().trim();

			if (ctx.isIdle()) {
				if (!typed) {
					ctx.ui.notify("Nothing to send", "info");
					return;
				}
				ctx.ui.setEditorText("");
				pi.sendUserMessage(typed, { expandPromptTemplates: true });
				ctx.ui.notify("Sent", "info");
				return;
			}

			if (!typed && pendingTotal(counts) === 0) {
				ctx.ui.notify("Nothing to send now", "info");
				return;
			}

			interruptSend = { status: "awaiting-settle" };
			ctx.abort();
		},
	});

	// A delivered message leaves the queue, so the count drops exactly when the
	// model actually receives it.
	pi.on("message_start", async (event) => {
		if (event.message.role !== "user") return;
		counts = countDelivery(counts);
	});

	pi.on("agent_settled", async (_event, ctx) => {
		counts = EMPTY_COUNTS;
		if (interruptSend.status !== "awaiting-settle") return;
		interruptSend = { status: "idle" };

		const pending = ctx.ui.getEditorText().trim();
		if (!pending) {
			ctx.ui.notify("Nothing to send now", "info");
			return;
		}
		ctx.ui.setEditorText("");
		pi.sendUserMessage(withImmediatePrefix(pending), { expandPromptTemplates: true });
		ctx.ui.notify("Interrupted the model and sent now", "info");
	});

	pi.on("session_start", async () => {
		counts = EMPTY_COUNTS;
		interruptSend = { status: "idle" };
	});

	pi.on("before_agent_start", async (event, ctx) => {
		if (event.messageType !== "user") return;
		// External harnesses keep their own conversation; Pi's delivery note would be
		// glued into the user prompt as extra tokens instead of guiding a Pi model.
		if (isExternalHarnessProvider(ctx.model?.provider)) return;
		return {
			message: {
				customType: DELIVERY_CONTEXT_TYPE,
				content: buildDeliveryPromptBlock(),
				display: false,
			},
		};
	});
}
