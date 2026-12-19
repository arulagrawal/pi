import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { TextContent } from "@earendil-works/pi-ai";
import {
	getAgentDir,
	type ExtensionAPI,
	type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { Key } from "@earendil-works/pi-tui";
import {
	buildPotetoPromptBlock,
	formatModeStatusText,
	hasCustomMessageSinceCompaction,
	isPlanModeEnabledInEntries,
	isPstackSkillReadPath,
	nextCycleMode,
	selectPlanBackend,
	type CycleMode,
	type ModeEntryData,
} from "./mode-state.ts";
import { type AgentMode, parseAgentMode } from "../../lib/agent-mode.ts";
import {
	readSessionDefaults,
	sessionDefaultsPath,
	writeSessionDefaults,
} from "../../lib/session-defaults.ts";

const MODE_STATUS_KEY = "mode";
const MODE_ENTRY_TYPE = "poteto-mode";
const MODE_CONTEXT_TYPE = "poteto-mode-context";
const POTETO_MARKER = "[POTETO MODE ACTIVE]";
/** Tells the pstack extension, when loaded, whether to add its session-start mandate. Poteto mode only. */
const PSTACK_SESSION_HOOK_EVENT = "pstack:session-hook";

/** The poteto-mode skill file as Pi loaded it, whichever package or directory provided it. */
function findPotetoSkillPath(pi: ExtensionAPI): string | undefined {
	return pi.getCommands().find((command) => command.source === "skill" && command.name === "skill:poteto-mode")
		?.sourceInfo.path;
}

const POTETO_GATED_TOOLS = new Set(["edit", "write", "agent", "subagent"]);

function hasPstackSkillExpansion(text: unknown, skillPath: string | undefined): boolean {
	if (!skillPath || typeof text !== "string") return false;
	for (const [, location] of text.matchAll(/<skill name="[^"]+" location="([^"]+)">/g)) {
		if (location && isPstackSkillReadPath(location, skillPath)) return true;
	}
	return false;
}

function hasSkillReadInEntries(entries: readonly unknown[], skillPath: string | undefined): boolean {
	if (!skillPath) return false;
	for (const entry of entries) {
		if (typeof entry !== "object" || entry === null) continue;
		const message = (entry as { type?: string; message?: { role?: string; content?: unknown } }).message;
		if (message?.role === "user") {
			const { content } = message;
			if (hasPstackSkillExpansion(content, skillPath)) return true;
			if (
				Array.isArray(content) &&
				content.some((part) => part?.type === "text" && hasPstackSkillExpansion(part.text, skillPath))
			) return true;
		}
		if (!message || message.role !== "assistant" || !Array.isArray(message.content)) continue;
		for (const part of message.content) {
			if (typeof part !== "object" || part === null) continue;
			const call = part as { type?: string; name?: string; arguments?: { path?: unknown } };
			if (
				call.type === "toolCall" &&
				call.name === "read" &&
				typeof call.arguments?.path === "string" &&
				isPstackSkillReadPath(call.arguments.path, skillPath)
			) {
				return true;
			}
		}
	}
	return false;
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
	let pstackSkillPath: string | undefined;
	let skillReadInSession = false;
	let potetoContextInjected = false;

	pi.registerFlag("poteto", {
		description: "Start in poteto mode (pstack skills and routing)",
		type: "boolean",
		default: false,
	});

	function syncStatus(ctx: ExtensionContext): void {
		const displayed: CycleMode = planOverlay.kind !== "none" ? "plan" : activeMode;
		ctx.ui.setStatus(MODE_STATUS_KEY, formatModeStatusText(displayed));
		pi.events.emit(
			PSTACK_SESSION_HOOK_EVENT,
			activeMode === "poteto" ? { enabled: true, force: true } : { enabled: false },
		);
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
		const leavingPoteto = activeMode === "poteto" && next !== "poteto";
		activeMode = next;
		pstackSkillPath = findPotetoSkillPath(pi);
		if (leavingPoteto) {
			potetoContextInjected = false;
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
		skillReadInSession ||= hasPstackSkillExpansion(event.text, pstackSkillPath);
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

	pi.on("tool_call", (event) => {
		if (!pstackSkillPath) return;
		if (event.toolName === "read") {
			const path = (event.input as { path?: unknown }).path;
			if (typeof path === "string" && isPstackSkillReadPath(path, pstackSkillPath)) {
				skillReadInSession = true;
			}
			return;
		}
		if (activeMode !== "poteto" || skillReadInSession) return;
		if (POTETO_GATED_TOOLS.has(event.toolName) && pi.getActiveTools().includes("read")) {
			return {
				block: true,
				reason: `Poteto mode requires reading ${pstackSkillPath} (or the matching routed skill's SKILL.md) before calling ${event.toolName}. Read it now, then continue.`,
			};
		}
	});

	pi.on("before_agent_start", async (event) => {
		if (event.messageType !== "user") return;
		skillReadInSession ||= hasPstackSkillExpansion(event.prompt, pstackSkillPath);
		if (activeMode !== "poteto") return;
		if (potetoContextInjected) return;

		potetoContextInjected = true;
		return {
			message: {
				customType: MODE_CONTEXT_TYPE,
				content: buildPotetoPromptBlock(pstackSkillPath, { skillAlreadyRead: skillReadInSession }),
				display: false,
			},
		};
	});

	pi.on("session_compact", async (_event, ctx) => {
		skillReadInSession ||= hasSkillReadInEntries(ctx.sessionManager.getBranch(), pstackSkillPath);
		potetoContextInjected = false;
	});

	pi.on("session_tree", async (_event, ctx) => {
		const branch = ctx.sessionManager.getBranch();
		skillReadInSession = hasSkillReadInEntries(branch, pstackSkillPath);
		potetoContextInjected = hasCustomMessageSinceCompaction(branch, MODE_CONTEXT_TYPE);
	});

	pi.on("session_start", async (event, ctx) => {
		pstackSkillPath = findPotetoSkillPath(pi);
		const flaggedMode: AgentMode = pi.getFlag("poteto") === true ? "poteto" : "normal";
		let entryMode: AgentMode | undefined;
		const entries = ctx.sessionManager.getEntries();

		for (const entry of entries) {
			const record = entry as { type?: string; customType?: string; data?: Partial<ModeEntryData> };
			if (record.type === "custom" && record.customType === MODE_ENTRY_TYPE && record.data?.mode) {
				const parsed = parseAgentMode(record.data.mode);
				if (parsed) entryMode = parsed;
			}
		}

		const branch = ctx.sessionManager.getBranch();
		skillReadInSession = hasSkillReadInEntries(branch, pstackSkillPath);
		potetoContextInjected = hasCustomMessageSinceCompaction(branch, MODE_CONTEXT_TYPE);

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
