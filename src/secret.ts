/**
 * Each payee gets a random code in their link. The contract stores only its
 * hash, so a stranger who was sent the test by mistake cannot confirm it.
 */
export function newCode(): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(32));
}

export async function hashCode(code: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", code.slice()));
}

export const toHex = (bytes: Uint8Array) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

export function fromHex(hex: string): Uint8Array {
  if (!/^[0-9a-f]{64}$/i.test(hex)) throw new Error("The code in this link is incomplete.");
  return Uint8Array.from(hex.match(/../g)!, (pair) => parseInt(pair, 16));
}

/** The code sits in the URL fragment, which browsers never send to a server. */
export const payeePath = (batch: bigint, index: number, code: Uint8Array) =>
  `#/pay/${batch}/${index}/${toHex(code)}`;
