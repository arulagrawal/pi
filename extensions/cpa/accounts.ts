import { createHash, randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface Account {
	readonly id: string;
	readonly baseUrl: string;
	readonly key: string;
	readonly label?: string;
	readonly modelIds: readonly string[];
}

export interface NewAccount {
	readonly baseUrl: string;
	readonly key: string;
	readonly label?: string;
	readonly modelIds: readonly string[];
}

export const PROVIDER_PREFIX = "cpa-";

/** True for plain http URLs whose host is not loopback, so a bearer key would cross the network in clear text. */
export function isInsecureBaseUrl(baseUrl: string): boolean {
	const url = new URL(baseUrl);
	return url.protocol === "http:" && !isLoopbackHost(url.hostname);
}

function isLoopbackHost(hostname: string): boolean {
	const host = hostname.replace(/^\[(.*)\]$/, "$1").toLowerCase();
	return host === "localhost" || host === "::1" || /^127(?:\.\d{1,3}){3}$/.test(host);
}

function parseBaseUrl(input: string): URL {
	let url: URL;
	try {
		url = new URL(input.trim());
	} catch {
		throw new Error(`Not a valid URL: ${input.trim() || "(empty)"}`);
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") {
		throw new Error(`CPA URL must be http or https: ${input.trim()}`);
	}
	return url;
}

function canonicalBaseUrl(url: URL): string {
	const path = url.pathname.replace(/\/+$/, "").replace(/\/v1$/, "");
	return `${url.origin}${path}`;
}

/** Strips trailing slashes and a trailing /v1 so every key shares one canonical origin form. Rejects unsafe http. */
export function normalizeBaseUrl(input: string): string {
	const url = parseBaseUrl(input);
	if (url.protocol === "http:" && !isLoopbackHost(url.hostname)) {
		throw new Error(
			`Plain http is only allowed for loopback hosts (localhost, 127.0.0.0/8, ::1); use https for ${url.host}.`,
		);
	}
	return canonicalBaseUrl(url);
}

/**
 * Normalizes a URL read from an existing store. Older files may hold plain-http non-loopback URLs;
 * they still load so /cpa-status can report them as insecure instead of silently dropping the key.
 */
export function normalizeStoredBaseUrl(input: string): string {
	return canonicalBaseUrl(parseBaseUrl(input));
}

/** Pi interpolates `$VAR` and `!cmd` in apiKey strings. Escape so a stored key is always literal. */
export function literalApiKey(key: string): string {
	const escaped = key.replaceAll("$", "$$$$");
	return escaped.startsWith("!") ? `$${escaped}` : escaped;
}

function slug(text: string): string {
	return text
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "");
}

export function providerIdFor(label: string | undefined, key: string): string {
	const named = label ? slug(label) : "";
	return `${PROVIDER_PREFIX}${named || createHash("sha256").update(key).digest("hex").slice(0, 6)}`;
}

export function displayName(account: Account): string {
	const host = new URL(account.baseUrl).host;
	return `CPA ${account.label ?? host} (…${account.key.slice(-4)})`;
}

export interface ValidatedAccountInput {
	readonly id: string;
	readonly baseUrl: string;
	readonly key: string;
	readonly label?: string;
}

/**
 * Trims the input, rejects an empty or duplicate key, checks the provider id is free, and normalizes the URL.
 * Lets a login fail fast and build its one account from the same cleaned values.
 */
export function validateAccountInput(accounts: readonly Account[], input: NewAccount): ValidatedAccountInput {
	const key = input.key.trim();
	if (!key) throw new Error("API key is empty.");
	const existingKey = accounts.find((a) => a.key === key);
	if (existingKey) throw new Error(`That key is already added as ${existingKey.id}.`);
	const label = input.label?.trim() || undefined;
	const id = providerIdFor(label, key);
	if (accounts.some((a) => a.id === id)) throw new Error(`Label already used by ${id}. Pick another label.`);
	return { id, baseUrl: normalizeBaseUrl(input.baseUrl), key, ...(label ? { label } : {}) };
}

/** Returns the accounts with `input` appended. Throws if the key or the provider id is already taken. */
export function addAccount(accounts: readonly Account[], input: NewAccount): Account[] {
	const cleaned = validateAccountInput(accounts, input);
	return [...accounts, { ...cleaned, modelIds: input.modelIds }];
}

export function replaceModels(accounts: readonly Account[], id: string, modelIds: readonly string[]): Account[] {
	return accounts.map((a) => (a.id === id ? { ...a, modelIds } : a));
}

export function removeAccount(accounts: readonly Account[], id: string): Account[] {
	return accounts.filter((a) => a.id !== id);
}

export function loadAccounts(path: string): Account[] {
	if (!existsSync(path)) return [];
	const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
	if (typeof raw !== "object" || raw === null || !Array.isArray((raw as { accounts?: unknown }).accounts)) {
		throw new Error(`${path} is not a pi-cpa accounts file.`);
	}
	const accounts: Account[] = [];
	(raw as { accounts: unknown[] }).accounts.forEach((value, index) => {
		const account = parseAccount(value, index);
		if (account) accounts.push(account);
	});
	return accounts;
}

/** Returns the account, or warns and skips it so one bad entry cannot break extension load. */
function parseAccount(value: unknown, index: number): Account | undefined {
	const a = value as Partial<Account> | null;
	if (!a || typeof a.id !== "string" || typeof a.baseUrl !== "string" || typeof a.key !== "string") {
		console.warn(`Skipping CPA account at index ${index}: missing id, baseUrl, or key.`);
		return undefined;
	}
	let baseUrl: string;
	try {
		baseUrl = normalizeStoredBaseUrl(a.baseUrl);
	} catch (error) {
		console.warn(`Skipping CPA account at index ${index}: ${error instanceof Error ? error.message : String(error)}`);
		return undefined;
	}
	const modelIds = Array.isArray(a.modelIds) ? a.modelIds.filter((m): m is string => typeof m === "string") : [];
	return { id: a.id, baseUrl, key: a.key, ...(a.label ? { label: a.label } : {}), modelIds };
}

export function saveAccounts(path: string, accounts: readonly Account[]): void {
	mkdirSync(dirname(path), { recursive: true });
	const tmp = `${path}.${randomUUID()}.tmp`;
	try {
		writeFileSync(tmp, `${JSON.stringify({ accounts }, null, 2)}\n`, { mode: 0o600 });
		chmodSync(tmp, 0o600);
		renameSync(tmp, path);
	} finally {
		rmSync(tmp, { force: true });
	}
}
