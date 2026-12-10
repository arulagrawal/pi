export interface ModelVersionIdentity {
	readonly familyKey: string;
	readonly version: readonly number[];
	readonly isDatedSnapshot: boolean;
	readonly usesDotVersion: boolean;
}

export interface FilterableModel {
	readonly id: string;
	readonly provider: string;
	readonly name?: string;
	readonly contextWindow?: number;
	readonly input?: readonly ("text" | "image")[];
}

export interface PruneLegacyOptions {
	readonly keepActive?: { readonly provider: string; readonly id: string };
}

const FULL_DATE_SUFFIX = /-(?:19|20)\d{6}$/;
const SHORT_MMDD_SUFFIX = /-(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])$/;
const DOT_VERSION_TOKEN = /^v?(\d+(?:\.\d+)+)$/;
const INT_VERSION_TOKEN = /^v?(\d+)$/;
const MINOR_INT_TOKEN = /^\d{1,2}$/;

const EXCLUDED_FAMILY_PREFIXES: readonly string[] = [
	"claude-mythos",
	"gemini-pro-orchestrator",
];

export function isExcludedModelFamily(familyKey: string): boolean {
	return EXCLUDED_FAMILY_PREFIXES.some(
		(prefix) => familyKey === prefix || familyKey.startsWith(`${prefix}-`),
	);
}

export function parseModelVersionIdentity(modelId: string): ModelVersionIdentity {
	let normalized = modelId.trim().toLowerCase();
	let isDatedSnapshot = false;

	if (FULL_DATE_SUFFIX.test(normalized)) {
		normalized = normalized.replace(FULL_DATE_SUFFIX, "");
		isDatedSnapshot = true;
	} else if (SHORT_MMDD_SUFFIX.test(normalized)) {
		normalized = normalized.replace(SHORT_MMDD_SUFFIX, "");
		isDatedSnapshot = true;
	}

	const tokens = normalized.split("-").filter((token) => token.length > 0);
	const familyTokens: string[] = [];
	let version: number[] = [];
	let usesDotVersion = false;
	let versionCaptured = false;

	for (let i = 0; i < tokens.length; i++) {
		const token = tokens[i]!;
		if (!versionCaptured) {
			const dotMatch = DOT_VERSION_TOKEN.exec(token);
			if (dotMatch) {
				version = dotMatch[1]!.split(".").map((part) => Number.parseInt(part, 10));
				usesDotVersion = true;
				versionCaptured = true;
				continue;
			}

			const intMatch = INT_VERSION_TOKEN.exec(token);
			if (intMatch) {
				const major = Number.parseInt(intMatch[1]!, 10);
				const nextToken = tokens[i + 1];
				if (nextToken && MINOR_INT_TOKEN.test(nextToken)) {
					version = [major, Number.parseInt(nextToken, 10)];
					i += 1;
				} else {
					version = [major];
				}
				usesDotVersion = false;
				versionCaptured = true;
				continue;
			}
		}
		familyTokens.push(token);
	}

	return {
		familyKey: familyTokens.join("-") || normalized,
		version,
		isDatedSnapshot,
		usesDotVersion,
	};
}

export function compareVersionTuples(a: readonly number[], b: readonly number[]): number {
	const len = Math.max(a.length, b.length);
	for (let i = 0; i < len; i++) {
		const va = a[i] ?? 0;
		const vb = b[i] ?? 0;
		if (va !== vb) return va - vb;
	}
	return 0;
}

function compareCandidatePreference(
	a: { readonly model: FilterableModel; readonly identity: ModelVersionIdentity },
	b: { readonly model: FilterableModel; readonly identity: ModelVersionIdentity },
): number {
	const versionDiff = compareVersionTuples(a.identity.version, b.identity.version);
	if (versionDiff !== 0) return versionDiff;

	if (a.identity.isDatedSnapshot !== b.identity.isDatedSnapshot) {
		return a.identity.isDatedSnapshot ? -1 : 1;
	}
	if (a.identity.usesDotVersion !== b.identity.usesDotVersion) {
		return a.identity.usesDotVersion ? 1 : -1;
	}

	const aImages = a.model.input?.includes("image") ? 1 : 0;
	const bImages = b.model.input?.includes("image") ? 1 : 0;
	if (aImages !== bImages) return aImages - bImages;

	const aCtx = a.model.contextWindow ?? 0;
	const bCtx = b.model.contextWindow ?? 0;
	if (aCtx !== bCtx) return aCtx - bCtx;

	return b.model.id.localeCompare(a.model.id);
}

export function pruneLegacyModels<T extends FilterableModel>(
	models: readonly T[],
	options?: PruneLegacyOptions,
): T[] {
	const winnersByGroup = new Map<string, { readonly model: T; readonly identity: ModelVersionIdentity }>();
	const unversionedWinners = new Map<string, { readonly model: T; readonly identity: ModelVersionIdentity }>();

	for (const model of models) {
		const identity = parseModelVersionIdentity(model.id);
		if (isExcludedModelFamily(identity.familyKey)) {
			continue;
		}
		const providerKey = model.provider.toLowerCase();

		if (identity.version.length === 0) {
			const key = `${providerKey}\0${identity.familyKey}`;
			const current = unversionedWinners.get(key);
			if (!current || compareCandidatePreference({ model, identity }, current) > 0) {
				unversionedWinners.set(key, { model, identity });
			}
			continue;
		}

		const key = `${providerKey}\0${identity.familyKey}`;
		const current = winnersByGroup.get(key);
		if (!current || compareCandidatePreference({ model, identity }, current) > 0) {
			winnersByGroup.set(key, { model, identity });
		}
	}

	const kept = new Set<T>();
	for (const winner of winnersByGroup.values()) kept.add(winner.model);
	for (const winner of unversionedWinners.values()) kept.add(winner.model);

	if (options?.keepActive) {
		const activeProvider = options.keepActive.provider.toLowerCase();
		const activeId = options.keepActive.id.toLowerCase();
		for (const model of models) {
			if (
				model.provider.toLowerCase() === activeProvider &&
				model.id.toLowerCase() === activeId
			) {
				kept.add(model);
			}
		}
	}

	return models.filter((model) => kept.has(model));
}
