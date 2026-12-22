import { Keypair, TransactionBuilder, contract, rpc, xdr } from "@stellar/stellar-sdk";
import { BusyError } from "./busy.ts";
import { CONTRACT_ID, PASSPHRASE, RPC_URL, server, txUrl } from "./network.ts";
import { toHex } from "./secret.ts";

export enum State {
  Bounced = 0,
  Testing = 1,
  Paid = 2,
  Reclaimed = 3,
}

export interface Batch {
  organizer: string;
  token: string;
  test_amount: bigint;
  deadline: bigint;
  count: number;
}

export interface Payout {
  to: string;
  confirmer: string;
  code_hash: Uint8Array;
  amount: bigint;
  sent: bigint;
  state: State;
  reason: number;
}

export interface NewPayout {
  to: string;
  confirmer: string;
  amount: bigint;
  code_hash: Uint8Array;
}

type Call<A, R> = (args: A) => Promise<contract.AssembledTransaction<contract.Result<R>>>;

interface Methods {
  open: Call<
    {
      organizer: string;
      token: string;
      test_amount: bigint;
      deadline: bigint;
      payouts: NewPayout[];
    },
    bigint
  >;
  confirm: Call<{ batch: bigint; index: number; to: string; code: Uint8Array }, bigint>;
  repoint: Call<{ batch: bigint; index: number; to: string; code: Uint8Array }, State>;
  retry: Call<{ batch: bigint; index: number }, State>;
  amend: Call<{ batch: bigint; index: number; payee: NewPayout }, State>;
  reclaim: Call<{ batch: bigint }, bigint>;
  batch: Call<{ batch: bigint }, Batch>;
  payouts: Call<{ batch: bigint }, Payout[]>;
}

export interface Sent<T> {
  value: T;
  hash: string;
}

/** The contract, called as `signer`. Without a signer it can only read. */
export class Pennyfirst {
  private constructor(private readonly client: contract.Client & Methods) {}

  static async connect(signer?: Keypair): Promise<Pennyfirst> {
    const client = await contract.Client.from<Methods>({
      contractId: CONTRACT_ID,
      networkPassphrase: PASSPHRASE,
      rpcUrl: RPC_URL,
      server,
      ...(signer && { publicKey: signer.publicKey(), signTransaction: signer }),
    });
    return new Pennyfirst(client);
  }

  /** The deadline counts from each attempt, so waiting in a crowd does not use it up. */
  open({ seconds, ...args }: Omit<Parameters<Methods["open"]>[0], "deadline"> & { seconds: number }) {
    const deadline = () => BigInt(Math.floor(Date.now() / 1000 + seconds));
    return send(() => this.client.open({ ...args, deadline: deadline() }));
  }
  confirm(batch: bigint, index: number, to: string, code: Uint8Array) {
    return send(() => this.client.confirm({ batch, index, to, code }));
  }
  repoint(batch: bigint, index: number, to: string, code: Uint8Array) {
    return send(() => this.client.repoint({ batch, index, to, code }));
  }
  retry(batch: bigint, index: number) {
    return send(() => this.client.retry({ batch, index }));
  }
  amend(batch: bigint, index: number, payee: NewPayout) {
    return send(() => this.client.amend({ batch, index, payee }));
  }
  reclaim(batch: bigint) {
    return send(() => this.client.reclaim({ batch }));
  }
  batch(batch: bigint) {
    return read(() => this.client.batch({ batch }));
  }
  payouts(batch: bigint) {
    return read(() => this.client.payouts({ batch }));
  }
}

/** Reading only simulates. Nothing is submitted. */
async function read<T>(
  call: () => Promise<contract.AssembledTransaction<contract.Result<T>>>,
): Promise<T> {
  return explain(async () => (await call()).result.unwrap());
}

/** The transaction was handed in, and the network fell silent. It may have gone through. */
export class UnclearError extends Error {
  constructor(
    /** Where to look up what became of it. */
    readonly url: string,
    options?: ErrorOptions,
  ) {
    super(
      "The network stopped answering, so it is not clear whether this went through. Look the transaction up before you try again.",
      options,
    );
  }
}

/** Enough for a dozen people pressing at once: each ledger lets one of them through. */
const MAX_ATTEMPTS = 12;

/**
 * Signs and submits a call. A transaction names the storage it will touch before
 * it runs, and `open` touches the next batch number. When two people open at the
 * same moment, the second one traps on the ledger. A failed transaction moves no
 * money, so it is safe to build that one again on the new state. Every other
 * failure is the same however often it is sent, so it is reported at once.
 * A call whose outcome is unknown is never sent again.
 */
async function send<T>(
  call: () => Promise<contract.AssembledTransaction<contract.Result<T>>>,
): Promise<Sent<T>> {
  return explain(async () => {
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const tx = await call();
      tx.result.unwrap(); // a call that fails in simulation is never submitted
      reserveRoom(tx);
      const sent = await tx.signAndSend().catch((error: unknown) => {
        if (!(error instanceof BusyError) || !tx.signed) throw error;
        throw new UnclearError(txUrl(toHex(tx.signed.hash())), { cause: error });
      });
      const response = sent.getTransactionResponse;
      if (response?.status !== rpc.Api.GetTransactionStatus.FAILED) {
        return { value: sent.result.unwrap(), hash: sent.sendTransactionResponse!.hash };
      }
      const refusal = refused(response.resultXdr);
      if (refusal !== "invokeHostFunctionTrapped") throw new Error(whyRefused(refusal));
      await new Promise((r) => setTimeout(r, Math.random() * 2_000));
    }
    throw new Error("Many people are using this contract right now. No money moved. Please try again.");
  });
}

/** How the ledger turned down a call that had simulated cleanly. */
function refused(result: xdr.TransactionResult): string {
  if (result.result.type !== "txFailed") return result.result.type;
  const operation = result.result.results[0];
  if (operation?.type !== "opInner") return operation?.type ?? "txFailed";
  const { tr } = operation;
  return tr.type === "invokeHostFunction" ? tr.invokeHostFunctionResult.type : tr.type;
}

function whyRefused(refusal: string): string {
  const said: Record<string, string> = {
    invokeHostFunctionResourceLimitExceeded:
      "This call needed more room on the ledger than it had reserved.",
    invokeHostFunctionInsufficientRefundableFee: "The fee reserved for this call was too small.",
    invokeHostFunctionEntryArchived: "This batch is archived. It has to be restored first.",
  };
  return `${said[refusal] ?? `The network turned this call down (${refusal}).`} No money moved.`;
}

/**
 * Keeps room to spare in what the transaction reserves. Simulation can declare
 * too little: a test payment that bounces wrote 656 bytes where the simulation
 * reserved 432, measured on testnet on 2026-12-23, and the ledger then refuses
 * the transaction however often it is sent. The unused part of the fee comes
 * back, so the spare room is close to free.
 */
function reserveRoom(tx: contract.AssembledTransaction<unknown>): void {
  const data = tx.simulationData.transactionData;
  const { footprint, instructions, diskReadBytes, writeBytes } = data.resources;
  const resourceFee = data.resourceFee * 2n;
  const roomy = new xdr.SorobanTransactionData({
    ext: data.ext,
    resources: new xdr.SorobanResources({
      footprint,
      instructions: Math.min(Math.ceil(instructions * 1.5), MAX_INSTRUCTIONS),
      diskReadBytes,
      writeBytes: Math.min(writeBytes * 2, MAX_WRITE_BYTES),
    }),
    resourceFee,
  });
  // What sign() copies into the transaction. The SDK keeps the field to itself.
  (tx as unknown as { simulationTransactionData: xdr.SorobanTransactionData })
    .simulationTransactionData = roomy;
  tx.built = TransactionBuilder.cloneFrom(tx.built!, {
    fee: String(BigInt(tx.built!.fee) - data.resourceFee + resourceFee),
    sorobanData: roomy,
  }).build();
}

/** What one transaction may reserve on the network today. */
const MAX_INSTRUCTIONS = 100_000_000;
const MAX_WRITE_BYTES = 65_536;

/**
 * The contract's own errors arrive as sentences, read from its interface.
 * Codes 10 and 13 come from the token when the organizer cannot fund a batch.
 */
async function explain<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof UnclearError) throw error;
    const text = error instanceof Error ? error.message : String(error);
    const code = /Error\(Contract, #(\d+)\)/.exec(text)?.[1];
    const message =
      code === "10"
        ? "The sending account does not hold enough of this token."
        : code === "13"
          ? "The sending account has not added this token."
          : text.split("\n")[0]!;
    throw new Error(message, { cause: error });
  }
}
