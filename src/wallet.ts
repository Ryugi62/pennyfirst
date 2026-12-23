import { Keypair, type Transaction, TransactionBuilder, contract } from "@stellar/stellar-sdk";
import { PASSPHRASE } from "./network.ts";

/** Whoever signs for an account: a key held here, or a wallet that asks its owner. */
export type Signer = Keypair | WalletSigner;

type Kind =
  | "declined"
  | "locked"
  /** The browser did not let the wallet open its window. */
  | "blocked"
  /** The person stopped waiting for the wallet. */
  | "cancelled"
  /** The wallet has since switched to another account or network. */
  | "moved"
  /** What came back is not our transaction signed by this account. */
  | "mismatch"
  | "failed";

/** Why a wallet did not sign. In every case nothing was sent. */
export class WalletError extends Error {
  constructor(readonly kind: Kind, options?: ErrorOptions) {
    super(`The wallet did not sign (${kind}). Nothing was sent.`, options);
  }
}

/**
 * Wallets refuse with plain objects. SEP-43 gives a refusal the code -4. xBull
 * has no code, and closing its window ends a stream that was still empty.
 */
export function walletError(raw: unknown): WalletError {
  if (raw instanceof WalletError) return raw;
  const { code, message = "" } = (raw ?? {}) as { code?: number; message?: string };
  if (code === -4 || /reject|declin|no elements/i.test(message)) return new WalletError("declined", { cause: raw });
  if (/locked/i.test(message)) return new WalletError("locked", { cause: raw });
  return new WalletError("failed", { cause: raw });
}

/** Asks a wallet to sign, and gives the signed transaction. */
export type Ask = (xdr: string) => Promise<string>;

/** A connected wallet, in the shape the SDK signs with. It answers one request at a time. */
export class WalletSigner {
  private stop = new AbortController();
  private onChange: (isAsking: boolean) => void = () => {};

  constructor(
    private readonly address: string,
    private readonly ask: Ask,
  ) {}

  publicKey(): string {
    return this.address;
  }

  /** Starts new work. `onChange` hears when the wallet is asked, and when it has signed. */
  begin(onChange: (isAsking: boolean) => void = () => {}): void {
    this.stop = new AbortController();
    this.onChange = onChange;
  }

  /** Aborts when the person gives up on the current work. */
  get signal(): AbortSignal {
    return this.stop.signal;
  }

  /** Gives up on the work. A signature that still arrives is dropped, so it is never sent. */
  cancel(): void {
    this.stop.abort();
  }

  signTransaction: contract.SignTransaction = async (xdr) => {
    const { signal } = this.stop;
    const cancelled = new Promise<never>((_, reject) => {
      const give = () => reject(new WalletError("cancelled"));
      if (signal.aborted) give();
      signal.addEventListener("abort", give);
    });
    cancelled.catch(() => {});
    if (signal.aborted) return cancelled;
    this.onChange(true);
    try {
      const signedTxXdr = await Promise.race([this.ask(xdr), cancelled]);
      if (!isSigned(xdr, signedTxXdr, this.address)) throw new WalletError("mismatch");
      this.onChange(false);
      return { signedTxXdr, signerAddress: this.address };
    } catch (error) {
      throw walletError(error);
    }
  };
}

/** Whether this is the transaction we asked about, signed by `address` for the test network. */
function isSigned(asked: string, signed: string, address: string): boolean {
  const read = (xdr: string) => TransactionBuilder.fromXdr(xdr, PASSPHRASE) as Transaction;
  const hash = read(asked).hash();
  const key = Keypair.fromPublicKey(address);
  return (
    sameBytes(read(signed).hash(), hash) &&
    read(signed).signatures.some(({ signature }) => {
      try {
        return key.verify(hash, signature as unknown as Uint8Array);
      } catch {
        return false;
      }
    })
  );
}

const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((byte, i) => byte === b[i]);
