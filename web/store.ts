import { Keypair } from "@stellar/stellar-sdk";
import { fund } from "../src/network.ts";

/**
 * This browser's memory: throwaway testnet keys, and the names and link codes
 * of batches opened here. None of it is on-chain or on a server.
 */
const KEYS = "pennyfirst:keys";
const ORGANIZER = "pennyfirst:organizer";
const batchKey = (id: bigint) => `pennyfirst:batch:${id}`;

export interface BatchNotes {
  names: string[];
  codes: string[];
}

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

export const saveNotes = (id: bigint, notes: BatchNotes) => write(batchKey(id), notes);
export const loadNotes = (id: bigint) => read<BatchNotes | null>(batchKey(id), null);
