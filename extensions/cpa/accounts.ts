import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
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

/** Strips trailing slashes and a trailing /v1 so every key shares one canonical origin form. */
export function normalizeBaseUrl(input: string): string {
	let url: URL;
	try {
		url = new URL(input.trim());
	} catch {
		throw new Error(`Not a valid URL: ${input.trim() || "(empty)"}`);
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") {
		throw new Error(`CPA URL must be http or https: ${input.trim()}`);
	}
	const path = url.pathname.replace(/\/+$/, "").replace(/\/v1$/, "");
	return `${url.origin}${path}`;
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

/** Returns the accounts with `input` appended. Throws if the key or the provider id is already taken. */
export function addAccount(accounts: readonly Account[], input: NewAccount): Account[] {
	const key = input.key.trim();
	if (!key) throw new Error("API key is empty.");
	const existingKey = accounts.find((a) => a.key === key);
	if (existingKey) throw new Error(`That key is already added as ${existingKey.id}.`);
	const id = providerIdFor(input.label?.trim() || undefined, key);
	if (accounts.some((a) => a.id === id)) throw new Error(`Label already used by ${id}. Pick another label.`);
	const label = input.label?.trim();
	return [
		...accounts,
		{ id, baseUrl: normalizeBaseUrl(input.baseUrl), key, ...(label ? { label } : {}), modelIds: input.modelIds },
	];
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
	return (raw as { accounts: unknown[] }).accounts.map(parseAccount);
}

function parseAccount(value: unknown): Account {
	const a = value as Partial<Account> | null;
	if (!a || typeof a.id !== "string" || typeof a.baseUrl !== "string" || typeof a.key !== "string") {
		throw new Error("Malformed account entry in pi-cpa accounts file.");
	}
	const modelIds = Array.isArray(a.modelIds) ? a.modelIds.filter((m): m is string => typeof m === "string") : [];
	return { id: a.id, baseUrl: a.baseUrl, key: a.key, ...(a.label ? { label: a.label } : {}), modelIds };
}

export function saveAccounts(path: string, accounts: readonly Account[]): void {
	mkdirSync(dirname(path), { recursive: true });
	const tmp = `${path}.${process.pid}.tmp`;
	writeFileSync(tmp, `${JSON.stringify({ accounts }, null, 2)}\n`, { mode: 0o600 });
	chmodSync(tmp, 0o600);
	renameSync(tmp, path);
}
