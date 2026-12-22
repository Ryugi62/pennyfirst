import { Account, MuxedAccount, StrKey, extractBaseAddress } from "@stellar/stellar-sdk";

export type AddressKind = "account" | "muxed" | "contract" | "muxed-contract";

/** Null when the text is not a valid Stellar address (the checksum is part of it). */
export function addressKind(text: string): AddressKind | null {
  if (StrKey.isValidEd25519PublicKey(text)) return "account";
  if (StrKey.isValidMed25519PublicKey(text)) return "muxed";
  if (StrKey.isValidContract(text)) return "contract";
  return null;
}

/** An exchange's deposit address and memo id, as one `M...` address. */
export function withMemoId(account: string, id: string): string {
  return new MuxedAccount(new Account(account, "0"), id).accountId();
}

export function splitMuxed(address: string): { account: string; id: string | null } {
  if (addressKind(address) !== "muxed") return { account: address, id: null };
  const muxed = MuxedAccount.fromAddress(address, "0");
  return { account: extractBaseAddress(address), id: muxed.id() };
}

export const short = (address: string) => `${address.slice(0, 5)}…${address.slice(-5)}`;
