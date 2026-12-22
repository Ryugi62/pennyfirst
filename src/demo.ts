import { Asset, Keypair, Operation } from "@stellar/stellar-sdk";
import { withMemoId } from "./address.ts";
import { toUnits } from "./amount.ts";
import type { Line } from "./list.ts";
import { deployAssetContract, fund, submitClassic } from "./network.ts";

export const DEMO_TEST_AMOUNT = toUnits("1");

/** A small prize payout with the four things that go wrong with addresses. */
export interface DemoWorld {
  asset: Asset;
  organizer: Keypair;
  /** Ana's address is fine. */
  ana: Keypair;
  /** Ben has an account but never added the token. */
  ben: Keypair;
  /** Chloe is paid at an exchange and confirms from her own wallet. */
  exchange: Keypair;
  chloe: Keypair;
  /** Dan's list entry has an address nobody ever created. */
  dan: Keypair;
  lines: Line[];
}

/** Creates the accounts and a demo dollar on testnet. All keys are throwaway. */
export async function createDemoWorld(progress: (step: string) => void): Promise<DemoWorld> {
  const [issuer, organizer, ana, ben, exchange, chloe, dan] = Array.from({ length: 7 }, () =>
    Keypair.random(),
  ) as [Keypair, Keypair, Keypair, Keypair, Keypair, Keypair, Keypair];
  const asset = new Asset("DEMOUSD", issuer.publicKey());

  progress("Creating test accounts");
  await Promise.all(
    [issuer, organizer, ana, ben, exchange, chloe].map((key) => fund(key.publicKey())),
  );

  progress("Issuing a demo dollar");
  const trust = (key: Keypair) => Operation.changeTrust({ asset, source: key.publicKey() });
  await submitClassic(
    issuer,
    [
      trust(organizer),
      trust(ana),
      trust(exchange),
      Operation.manageData({
        name: "config.memo_required",
        value: "1",
        source: exchange.publicKey(),
      }),
      Operation.payment({ destination: organizer.publicKey(), asset, amount: "1000" }),
    ],
    [organizer, ana, exchange],
  );

  progress("Making the demo dollar usable from contracts");
  await deployAssetContract(issuer, asset);

  const line = (name: string, key: Keypair, amount: string): Line => ({
    name,
    to: key.publicKey(),
    confirmer: key.publicKey(),
    amount: toUnits(amount),
  });
  const lines: Line[] = [
    line("Ana", ana, "300"),
    line("Ben", ben, "200"),
    {
      ...line("Chloe", chloe, "125"),
      to: withMemoId(exchange.publicKey(), "4815162342"),
    },
    line("Dan", dan, "75"),
  ];
  return { asset, organizer, ana, ben, exchange, chloe, dan, lines };
}
