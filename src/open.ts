import type { Asset, Keypair } from "@stellar/stellar-sdk";
import { Pennyfirst, type Sent } from "./contract.ts";
import type { Line } from "./list.ts";
import { assetContract } from "./network.ts";
import { hashCode, newCode } from "./secret.ts";

export interface OpenedBatch extends Sent<bigint> {
  /** One secret per payee, in list order. Only their hashes are on-chain. */
  codes: Uint8Array[];
}

export async function openBatch(
  organizer: Keypair,
  asset: Asset,
  lines: Line[],
  testAmount: bigint,
  deadline: Date,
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
  const app = await Pennyfirst.connect(organizer);
  const sent = await app.open({
    organizer: organizer.publicKey(),
    token: assetContract(asset),
    test_amount: testAmount,
    deadline: BigInt(Math.floor(deadline.getTime() / 1000)),
    payouts,
  });
  return { ...sent, codes };
}
