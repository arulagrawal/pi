import { dirname, join } from "node:path";

export type AgentMode = "normal" | "poteto";
export type CycleMode = "normal" | "plan" | "poteto";
export type PlanBackend = "pi-plan-mode" | "agy-native";

export function selectPlanBackend(providerId: string | undefined): PlanBackend {
	return providerId === "antigravity" ? "agy-native" : "pi-plan-mode";
}

export const EFFORT_LEVELS = [
	"off",
	"minimal",
	"low",
	"medium",
	"high",
	"xhigh",
	"max",
] as const;

export type EffortLevel = (typeof EFFORT_LEVELS)[number];

export interface ModeEntryData {
	readonly mode: AgentMode;
}

export function parseAgentMode(raw: string): AgentMode | undefined {
	const normalized = raw.trim().toLowerCase();
	if (normalized === "normal" || normalized === "default" || normalized === "off") {
		return "normal";
	}
	if (normalized === "poteto" || normalized === "poteto-mode" || normalized === "on") {
		return "poteto";
	}
	return undefined;
}

export function parseEffortLevel(raw: string): EffortLevel | undefined {
	const normalized = raw.trim().toLowerCase();
	const aliases: Readonly<Record<string, EffortLevel>> = {
		none: "off",
		min: "minimal",
		med: "medium",
	};
	const resolved = aliases[normalized] ?? normalized;
	return (EFFORT_LEVELS as readonly string[]).includes(resolved)
		? (resolved as EffortLevel)
		: undefined;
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

/**
 * `findPotetoSkillPath` always resolves a `<skills>/poteto-mode/SKILL.md` path, so the
 * sibling workflow skills sit two levels up. Routing paths follow that layout.
 */
export function pstackSkillsRoot(skillPath: string): string {
	return dirname(dirname(skillPath));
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

export function buildPotetoPromptBlock(skillPath?: string): string {
	const skillPointer = skillPath
		? `The full pstack poteto-mode skill is installed at ${skillPath}. Read it and any referenced playbooks or principle skills on demand when a task triggers them.`
		: "When the pstack skill repository (github.com/arulagrawal/pstack) is installed, read its poteto-mode SKILL.md and playbooks on demand.";

	return [
		"[POTETO MODE ACTIVE]",
		skillPointer,
		...(skillPath ? ["", ...buildSkillRoutingLines(skillPath)] : []),
		"",
		"Follow poteto-mode operating discipline:",
		"1. First response: restate the user's goal and the smallest change that meets it, then act.",
		"2. Complexity gate and effort cap: keep everyday reasoning effort at medium. Escalate to high only after two failed fixes on a stubborn bug or on an approved one-way door. Never auto-escalate to xhigh or max.",
		"3. Single-thread default: keep work touching fewer than 8 files in one subsystem in the main thread to preserve prompt cache. Spawn a subagent only for bulk payload isolation (>500 lines), cross-subsystem changes (>=8 files), or independent review.",
		"4. Data shape first: name core types and state ownership before writing logic. Across a function boundary, sketch two concise architectural options and pick the cleaner boundary.",
		"5. Domain and boundary discipline: encode state in discriminated unions or state machines instead of scattered booleans. Validate external inputs at boundaries and keep internal logic pure.",
		"6. Verification first: run deterministic checks (typecheck, lint, unit tests, real command or tool execution) before declaring done. Prove the real artifact works, never rely on proxies.",
		"7. Writing and code hygiene: use short declarative sentences without em dashes, filler, or AI vocabulary. Delete redundant comments and dead code before finishing.",
		"8. Autonomy: proceed on reversible work without blocking on the human. Pause only before irreversible actions (force-push, deploys, data deletion, external messages).",
	].join("\n");
}
