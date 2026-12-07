import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getModels, getProviders } from "@earendil-works/pi-ai/compat";
import {
	getAgentDir,
	type ExtensionAPI,
	type ProviderModelConfig,
} from "@earendil-works/pi-coding-agent";
import {
	buildCpaCatalogPartition,
	buildProviderBaseUrl,
	CPA_PROVIDER_IDS,
	CPA_PROVIDER_SPECS,
	parseCpaConfig,
	parseModelsPayload,
	type BuiltinModelMetadata,
	type CpaCatalogPartition,
	type CpaConfig,
	type CpaProviderId,
	type CpaResolvedModel,
	type RawCpaModelEntry,
} from "../src/cpa-catalog.ts";

interface CachedCatalogFile {
	readonly baseUrl: string;
	readonly fetchedAt: string;
	readonly entries: readonly RawCpaModelEntry[];
}

function readJsonFile(filePath: string): unknown {
	if (!existsSync(filePath)) return undefined;
	try {
		return JSON.parse(readFileSync(filePath, "utf8"));
	} catch {
		return undefined;
	}
}

function loadBuiltinCatalog(): BuiltinModelMetadata[] {
	const catalog: BuiltinModelMetadata[] = [];
	for (const provider of getProviders()) {
		for (const model of getModels(provider)) {
			catalog.push({
				id: model.id,
				name: model.name,
				provider,
				api: model.api,
				reasoning: model.reasoning,
				thinkingLevelMap: model.thinkingLevelMap as Record<string, string | null> | undefined,
				input: [...model.input],
				cost: { ...model.cost },
				contextWindow: model.contextWindow,
				maxTokens: model.maxTokens,
				compat: model.compat as Record<string, unknown> | undefined,
				promptCache: model.promptCache ? { ...model.promptCache } : undefined,
			});
		}
	}
	return catalog;
}

function toProviderModelConfigs(models: readonly CpaResolvedModel[]): ProviderModelConfig[] {
	return models.map((model) => ({
		id: model.id,
		name: model.name,
		api: model.api,
		reasoning: model.reasoning,
		...(model.thinkingLevelMap ? { thinkingLevelMap: model.thinkingLevelMap } : {}),
		input: [...model.input],
		cost: { ...model.cost },
		contextWindow: model.contextWindow,
		maxTokens: model.maxTokens,
		...(model.compat ? { compat: model.compat } : {}),
		...(model.promptCache ? { promptCache: model.promptCache } : {}),
	})) as ProviderModelConfig[];
}

async function fetchCpaModels(
	config: CpaConfig,
	signal?: AbortSignal,
): Promise<RawCpaModelEntry[]> {
	const token = config.keys.primary ?? config.keys.oss;
	if (!token) return [];

	const timeoutSignal = AbortSignal.timeout(config.pollTimeoutMs);
	const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;

	const response = await fetch(`${config.baseUrl}/v1/models`, {
		method: "GET",
		headers: {
			Authorization: `Bearer ${token}`,
			Accept: "application/json",
		},
		signal: combinedSignal,
	});

	if (!response.ok) {
		throw new Error(`CLIProxyAPI /v1/models returned HTTP ${response.status}`);
	}

	const payload: unknown = await response.json();
	return parseModelsPayload(payload);
}

function readCachedEntries(cachePath: string, baseUrl: string): RawCpaModelEntry[] {
	const raw = readJsonFile(cachePath);
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return [];
	const record = raw as Partial<CachedCatalogFile>;
	if (record.baseUrl !== baseUrl || !Array.isArray(record.entries)) return [];
	return parseModelsPayload({
		data: record.entries.map((entry) => ({
			id: entry.id,
			owned_by: entry.ownedBy,
			created: entry.created,
		})),
	});
}

function writeCachedEntries(
	cachePath: string,
	baseUrl: string,
	entries: readonly RawCpaModelEntry[],
): void {
	try {
		mkdirSync(dirname(cachePath), { recursive: true });
		const doc: CachedCatalogFile = {
			baseUrl,
			fetchedAt: new Date().toISOString(),
			entries,
		};
		writeFileSync(cachePath, `${JSON.stringify(doc, null, 2)}\n`, "utf8");
	} catch {
		// Cache persistence is best-effort; live registration still succeeds.
	}
}

export default async function cpaProviderExtension(pi: ExtensionAPI): Promise<void> {
	const agentDir = getAgentDir();
	const configPath = join(agentDir, "cpa.json");
	const cachePath = join(agentDir, "cache", "cpa-models.json");
	const builtinCatalog = loadBuiltinCatalog();

	let activeConfig: CpaConfig | undefined;
	let lastPartition: CpaCatalogPartition | undefined;
	let lastSyncSource: "live" | "cache" | "none" = "none";
	let lastSyncError: string | undefined;

	function resolveCurrentConfig(): CpaConfig | undefined {
		const fileJson = readJsonFile(configPath);
		return parseCpaConfig(fileJson, process.env);
	}

	function routingPolicy(config: CpaConfig) {
		return {
			allowAntigravityProxy: config.allowAntigravityProxy,
			allowClaudeProxy: config.allowClaudeProxy,
			allowCodexProxy: config.allowCodexProxy,
		};
	}

	function formatBlockedSummary(partition: CpaCatalogPartition): string {
		const counts = { antigravity: 0, claude: 0, codex: 0 };
		for (const item of partition.blockedTos) {
			counts[item.family]++;
		}
		return `antigravity:${counts.antigravity} claude:${counts.claude} codex:${counts.codex}`;
	}

	async function syncCatalog(signal?: AbortSignal): Promise<CpaCatalogPartition | undefined> {
		const config = resolveCurrentConfig();
		activeConfig = config;
		if (!config) {
			lastPartition = undefined;
			lastSyncSource = "none";
			lastSyncError = `No CPA config found. Set CPA_BASE_URL + CPA_OSS_API_KEY (or CPA_PRIMARY_API_KEY) or create ${configPath}.`;
			return undefined;
		}

		let rawEntries: RawCpaModelEntry[] = [];
		try {
			rawEntries = await fetchCpaModels(config, signal);
			if (rawEntries.length > 0) {
				writeCachedEntries(cachePath, config.baseUrl, rawEntries);
				lastSyncSource = "live";
				lastSyncError = undefined;
			}
		} catch (error) {
			lastSyncError = error instanceof Error ? error.message : String(error);
			rawEntries = readCachedEntries(cachePath, config.baseUrl);
			lastSyncSource = rawEntries.length > 0 ? "cache" : "none";
		}

		if (rawEntries.length === 0) {
			lastPartition = undefined;
			return undefined;
		}

		const partition = buildCpaCatalogPartition(rawEntries, builtinCatalog, routingPolicy(config));
		lastPartition = partition;
		registerPartitionProviders(config, partition);
		return partition;
	}

	function registerPartitionProviders(config: CpaConfig, partition: CpaCatalogPartition): void {
		for (const providerId of CPA_PROVIDER_IDS) {
			const spec = CPA_PROVIDER_SPECS[providerId];
			const apiKey = config.keys[spec.keySlot];
			const models = partition.byProvider[providerId];

			if (!apiKey || models.length === 0) {
				pi.unregisterProvider(providerId);
				continue;
			}

			pi.registerProvider(providerId, {
				name: spec.displayName,
				baseUrl: buildProviderBaseUrl(config.baseUrl, spec),
				apiKey,
				api: spec.api,
				models: toProviderModelConfigs(models),
				refreshModels: async (context) => {
					const refreshed = await fetchCpaModels(config, context.signal);
					if (refreshed.length > 0) {
						writeCachedEntries(cachePath, config.baseUrl, refreshed);
					}
					const nextPartition = buildCpaCatalogPartition(refreshed, builtinCatalog, routingPolicy(config));
					lastPartition = nextPartition;
					lastSyncSource = "live";
					lastSyncError = undefined;
					return toProviderModelConfigs(nextPartition.byProvider[providerId]);
				},
			});
		}
	}

	await syncCatalog();

	pi.registerCommand("cpa-refresh", {
		description: "Re-poll CLIProxyAPI /v1/models and update CPA providers",
		handler: async (_args, ctx) => {
			const partition = await syncCatalog();
			if (!partition || !activeConfig) {
				ctx.ui.notify(lastSyncError ?? "CLIProxyAPI refresh returned no models.", "warning");
				return;
			}
			const active = CPA_PROVIDER_IDS.filter((id: CpaProviderId) => partition.byProvider[id].length > 0)
				.map((id: CpaProviderId) => `${id}:${partition.byProvider[id].length}`)
				.join(" ");
			ctx.ui.notify(
				`CLIProxyAPI synced (${lastSyncSource}) from ${activeConfig.baseUrl}: ${active || "none"} (ToS-excluded ${formatBlockedSummary(partition)})`,
				"info",
			);
		},
	});

	pi.registerCommand("cpa-status", {
		description: "Show CLIProxyAPI endpoint, provider model counts, and ToS routing status",
		handler: async (_args, ctx) => {
			if (!activeConfig) {
				ctx.ui.notify(lastSyncError ?? `CLIProxyAPI not configured (${configPath}).`, "warning");
				return;
			}
			const counts = CPA_PROVIDER_IDS.map((id) => {
				const spec = CPA_PROVIDER_SPECS[id];
				const hasKey = Boolean(activeConfig?.keys[spec.keySlot]);
				const count = lastPartition?.byProvider[id].length ?? 0;
				return `${id} (${spec.api}, key=${spec.keySlot}:${hasKey ? "set" : "missing"}): ${count}`;
			});
			const blockedSummary = lastPartition ? formatBlockedSummary(lastPartition) : "none";
			const lines = [
				`CPA Endpoint: ${activeConfig.baseUrl} (${lastSyncSource})`,
				...counts,
				`ToS-excluded proxy models: ${blockedSummary} (use pi-antigravity-thin-client, pi-claude-bridge, and /login openai-codex + codex-plugin-pi)`,
			];
			if (lastSyncError) lines.push(`Last poll warning: ${lastSyncError}`);
			ctx.ui.notify(lines.join("\n"), "info");
		},
	});
}
