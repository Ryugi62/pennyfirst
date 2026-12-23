import type { Asset, Keypair } from "@stellar/stellar-sdk";
import { type OnHanded, Pennyfirst, type Sent } from "./contract.ts";
import type { Line } from "./list.ts";
import { assetContract } from "./network.ts";
import { hashCode, newCode } from "./secret.ts";

export interface OpenedBatch extends Sent<bigint> {
  /** One secret per payee, in list order. Only their hashes are on-chain. */
  codes: Uint8Array[];
}

/** What only the organizer knows about a payout, found again by the hash on the ledger. */
export interface Kept {
  name: string;
  code: Uint8Array;
  hash: Uint8Array;
}

export async function openBatch(
  organizer: Keypair,
  asset: Asset,
  lines: Line[],
  testAmount: bigint,
  /** How long people have to confirm. */
  seconds: number,
  /** Gets the codes before anything is sent. They exist nowhere else if the answer is lost. */
  keep: (kept: Kept[]) => void = () => {},
  onHanded?: OnHanded,
): Promise<OpenedBatch> {
  const codes = lines.map(newCode);
  const payouts = await Promise.all(
    lines.map(async ({ to, confirmer, amount }, i) => ({
      to,
      confirmer,
      amount,
      code_hash: await hashCode(codes[i]!),
    })),
  );
  keep(lines.map(({ name }, i) => ({ name, code: codes[i]!, hash: payouts[i]!.code_hash })));
  const app = await Pennyfirst.connect(organizer);
  const sent = await app.open({
    organizer: organizer.publicKey(),
    token: assetContract(asset),
    test_amount: testAmount,
    seconds,
    payouts,
  }, onHanded);
  return { ...sent, codes };
}
