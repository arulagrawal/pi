export const EFFORT_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

export type EffortLevel = (typeof EFFORT_LEVELS)[number];

const ALIASES: Readonly<Record<string, EffortLevel>> = { none: "off", min: "minimal", med: "medium" };

export function parseEffortLevel(raw: string): EffortLevel | undefined {
	const normalized = raw.trim().toLowerCase();
	const resolved = ALIASES[normalized] ?? normalized;
	return EFFORT_LEVELS.find((level) => level === resolved);
}
