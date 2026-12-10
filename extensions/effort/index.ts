import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { EFFORT_LEVELS, type EffortLevel, parseEffortLevel } from "../../lib/effort.ts";

/** Levels the active model accepts, or every level when no model is selected. */
function supportedLevels(ctx: ExtensionContext): readonly EffortLevel[] {
	if (!ctx.model) return EFFORT_LEVELS;
	const supported = getSupportedThinkingLevels(ctx.model);
	const levels = EFFORT_LEVELS.filter((level) => supported.includes(level));
	return levels.length > 0 ? levels : EFFORT_LEVELS;
}

/** `/effort [level]`: set the reasoning effort directly or pick it from the levels the model supports. */
export default function effortExtension(pi: ExtensionAPI): void {
	pi.registerCommand("effort", {
		description: "Set or pick reasoning effort level (off, minimal, low, medium, high, xhigh, max)",
		handler: async (args, ctx) => {
			const supported = supportedLevels(ctx);
			const requested = args.trim();

			const apply = (level: EffortLevel): void => {
				pi.setThinkingLevel(level);
				ctx.ui.notify(`Effort set to ${pi.getThinkingLevel()}.`, "info");
			};

			if (requested) {
				const level = parseEffortLevel(requested);
				if (level) apply(level);
				else ctx.ui.notify(`Unknown effort '${requested}'. Use: ${supported.join(", ")}.`, "warning");
				return;
			}

			const current = pi.getThinkingLevel();
			if (!ctx.hasUI) {
				ctx.ui.notify(`Current effort: ${current} (available: ${supported.join(", ")})`, "info");
				return;
			}
			const choice = await ctx.ui.select(
				`Select effort (current: ${current})`,
				supported.map((level) => (level === current ? `${level} (current)` : level)),
			);
			const level = choice ? parseEffortLevel(choice.replace(/\s+\(current\)$/, "")) : undefined;
			if (level) apply(level);
		},
	});
}
