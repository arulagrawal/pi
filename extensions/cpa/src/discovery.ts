const DISCOVERY_TIMEOUT_MS = 10_000;

/** Lists the model ids a key can use by calling `GET <baseUrl>/v1/models`. */
export async function discoverModelIds(baseUrl: string, key: string, signal?: AbortSignal): Promise<string[]> {
	const timeout = AbortSignal.timeout(DISCOVERY_TIMEOUT_MS);
	const response = await fetch(`${baseUrl}/v1/models`, {
		headers: { authorization: `Bearer ${key}` },
		signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
	});
	if (response.status === 401 || response.status === 403) {
		throw new Error(`${baseUrl} rejected the key (HTTP ${response.status}).`);
	}
	if (!response.ok) throw new Error(`${baseUrl}/v1/models returned HTTP ${response.status}.`);
	return parseModelIds(await response.json());
}

export function parseModelIds(body: unknown): string[] {
	const data = (body as { data?: unknown } | null)?.data;
	if (!Array.isArray(data)) throw new Error("Unexpected /v1/models response: missing data array.");
	const ids = data.flatMap((entry) => {
		const id = (entry as { id?: unknown } | null)?.id;
		return typeof id === "string" && id ? [id] : [];
	});
	return [...new Set(ids)];
}
