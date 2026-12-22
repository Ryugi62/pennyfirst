import { Keypair, contract } from "@stellar/stellar-sdk";
import { CONTRACT_ID, PASSPHRASE, RPC_URL } from "./network.ts";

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
      ...(signer && { publicKey: signer.publicKey(), signTransaction: signer }),
    });
    return new Pennyfirst(client);
  }

  open(args: Parameters<Methods["open"]>[0]) {
    return send(this.client.open(args));
  }
  confirm(batch: bigint, index: number, to: string, code: Uint8Array) {
    return send(this.client.confirm({ batch, index, to, code }));
  }
  repoint(batch: bigint, index: number, to: string, code: Uint8Array) {
    return send(this.client.repoint({ batch, index, to, code }));
  }
  retry(batch: bigint, index: number) {
    return send(this.client.retry({ batch, index }));
  }
  amend(batch: bigint, index: number, payee: NewPayout) {
    return send(this.client.amend({ batch, index, payee }));
  }
  reclaim(batch: bigint) {
    return send(this.client.reclaim({ batch }));
  }
  batch(batch: bigint) {
    return read(this.client.batch({ batch }));
  }
  payouts(batch: bigint) {
    return read(this.client.payouts({ batch }));
  }
}

async function read<T>(call: Promise<contract.AssembledTransaction<contract.Result<T>>>): Promise<T> {
  return explain(async () => (await call).result.unwrap());
}

async function send<T>(
  call: Promise<contract.AssembledTransaction<contract.Result<T>>>,
): Promise<Sent<T>> {
  return explain(async () => {
    const tx = await call;
    tx.result.unwrap(); // a call that fails in simulation is never submitted
    const sent = await tx.signAndSend();
    return { value: sent.result.unwrap(), hash: sent.sendTransactionResponse!.hash };
  });
}

/**
 * The contract's own errors arrive as sentences, read from its interface.
 * Codes 10 and 13 come from the token when the organizer cannot fund a batch.
 */
async function explain<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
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
