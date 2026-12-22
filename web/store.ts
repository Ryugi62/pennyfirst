import { Keypair } from "@stellar/stellar-sdk";
import { fund } from "../src/network.ts";
import type { Kept } from "../src/open.ts";
import { fromHex, toHex } from "../src/secret.ts";

/**
 * This browser's memory: throwaway testnet keys, and the names and link codes
 * for payouts sent from here. None of it is on-chain or on a server.
 */
const KEYS = "pennyfirst:keys";
const ORGANIZER = "pennyfirst:organizer";
const CODES = "pennyfirst:codes";

function read<T>(key: string, fallback: T): T {
  const text = localStorage.getItem(key);
  return text ? (JSON.parse(text) as T) : fallback;
}
const write = (key: string, value: unknown) => localStorage.setItem(key, JSON.stringify(value));

export function rememberKeys(...keys: Keypair[]): void {
  const all = read<Record<string, string>>(KEYS, {});
  for (const key of keys) all[key.publicKey()] = key.secret();
  write(KEYS, all);
}

export function keyFor(address: string): Keypair | null {
  const secret = read<Record<string, string>>(KEYS, {})[address];
  return secret ? Keypair.fromSecret(secret) : null;
}

/** The test account that funds this browser's own batches. */
export async function organizerKey(): Promise<Keypair> {
  const known = keyFor(read(ORGANIZER, ""));
  if (known) return known;
  const key = Keypair.random();
  await fund(key.publicKey());
  rememberKeys(key);
  write(ORGANIZER, key.publicKey());
  return key;
}

/**
 * Names and link codes are stored under the hash the contract holds. They are
 * kept before the transaction is sent, so a lost answer never loses a code.
 */
type Codes = Record<string, { name: string; code: string }>;

export function keepCodes(kept: Kept[]): void {
  const all = read<Codes>(CODES, {});
  for (const { name, code, hash } of kept) all[toHex(hash)] = { name, code: toHex(code) };
  write(CODES, all);
}

export function codeFor(hash: Uint8Array): { name: string; code: Uint8Array } | null {
  const known = read<Codes>(CODES, {})[toHex(hash)];
  return known ? { name: known.name, code: fromHex(known.code) } : null;
}
