import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
	DeepSeekThinkingTracker,
	type ModelIdentity,
} from "../src/deepseek-thinking.ts";

function modelIdentityFromContext(ctx: ExtensionContext | undefined): ModelIdentity | undefined {
	if (!ctx?.model) return undefined;
	return { provider: ctx.model.provider, model: ctx.model.id };
}

function modelIdentityFromAssistantMessage(message: unknown): ModelIdentity | undefined {
	if (typeof message !== "object" || message === null) return undefined;
	if (!("role" in message) || message.role !== "assistant") return undefined;
	const provider = "provider" in message && typeof message.provider === "string" ? message.provider : undefined;
	const model = "model" in message && typeof message.model === "string" ? message.model : undefined;
	if (!provider && !model) return undefined;
	return { provider, model };
}

function contentFromAssistantMessage(message: unknown): readonly unknown[] {
	if (typeof message !== "object" || message === null) return [];
	if (!("role" in message) || message.role !== "assistant") return [];
	if (!("content" in message) || !Array.isArray(message.content)) return [];
	return message.content;
}

export default function deepseekThinkingExtension(pi: ExtensionAPI): void {
	const tracker = new DeepSeekThinkingTracker();
	let sessionManager: ExtensionContext["sessionManager"] | undefined;

	const syncContext = (ctx: ExtensionContext, reset: boolean): void => {
		sessionManager = ctx.sessionManager;
		const identity = modelIdentityFromContext(ctx);
		if (reset) {
			tracker.resetSession(identity);
		} else {
			tracker.setActiveModel(identity);
		}
	};

	const lookupPersistedModel = (messageId: string | undefined): ModelIdentity | undefined => {
		if (!messageId || !sessionManager) return undefined;
		const entry = sessionManager.getEntry(messageId);
		if (!entry || entry.type !== "message") return undefined;
		return modelIdentityFromAssistantMessage(entry.message);
	};

	pi.on("session_start", (_event, ctx) => {
		syncContext(ctx, true);
	});

	pi.on("session_tree", (_event, ctx) => {
		syncContext(ctx, false);
	});

	pi.on("model_select", (event, ctx) => {
		sessionManager = ctx.sessionManager;
		tracker.setActiveModel({ provider: event.model.provider, model: event.model.id });
	});

	pi.on("message_start", (event, ctx) => {
		sessionManager = ctx.sessionManager;
		if (event.message.role !== "assistant") return;
		const identity = modelIdentityFromAssistantMessage(event.message) ?? modelIdentityFromContext(ctx);
		tracker.onAssistantMessageStart(identity);
	});

	pi.on("message_end", (event, ctx) => {
		sessionManager = ctx.sessionManager;
		if (event.message.role !== "assistant") return;
		const identity = modelIdentityFromAssistantMessage(event.message) ?? modelIdentityFromContext(ctx);
		tracker.onAssistantMessageEnd(identity, contentFromAssistantMessage(event.message));
	});

	pi.registerMarkdownTransformer(
		(markdown, context) => {
			if (context.messageType !== "assistant-thinking") return markdown;
			return tracker.transformThinkingMarkdown(markdown, {
				isStreaming: context.isStreaming,
				persistedModel: lookupPersistedModel(context.messageId),
			});
		},
		{ messageTypes: ["assistant-thinking"] },
	);
}
