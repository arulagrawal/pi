import assert from "node:assert/strict";
import test from "node:test";
import {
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
	withImmediatePrefix,
} from "./delivery.ts";
import { createFakeCtx, createFakePi } from "../../test/support/fake-pi.ts";

import * as extension from "./index.ts";

function setup(options: { editorText?: string; idle?: boolean } = {}) {
	const fake = createFakePi();
	extension.default(fake.api);
	const holder = createFakeCtx(options);
	return { fake, holder, ctx: holder.ctx };
}

test("Enter while the model runs waits for the end of the turn", () => {
	assert.equal(routeStreamingInput({ source: "interactive", streamingBehavior: "steer" }), "queue");
	assert.equal(deliveryForRoute("queue"), "followUp");
});

test("Ctrl+Enter while the model runs goes to the next step", () => {
	assert.equal(routeStreamingInput({ source: "interactive", streamingBehavior: "followUp" }), "boundary");
	assert.equal(deliveryForRoute("boundary"), "steer");
});

test("idle input and input from other sources keep their own behaviour", () => {
	assert.equal(routeStreamingInput({ source: "interactive", streamingBehavior: undefined }), "pass");
	assert.equal(routeStreamingInput({ source: "extension", streamingBehavior: "steer" }), "pass");
	assert.equal(routeStreamingInput({ source: "rpc", streamingBehavior: "followUp" }), "pass");
});

test("pending counts track queued and next-step messages", () => {
	let counts = EMPTY_COUNTS;
	counts = countRoute(counts, "queue");
	counts = countRoute(counts, "queue");
	counts = countRoute(counts, "boundary");
	assert.deepEqual(counts, { queued: 2, boundary: 1 });

	counts = countDelivery(counts);
	assert.deepEqual(counts, { queued: 2, boundary: 0 });
	counts = countDelivery(counts);
	assert.deepEqual(counts, { queued: 1, boundary: 0 });
});

test("delivery never drops below zero", () => {
	assert.deepEqual(countDelivery(EMPTY_COUNTS), EMPTY_COUNTS);
});

test("the queue notice says nothing was sent yet and names the send-now key", () => {
	const one = formatQueueNotice({ queued: 1, boundary: 0 });
	assert.match(one, /1 message waiting for the model/);
	assert.match(one, /not sent yet/);
	assert.match(one, /ctrl\+q/);

	const both = formatQueueNotice({ queued: 2, boundary: 1 });
	assert.match(both, /2 messages waiting for the model/);
	assert.match(both, /1 message for the next step/);
});

test("the immediate prefix is added once", () => {
	const once = withImmediatePrefix("stop");
	assert.equal(once, `${IMMEDIATE_PREFIX} stop`);
	assert.equal(withImmediatePrefix(once), once);
	assert.equal(withImmediatePrefix("/compact"), "/compact");
});

test("images travel with the text as content parts", () => {
	const image = { type: "image" as const, data: "abc", mimeType: "image/png" };
	assert.deepEqual(buildUserContent("look", [image]), [{ type: "text", text: "look" }, image]);
	assert.equal(buildUserContent("look", undefined), "look");
	assert.equal(buildUserContent("look", []), "look");
});

test("the delivery note tells the model that marked messages interrupted it", () => {
	const block = buildDeliveryPromptBlock();
	assert.match(block, /MESSAGE DELIVERY/);
	assert.match(block, new RegExp(IMMEDIATE_PREFIX.replace(/[[\]]/g, "\\$&")));
	assert.match(block, /superseded/);
});

test("Enter is intercepted and re-queued as a follow-up", async () => {
	const { fake, holder, ctx } = setup();

	const results = await fake.fireEvent(
		"input",
		{ type: "input", text: "hold on", source: "interactive", streamingBehavior: "steer" },
		ctx,
	);

	assert.deepEqual(results, [{ action: "handled" }]);
	assert.equal(fake.userMessages.length, 1);
	assert.equal(fake.userMessages[0]?.text, "hold on");
	assert.deepEqual(fake.userMessages[0]?.options, { deliverAs: "followUp", expandPromptTemplates: true });
	assert.match(holder.notifications.at(-1)?.message ?? "", /not sent yet/);
});

test("Ctrl+Enter is intercepted and re-queued for the next step", async () => {
	const { fake, ctx } = setup();

	await fake.fireEvent(
		"input",
		{ type: "input", text: "also check logs", source: "interactive", streamingBehavior: "followUp" },
		ctx,
	);

	assert.equal(fake.userMessages.length, 1);
	assert.deepEqual(fake.userMessages[0]?.options, { deliverAs: "steer", expandPromptTemplates: true });
});

test("idle prompts and extension-sourced prompts pass through untouched", async () => {
	const { fake, ctx } = setup();

	const idle = await fake.fireEvent(
		"input",
		{ type: "input", text: "hello", source: "interactive", streamingBehavior: undefined },
		ctx,
	);
	const fromExtension = await fake.fireEvent(
		"input",
		{ type: "input", text: "hello", source: "extension", streamingBehavior: "steer" },
		ctx,
	);

	assert.deepEqual(idle, [undefined]);
	assert.deepEqual(fromExtension, [undefined]);
	assert.equal(fake.userMessages.length, 0);
});

test("a delivered queued message stops counting as pending", async () => {
	const { fake, holder, ctx } = setup();
	await fake.fireEvent(
		"input",
		{ type: "input", text: "hold on", source: "interactive", streamingBehavior: "steer" },
		ctx,
	);

	await fake.fireEvent("message_start", { type: "message_start", message: { role: "user", content: "hold on" } }, ctx);

	holder.editorState.idle = false;
	await fake.fireShortcut("ctrl+q", holder.ctx);
	assert.equal(holder.editorState.aborts, 0);
	assert.match(holder.notifications.at(-1)?.message ?? "", /Nothing to send now/);
});

test("ctrl+q sends the typed message when the model is idle", async () => {
	const { fake, holder } = setup({ editorText: "  new plan  ", idle: true });

	await fake.fireShortcut("ctrl+q", holder.ctx);

	assert.equal(fake.userMessages.length, 1);
	assert.equal(fake.userMessages[0]?.text, "new plan");
	assert.equal(holder.editorState.text, "");
	assert.equal(holder.editorState.aborts, 0);
	assert.match(holder.notifications.at(-1)?.message ?? "", /Sent/);
});

test("ctrl+q interrupts the model and sends the queued text once the abort settles", async () => {
	const { fake, holder, ctx } = setup({ editorText: "hold on", idle: true });
	await fake.fireEvent(
		"input",
		{ type: "input", text: "hold on", source: "interactive", streamingBehavior: "steer" },
		ctx,
	);
	assert.match(holder.notifications.at(-1)?.message ?? "", /not sent yet/);

	// Aborting hands the queued text back to the editor; the typed text is already there.
	holder.editorState.text = "hold on";
	holder.editorState.idle = false;
	await fake.fireShortcut("ctrl+q", holder.ctx);

	assert.equal(holder.editorState.aborts, 1);
	assert.equal(fake.userMessages.length, 1, "the message waits for the abort to settle");

	await fake.fireEvent("agent_settled", { type: "agent_settled", aborted: true }, ctx);

	assert.equal(fake.userMessages.length, 2);
	assert.equal(fake.userMessages[1]?.text, `${IMMEDIATE_PREFIX} hold on`);
	assert.equal(holder.editorState.text, "");
	assert.match(holder.notifications.at(-1)?.message ?? "", /Interrupted the model and sent now/);
});

test("a pending interrupt send survives until the agent settles", async () => {
	const { fake, holder, ctx } = setup({ editorText: "keep me", idle: false });

	await fake.fireShortcut("ctrl+q", holder.ctx);
	assert.equal(holder.editorState.aborts, 1);
	assert.equal(fake.userMessages.length, 0);

	// Settling is the only trigger; the editor still holds the message and it is sent now.
	await fake.fireEvent("agent_settled", { type: "agent_settled", aborted: true }, ctx);

	assert.equal(fake.userMessages.length, 1);
	assert.equal(fake.userMessages[0]?.text, `${IMMEDIATE_PREFIX} keep me`);
	assert.equal(holder.editorState.text, "");
	assert.match(holder.notifications.at(-1)?.message ?? "", /Interrupted the model and sent now/);
});

test("a new session clears a pending interrupt send", async () => {
	const { fake, holder, ctx } = setup({ editorText: "dropped on purpose", idle: false });

	await fake.fireShortcut("ctrl+q", holder.ctx);
	assert.equal(holder.editorState.aborts, 1);

	await fake.fireEvent("session_start", {}, ctx);
	await fake.fireEvent("agent_settled", { type: "agent_settled", aborted: false }, ctx);

	assert.equal(fake.userMessages.length, 0, "a new session must not revive the pending send");
	assert.doesNotMatch(holder.notifications.at(-1)?.message ?? "", /Interrupted the model and sent now/);
});

test("ctrl+q sends a slash command without the interrupt prefix", async () => {
	const { fake, holder, ctx } = setup({ editorText: "/compact", idle: false });

	await fake.fireShortcut("ctrl+q", holder.ctx);
	assert.equal(holder.editorState.aborts, 1);
	assert.equal(fake.userMessages.length, 0);

	await fake.fireEvent("agent_settled", { type: "agent_settled", aborted: true }, ctx);

	assert.equal(fake.userMessages.length, 1);
	assert.equal(fake.userMessages[0]?.text, "/compact");
});

test("ctrl+q does nothing when there is nothing to send", async () => {
	const { fake, holder } = setup({ editorText: "", idle: true });

	await fake.fireShortcut("ctrl+q", holder.ctx);
	assert.equal(fake.userMessages.length, 0);
	assert.match(holder.notifications.at(-1)?.message ?? "", /Nothing to send/);
});

test("ctrl+q does not abort the model when nothing is queued or typed", async () => {
	const { fake, holder } = setup({ editorText: "", idle: false });

	await fake.fireShortcut("ctrl+q", holder.ctx);
	assert.equal(holder.editorState.aborts, 0);
	assert.equal(fake.userMessages.length, 0);
	assert.match(holder.notifications.at(-1)?.message ?? "", /Nothing to send now/);
});

test("the delivery note reaches the model as a hidden context message", async () => {
	const { fake, ctx } = setup();

	const [result] = (await fake.fireEvent("before_agent_start", { messageType: "user", prompt: "hi" }, ctx)) as [
		{ message: { customType: string; display: boolean; content: string } },
	];

	assert.equal(result.message.customType, DELIVERY_CONTEXT_TYPE);
	assert.equal(result.message.display, false);
	assert.match(result.message.content, /MESSAGE DELIVERY/);
});

test("the delivery note is attached to external harness turns too", async () => {
	for (const model of [
		{ provider: "antigravity", id: "gemini-4-neon" },
		{ provider: "claude-bridge", id: "claude-sonnet-5-5" },
	]) {
		const fake = createFakePi();
		extension.default(fake.api);
		const holder = createFakeCtx({ model });

		const [result] = (await fake.fireEvent(
			"before_agent_start",
			{ messageType: "user", prompt: "hi" },
			holder.ctx,
		)) as [{ message: { customType: string; display: boolean; content: string } }];

		assert.ok(result, `${model.provider} must receive the delivery note`);
		assert.equal(result.message.customType, DELIVERY_CONTEXT_TYPE);
		assert.equal(result.message.display, false);
		assert.match(result.message.content, /MESSAGE DELIVERY/);
	}
});

test("the delivery note is not attached to non-user turns", async () => {
	const { fake, ctx } = setup();
	const results = await fake.fireEvent("before_agent_start", { messageType: "custom" }, ctx);
	assert.deepEqual(results, [undefined]);
});

test("settling drops whatever was still counted as pending", async () => {
	const { fake, holder, ctx } = setup();
	await fake.fireEvent(
		"input",
		{ type: "input", text: "hold on", source: "interactive", streamingBehavior: "steer" },
		ctx,
	);

	await fake.fireEvent("agent_settled", { type: "agent_settled", aborted: false }, ctx);

	holder.editorState.idle = false;
	await fake.fireShortcut("ctrl+q", holder.ctx);
	assert.equal(holder.editorState.aborts, 0);
	assert.match(holder.notifications.at(-1)?.message ?? "", /Nothing to send now/);
});

test("the delivery note is injected once per session, skipped without UI, and refreshed after compaction", async () => {
	const { fake, ctx } = setup();
	const first = await fake.fireEvent("before_agent_start", { messageType: "user", prompt: "one" }, ctx);
	assert.equal((first[0] as { message?: { customType?: string } })?.message?.customType, DELIVERY_CONTEXT_TYPE);

	const second = await fake.fireEvent("before_agent_start", { messageType: "user", prompt: "two" }, ctx);
	assert.deepEqual(second, [undefined]);

	await fake.fireEvent("session_compact", {}, ctx);
	const afterCompact = await fake.fireEvent("before_agent_start", { messageType: "user", prompt: "three" }, ctx);
	assert.equal((afterCompact[0] as { message?: { customType?: string } })?.message?.customType, DELIVERY_CONTEXT_TYPE);

	// Rewinding via /tree to a branch without the delivery note re-enables injection.
	await fake.fireEvent("session_tree", {}, ctx);
	const afterTree = await fake.fireEvent("before_agent_start", { messageType: "user", prompt: "four" }, ctx);
	assert.equal((afterTree[0] as { message?: { customType?: string } })?.message?.customType, DELIVERY_CONTEXT_TYPE);

	const headless = createFakeCtx({ hasUI: false });
	const headlessFake = createFakePi();
	extension.default(headlessFake.api);
	const headlessRes = await headlessFake.fireEvent("before_agent_start", { messageType: "user", prompt: "subagent" }, headless.ctx);
	assert.deepEqual(headlessRes, [undefined]);
});
