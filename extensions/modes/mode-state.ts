import { basename, dirname, join, relative, resolve } from "node:path";
import type { AgentMode } from "../../lib/agent-mode.ts";

export type CycleMode = "normal" | "plan" | "poteto";
export type PlanBackend = "pi-plan-mode" | "agy-native";

export function selectPlanBackend(providerId: string | undefined): PlanBackend {
	return providerId === "antigravity" ? "agy-native" : "pi-plan-mode";
}

export interface ModeEntryData {
	readonly mode: AgentMode;
}

export function nextCycleMode(current: CycleMode): CycleMode {
	switch (current) {
		case "normal":
			return "poteto";
		case "poteto":
			return "plan";
		case "plan":
			return "normal";
		default: {
			const _exhaustive: never = current;
			return _exhaustive;
		}
	}
}

export function isPlanModeEnabledInEntries(entries: readonly unknown[]): boolean {
	let enabled = false;
	for (const entry of entries) {
		if (typeof entry !== "object" || entry === null) continue;
		const record = entry as { type?: string; customType?: string; data?: { enabled?: unknown } };
		if (record.type === "custom" && record.customType === "plan-mode-state") {
			enabled = record.data?.enabled === true;
		}
	}
	return enabled;
}

export function formatModeStatusText(mode: CycleMode): string {
	return `mode: ${mode}`;
}

/** The poteto-mode skill lives at `<skills>/poteto-mode/SKILL.md`, so its siblings sit two levels up. */
export function pstackSkillsRoot(skillPath: string): string {
	return dirname(dirname(skillPath));
}

/** True when a read path targets poteto-mode/SKILL.md or any sibling pstack skill's SKILL.md. */
export function isPstackSkillReadPath(readPath: string, skillPath: string | undefined): boolean {
	if (!skillPath) return false;
	const target = resolve(readPath);
	if (target === resolve(skillPath)) return true;
	if (basename(target) !== "SKILL.md") return false;
	const rel = relative(resolve(pstackSkillsRoot(skillPath)), target);
	return rel.length > 0 && !rel.startsWith("..") && !rel.startsWith("/");
}

const ROUTED_SKILLS: readonly (readonly [name: string, trigger: string])[] = [
	["arena", "competing candidates for one-way-door work"],
	["architect", "two sketches before a cross-boundary change"],
	["swarm", "read-only multi-package audit"],
	["interrogate", "adversarial review of a finished change"],
	["thermos", "both thermo-nuclear reviews"],
	["figure-it-out", "no narrower playbook fits"],
];

function buildSkillRoutingLines(skillPath: string): readonly string[] {
	const skillsRoot = pstackSkillsRoot(skillPath);
	return [
		"Routed pstack skills. Pick the one that matches the task before exploring, and do not browse the skill folders:",
		...ROUTED_SKILLS.map(
			([name, trigger]) => `- ${name}: ${join(skillsRoot, name, "SKILL.md")} (${trigger})`,
		),
		`- other workflow skills: ${join(skillsRoot, "<name>", "SKILL.md")}`,
		`- playbooks for every other task: ${join(skillsRoot, "poteto-mode", "playbooks", "<title>.md")}`,
	];
}

export interface PotetoPromptOptions {
	readonly skillAlreadyRead?: boolean;
}

export function hasCustomMessageSinceCompaction(entries: readonly unknown[], customType: string): boolean {
	let seen = false;
	for (const entry of entries) {
		if (typeof entry !== "object" || entry === null) continue;
		const record = entry as { type?: string; customType?: string };
		if (record.type === "compaction") {
			seen = false;
		} else if (record.type === "custom_message" && record.customType === customType) {
			seen = true;
		}
	}
	return seen;
}

export function buildPotetoPromptBlock(skillPath?: string, options: PotetoPromptOptions = {}): string {
	if (options.skillAlreadyRead) {
		return [
			"[POTETO MODE ACTIVE]",
			"Poteto mode remains active (SKILL.md already loaded this session; do not re-read it).",
			...(skillPath ? ["", ...buildSkillRoutingLines(skillPath)] : []),
		].join("\n");
	}
	const skillPointer = skillPath
		? `Before taking action (investigations, edits, spawning agents, or skill-routed requests), read ${skillPath} (or the matching routed skill's SKILL.md below) first. Open your first reply with the user's goal, chosen tier (Tier 1-3), and the skill or playbook you read.`
		: "When the pstack skill repository (github.com/arulagrawal/pstack) is installed, read its poteto-mode SKILL.md (or the matching routed skill) before taking action (investigations, edits, or spawning agents), and open your first reply with the goal and chosen tier (Tier 1-3).";

	return ["[POTETO MODE ACTIVE]", skillPointer, ...(skillPath ? ["", ...buildSkillRoutingLines(skillPath)] : [])].join("\n");
}
