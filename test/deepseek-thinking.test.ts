import assert from "node:assert/strict";
import test from "node:test";
import {
	DeepSeekThinkingTracker,
	extractThinkingRuns,
	HIDDEN_THINKING_LABEL,
	isDeepSeekModel,
} from "../src/deepseek-thinking.ts";
import deepseekThinkingExtension from "../extensions/deepseek-thinking.ts";
import type {
	ExtensionAPI,
	MarkdownTransformContext,
	MarkdownTransformer,
	MarkdownTransformerOptions,
} from "@earendil-works/pi-coding-agent";
import { Markdown, type MarkdownTheme } from "@earendil-works/pi-tui";

const PLAIN_MARKDOWN_THEME: MarkdownTheme = {
	heading: (t) => t,
	link: (t) => t,
	linkUrl: (t) => t,
	code: (t) => t,
	codeBlock: (t) => t,
	codeBlockBorder: (t) => t,
	quote: (t) => t,
	quoteBorder: (t) => t,
	hr: (t) => t,
	listBullet: (t) => t,
	bold: (t) => t,
	italic: (t) => t,
	strikethrough: (t) => t,
	underline: (t) => t,
};

test("isDeepSeekModel matches cpa-deepseek and direct deepseek models only", () => {
	assert.equal(isDeepSeekModel({ provider: "cpa-deepseek", model: "deepseek-v4-pro" }), true);
	assert.equal(isDeepSeekModel({ provider: "cpa-deepseek", model: "deepseek-v4.1-flash" }), true);
	assert.equal(isDeepSeekModel({ provider: "deepseek", model: "deepseek-reasoner" }), true);
	assert.equal(isDeepSeekModel({ provider: "openrouter", model: "deepseek/deepseek-r1" }), true);

	assert.equal(isDeepSeekModel({ provider: "claude-bridge", model: "claude-sonnet-5-5" }), false);
	assert.equal(isDeepSeekModel({ provider: "antigravity", model: "gemini-4-neon" }), false);
	assert.equal(isDeepSeekModel({ provider: "openai-codex", model: "gpt-6-codex" }), false);
	assert.equal(isDeepSeekModel({ provider: "cpa-zlm", model: "glm-5.3" }), false);
	assert.equal(isDeepSeekModel(undefined), false);
});

test("extractThinkingRuns joins consecutive thinking blocks and splits around text or tool calls", () => {
	const runs = extractThinkingRuns([
		{ type: "thinking", thinking: "  first step  " },
		{ type: "thinking", thinking: "second step\n" },
		{ type: "text", text: "visible reply" },
		{ type: "thinking", thinking: "   " },
		{ type: "thinking", thinking: "after tool" },
	]);
	assert.deepEqual(runs, ["first step\n\nsecond step", "after tool"]);
});

test("DeepSeekThinkingTracker preserves per-message visibility across model switches", () => {
	const tracker = new DeepSeekThinkingTracker();
	const deepSeekModel = { provider: "cpa-deepseek", model: "deepseek-v4-pro" };
	const claudeModel = { provider: "claude-bridge", model: "claude-sonnet-5-5" };

	tracker.resetSession(deepSeekModel);
	tracker.onAssistantMessageStart(deepSeekModel);
	const deepSeekCot = "Long internal DeepSeek reasoning chain.";
	assert.equal(
		tracker.transformThinkingMarkdown(deepSeekCot, { isStreaming: true }),
		HIDDEN_THINKING_LABEL,
	);
	tracker.onAssistantMessageEnd(deepSeekModel, [{ type: "thinking", thinking: deepSeekCot }]);

	// Switch to Claude in the same session: old DeepSeek message stays hidden, new Claude thinking stays visible.
	tracker.setActiveModel(claudeModel);
	assert.equal(
		tracker.transformThinkingMarkdown(deepSeekCot, { isStreaming: false }),
		HIDDEN_THINKING_LABEL,
	);

	const claudeCot = "Short Claude summary thought.";
	tracker.onAssistantMessageStart(claudeModel);
	assert.equal(
		tracker.transformThinkingMarkdown(claudeCot, { isStreaming: true }),
		claudeCot,
	);
	tracker.onAssistantMessageEnd(claudeModel, [{ type: "thinking", thinking: claudeCot }]);

	// Switch back to DeepSeek: old Claude message stays visible.
	tracker.setActiveModel(deepSeekModel);
	assert.equal(
		tracker.transformThinkingMarkdown(claudeCot, { isStreaming: false }),
		claudeCot,
	);
});

test("deepseekThinkingExtension wires events and hides DeepSeek thinking in Markdown rendering", () => {
	const handlers = new Map<string, Array<(event: any, ctx: any) => void>>();
	const transformers: Array<{ transformer: MarkdownTransformer; options?: MarkdownTransformerOptions }> = [];

	const api = {
		on(event: string, handler: (event: any, ctx: any) => void) {
			const list = handlers.get(event) ?? [];
			list.push(handler);
			handlers.set(event, list);
			return () => {};
		},
		registerMarkdownTransformer(
			transformer: MarkdownTransformer,
			options?: MarkdownTransformerOptions,
		) {
			transformers.push({ transformer, options });
		},
	} as unknown as ExtensionAPI;

	deepseekThinkingExtension(api);

	assert.equal(transformers.length, 1);
	assert.deepEqual(transformers[0]?.options?.messageTypes, ["assistant-thinking"]);
	const transform = transformers[0]!.transformer;

	const persistedEntries = new Map<string, unknown>([
		[
			"entry-ds",
			{
				type: "message",
				id: "entry-ds",
				message: {
					role: "assistant",
					provider: "cpa-deepseek",
					model: "deepseek-v4.1-flash",
					content: [{ type: "thinking", thinking: "Persisted DeepSeek chain" }],
				},
			},
		],
		[
			"entry-claude",
			{
				type: "message",
				id: "entry-claude",
				message: {
					role: "assistant",
					provider: "claude-bridge",
					model: "claude-sonnet-5-5",
					content: [{ type: "thinking", thinking: "Persisted Claude thought" }],
				},
			},
		],
	]);

	const makeCtx = (provider: string, id: string) => ({
		model: { provider, id },
		sessionManager: {
			getEntry: (entryId: string) => persistedEntries.get(entryId),
		},
	});

	const emit = (event: string, payload: unknown, ctx: unknown) => {
		for (const fn of handlers.get(event) ?? []) {
			fn(payload, ctx);
		}
	};

	const renderThinking = (markdown: string, context: MarkdownTransformContext): string => {
		const md = new Markdown(markdown, 0, 0, PLAIN_MARKDOWN_THEME, undefined, {
			transform: (text, availableWidth) => transform(text, { ...context, availableWidth }),
		});
		return md.render(80).join("\n").trim();
	};

	// Startup with Claude: persisted DeepSeek entry is hidden, persisted Claude entry is visible.
	emit("session_start", { type: "session_start", reason: "resume" }, makeCtx("claude-bridge", "claude-sonnet-5-5"));

	assert.equal(
		renderThinking("Persisted DeepSeek chain", {
			messageType: "assistant-thinking",
			isStreaming: false,
			availableWidth: 80,
			messageId: "entry-ds",
		}),
		HIDDEN_THINKING_LABEL,
	);
	assert.equal(
		renderThinking("Persisted Claude thought", {
			messageType: "assistant-thinking",
			isStreaming: false,
			availableWidth: 80,
			messageId: "entry-claude",
		}),
		"Persisted Claude thought",
	);

	// Select DeepSeek and stream a live assistant message.
	const dsCtx = makeCtx("cpa-deepseek", "deepseek-v4-pro");
	emit(
		"model_select",
		{ type: "model_select", model: dsCtx.model, previousModel: undefined, source: "set" },
		dsCtx,
	);
	emit(
		"message_start",
		{
			type: "message_start",
			message: { role: "assistant", provider: "cpa-deepseek", model: "deepseek-v4-pro", content: [] },
		},
		dsCtx,
	);

	const liveDeepSeekRendered = renderThinking("Verbose DeepSeek reasoning paragraph.", {
		messageType: "assistant-thinking",
		isStreaming: true,
		availableWidth: 80,
	});
	assert.equal(liveDeepSeekRendered, HIDDEN_THINKING_LABEL);
	assert.doesNotMatch(liveDeepSeekRendered, /Verbose DeepSeek/);

	// Non-thinking surfaces are never altered even when DeepSeek is active.
	assert.equal(
		transform("Normal assistant reply.", {
			messageType: "assistant",
			isStreaming: false,
			availableWidth: 80,
		}),
		"Normal assistant reply.",
	);
});
