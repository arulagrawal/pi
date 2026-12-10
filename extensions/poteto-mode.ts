import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { getSupportedThinkingLevels, type TextContent } from "@earendil-works/pi-ai";
import {
	getAgentDir,
	type ExtensionAPI,
	type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { Key } from "@earendil-works/pi-tui";
import {
	buildPotetoPromptBlock,
	EFFORT_LEVELS,
	formatModeStatusText,
	isPlanModeEnabledInEntries,
	nextCycleMode,
	parseAgentMode,
	parseEffortLevel,
	selectPlanBackend,
	type AgentMode,
	type CycleMode,
	type EffortLevel,
	type ModeEntryData,
} from "../src/mode-state.ts";
import {
	readSessionDefaults,
	sessionDefaultsPath,
	writeSessionDefaults,
} from "../src/session-defaults.ts";

const MODE_STATUS_KEY = "mode";
const MODE_ENTRY_TYPE = "poteto-mode";
const MODE_CONTEXT_TYPE = "poteto-mode-context";
const POTETO_MARKER = "[POTETO MODE ACTIVE]";

function findPotetoSkillPath(agentDir: string): string | undefined {
	const home = homedir();
	const candidates = [
		join(agentDir, "git", "github.com", "arulagrawal", "pstack", "pi", "skills", "poteto-mode", "SKILL.md"),
		join(agentDir, "git", "github.com", "arulagrawal", "pstack", "skills", "poteto-mode", "SKILL.md"),
		join(agentDir, "skills", "poteto-mode", "SKILL.md"),
		join(home, ".agents", "skills", "poteto-mode", "SKILL.md"),
		join(home, ".gemini", "config", "plugins", "pstack", "skills", "poteto-mode", "SKILL.md"),
	];
	for (const candidate of candidates) {
		if (existsSync(candidate)) return candidate;
	}
	return undefined;
}

type LocalPlanState =
	| { readonly kind: "none" }
	| { readonly kind: "agy-active" }
	| { readonly kind: "pi-pending" };

export default function potetoModeExtension(pi: ExtensionAPI): void {
	const agentDir = getAgentDir();
	const defaultsPath = sessionDefaultsPath(agentDir);
	let activeMode: AgentMode = "normal";
	let planOverlay: LocalPlanState = { kind: "none" };
	let pstackSkillPath = findPotetoSkillPath(agentDir);

	pi.registerFlag("poteto", {
		description: "Start in poteto mode (pstack discipline, medium effort cap, single-thread default)",
		type: "boolean",
		default: false,
	});

	function syncStatus(ctx: ExtensionContext): void {
		const displayed: CycleMode = planOverlay.kind !== "none" ? "plan" : activeMode;
		ctx.ui.setStatus(MODE_STATUS_KEY, formatModeStatusText(displayed));
	}

	function persistMode(): void {
		const data: ModeEntryData = { mode: activeMode };
		pi.appendEntry(MODE_ENTRY_TYPE, data);
		writeSessionDefaults(defaultsPath, { mode: activeMode });
	}

	function currentCycleMode(ctx: ExtensionContext): CycleMode {
		if (selectPlanBackend(ctx.model?.provider) === "agy-native") {
			return planOverlay.kind === "agy-active" ? "plan" : activeMode;
		}
		if (planOverlay.kind === "pi-pending" || isPlanModeEnabledInEntries(ctx.sessionManager.getBranch())) {
			return "plan";
		}
		return activeMode;
	}

	function setPiPlanModeActive(enable: boolean): void {
		pi.sendUserMessage(enable ? "/plan start" : "/plan off", {
			expandPromptTemplates: true,
		});
	}

	function setAgyPlanModeActive(enable: boolean): void {
		pi.sendUserMessage(enable ? "/agy agent-mode plan" : "/agy agent-mode accept-edits", {
			expandPromptTemplates: true,
		});
	}

	function applyMode(next: AgentMode, ctx: ExtensionContext, announce: boolean): void {
		activeMode = next;
		pstackSkillPath = findPotetoSkillPath(agentDir);

		if (activeMode === "poteto") {
			const currentThinking = pi.getThinkingLevel();
			if (currentThinking === "xhigh" || currentThinking === "max") {
				pi.setThinkingLevel("medium");
			}
		}

		syncStatus(ctx);
		persistMode();

		if (announce) {
			const skillNote =
				activeMode === "poteto" && pstackSkillPath
					? ` (skill: ${pstackSkillPath})`
					: "";
			ctx.ui.notify(`Switched to ${activeMode} mode${skillNote}.`, "info");
		}
	}

	function transitionToCycleMode(target: CycleMode, ctx: ExtensionContext): void {
		const backend = selectPlanBackend(ctx.model?.provider);

		if (backend === "agy-native") {
			if (target === "plan") {
				if (activeMode !== "normal") {
					applyMode("normal", ctx, false);
				}
				if (planOverlay.kind !== "agy-active") {
					planOverlay = { kind: "agy-active" };
					syncStatus(ctx);
					setAgyPlanModeActive(true);
				}
				return;
			}

			if (planOverlay.kind === "agy-active") {
				planOverlay = { kind: "none" };
				setAgyPlanModeActive(false);
			} else if (planOverlay.kind === "pi-pending") {
				planOverlay = { kind: "none" };
			}
			applyMode(target, ctx, true);
			return;
		}

		if (planOverlay.kind === "agy-active") {
			planOverlay = { kind: "none" };
		}

		const wasPiPlan = isPlanModeEnabledInEntries(ctx.sessionManager.getBranch());

		if (target === "plan") {
			if (activeMode !== "normal") {
				applyMode("normal", ctx, false);
			}
			if (!wasPiPlan && planOverlay.kind !== "pi-pending") {
				planOverlay = { kind: "pi-pending" };
				syncStatus(ctx);
				ctx.ui.notify("Switched to plan mode.", "info");
			}
			return;
		}

		planOverlay = { kind: "none" };
		if (wasPiPlan) {
			setPiPlanModeActive(false);
		}
		applyMode(target, ctx, true);
	}

	function availableEffortLevels(ctx: ExtensionContext): readonly EffortLevel[] {
		if (!ctx.model) return EFFORT_LEVELS;
		const supported = getSupportedThinkingLevels(ctx.model);
		const filtered = EFFORT_LEVELS.filter((level) => supported.includes(level));
		return filtered.length > 0 ? filtered : EFFORT_LEVELS;
	}

	pi.registerCommand("effort", {
		description: "Set or pick reasoning effort level (off, minimal, low, medium, high, xhigh, max)",
		handler: async (args, ctx) => {
			const trimmed = args.trim();
			const supported = availableEffortLevels(ctx);

			if (!trimmed) {
				const current = pi.getThinkingLevel();
				if (!ctx.hasUI) {
					ctx.ui.notify(`Current effort: ${current} (available: ${supported.join(", ")})`, "info");
					return;
				}
				const options = supported.map((level) =>
					level === current ? `${level} (current)` : level,
				);
				const choice = await ctx.ui.select(`Select effort (current: ${current})`, options);
				if (!choice) return;
				const parsed = parseEffortLevel(choice.replace(/\s+\(current\)$/, ""));
				if (!parsed) return;
				pi.setThinkingLevel(parsed);
				ctx.ui.notify(`Effort set to ${pi.getThinkingLevel()}.`, "info");
				return;
			}

			const parsed = parseEffortLevel(trimmed);
			if (!parsed) {
				ctx.ui.notify(`Unknown effort '${trimmed}'. Use: ${supported.join(", ")}.`, "warning");
				return;
			}
			pi.setThinkingLevel(parsed);
			ctx.ui.notify(`Effort set to ${pi.getThinkingLevel()}.`, "info");
		},
	});

	pi.registerCommand("poteto", {
		description: "Toggle poteto mode or pass on/off",
		handler: async (args, ctx) => {
			const trimmed = args.trim();
			if (!trimmed) {
				transitionToCycleMode(activeMode === "poteto" ? "normal" : "poteto", ctx);
				return;
			}
			const parsed = parseAgentMode(trimmed);
			if (!parsed) {
				ctx.ui.notify("Usage: /poteto [on|off]", "warning");
				return;
			}
			transitionToCycleMode(parsed, ctx);
		},
	});

	pi.registerCommand("mode", {
		description: "Switch agent mode: normal, plan, or poteto",
		handler: async (args, ctx) => {
			const trimmed = args.trim().toLowerCase();
			if (!trimmed) {
				const current = currentCycleMode(ctx);
				if (!ctx.hasUI) {
					ctx.ui.notify(`Current mode: ${current}`, "info");
					return;
				}
				const choice = await ctx.ui.select(`Select mode (current: ${current})`, [
					"normal - Standard Pi coding agent",
					"poteto - pstack poteto-mode discipline",
					"plan - Read-only planning mode",
				]);
				if (!choice) return;
				if (choice.startsWith("plan")) {
					transitionToCycleMode("plan", ctx);
				} else if (choice.startsWith("poteto")) {
					transitionToCycleMode("poteto", ctx);
				} else if (choice.startsWith("normal")) {
					transitionToCycleMode("normal", ctx);
				}
				return;
			}

			if (trimmed === "plan") {
				transitionToCycleMode("plan", ctx);
				return;
			}

			const parsed = parseAgentMode(trimmed);
			if (!parsed) {
				ctx.ui.notify("Unknown mode. Use /mode normal, /mode plan, or /mode poteto.", "warning");
				return;
			}
			transitionToCycleMode(parsed, ctx);
		},
	});

	pi.registerShortcut(Key.shift("tab"), {
		description: "Cycle mode: normal -> poteto -> plan",
		handler: async (ctx) => {
			const next = nextCycleMode(currentCycleMode(ctx));
			transitionToCycleMode(next, ctx);
		},
	});

	pi.registerShortcut(Key.ctrlAlt("o"), {
		description: "Toggle poteto mode",
		handler: async (ctx) => {
			transitionToCycleMode(activeMode === "poteto" ? "normal" : "poteto", ctx);
		},
	});

	pi.on("context", async (event) => {
		if (activeMode === "poteto") return;

		return {
			messages: event.messages.filter((message) => {
				const custom = message as AgentMessage & { customType?: string };
				if (custom.customType === MODE_CONTEXT_TYPE) return false;
				if (custom.role !== "user") return true;
				if (typeof custom.content === "string") {
					return !custom.content.includes(POTETO_MARKER);
				}
				if (Array.isArray(custom.content)) {
					return !custom.content.some(
						(part) => part.type === "text" && (part as TextContent).text.includes(POTETO_MARKER),
					);
				}
				return true;
			}),
		};
	});

	pi.on("input", async (event, ctx) => {
		if (planOverlay.kind !== "pi-pending") return;
		if (event.source === "extension") return;
		if (event.text.trim().length === 0 && !(event.images && event.images.length > 0)) return;

		planOverlay = { kind: "none" };
		syncStatus(ctx);

		if (selectPlanBackend(ctx.model?.provider) === "pi-plan-mode") {
			if (!isPlanModeEnabledInEntries(ctx.sessionManager.getBranch())) {
				setPiPlanModeActive(true);
			}
		}
	});

	pi.on("before_agent_start", async (event) => {
		if (event.messageType !== "user") return;
		if (activeMode !== "poteto") return;

		return {
			message: {
				customType: MODE_CONTEXT_TYPE,
				content: buildPotetoPromptBlock(pstackSkillPath),
				display: false,
			},
		};
	});

	pi.on("session_start", async (event, ctx) => {
		pstackSkillPath = findPotetoSkillPath(agentDir);
		const flaggedMode: AgentMode = pi.getFlag("poteto") === true ? "poteto" : "normal";
		let entryMode: AgentMode | undefined;

		for (const entry of ctx.sessionManager.getEntries()) {
			const record = entry as { type?: string; customType?: string; data?: Partial<ModeEntryData> };
			if (record.type === "custom" && record.customType === MODE_ENTRY_TYPE && record.data?.mode) {
				const parsed = parseAgentMode(record.data.mode);
				if (parsed) entryMode = parsed;
			}
		}

		// A new session has no mode entry yet, so reuse the mode the user last selected.
		const storedMode = event.reason === "new" ? readSessionDefaults(defaultsPath).mode : undefined;

		activeMode = entryMode ?? storedMode ?? flaggedMode;
		// Keep the store aligned so a later /new replays the same mode.
		writeSessionDefaults(defaultsPath, { mode: activeMode });
		planOverlay = { kind: "none" };
		syncStatus(ctx);
	});

	pi.on("session_shutdown", () => {
		if (planOverlay.kind !== "agy-active") return;
		planOverlay = { kind: "none" };
		const agyConfigPath = join(agentDir, "antigravity.json");
		try {
			if (!existsSync(agyConfigPath)) return;
			const parsed = JSON.parse(readFileSync(agyConfigPath, "utf8")) as Record<string, unknown>;
			if (parsed.agyExecutionMode === "plan") {
				parsed.agyExecutionMode = "accept-edits";
				writeFileSync(agyConfigPath, `${JSON.stringify(parsed, null, 2)}\n`, "utf8");
			}
		} catch {
			// Best-effort cleanup on shutdown.
		}
	});
}
