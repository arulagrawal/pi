import { getAgentDir, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { parseEffortLevel } from "../modes/mode-state.ts";
import {
	readSessionDefaults,
	sessionDefaultsPath,
	writeSessionDefaults,
	type StoredModelRef,
} from "../../lib/session-defaults.ts";

/**
 * Keeps the selected model and reasoning effort across `/new`.
 *
 * `/new` builds a fresh runtime from the configured defaults, so the live
 * selection is remembered here whenever it changes and replayed on the
 * `session_start` that follows a new session.
 */
export default function sessionDefaultsExtension(pi: ExtensionAPI): void {
	const storePath = sessionDefaultsPath(getAgentDir());

	function rememberModel(model: StoredModelRef | undefined): void {
		if (!model) return;
		writeSessionDefaults(storePath, { model: { provider: model.provider, id: model.id } });
	}

	function rememberThinking(level: string | undefined): void {
		const parsed = parseEffortLevel(level ?? "");
		if (parsed) writeSessionDefaults(storePath, { thinkingLevel: parsed });
	}

	pi.on("model_select", async (event) => {
		rememberModel(event.model);
	});

	pi.on("thinking_level_select", async (event) => {
		rememberThinking(event.level);
	});

	pi.on("session_start", async (event, ctx) => {
		if (event.reason !== "new") {
			// Startup, resume, and fork land on the session's own selection. Track it
			// so a later /new replays what the user is actually running.
			rememberModel(ctx.model);
			rememberThinking(ctx.thinkingLevel);
			return;
		}

		const stored = readSessionDefaults(storePath);
		let restored = false;
		if (stored.model) {
			const model = ctx.modelRegistry.find(stored.model.provider, stored.model.id);
			if (model) restored = await pi.setModel(model);
		}
		if (stored.thinkingLevel) pi.setThinkingLevel(stored.thinkingLevel);
		if (!restored) rememberModel(ctx.model);
	});
}