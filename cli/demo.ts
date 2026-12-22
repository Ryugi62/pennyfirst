import { fromUnits } from "../src/amount.ts";
import { Pennyfirst } from "../src/contract.ts";
import { DEMO_TEST_AMOUNT, createDemoWorld } from "../src/demo.ts";
import { CONTRACT_ID, addToken, contractUrl, txUrl } from "../src/network.ts";
import { openBatch } from "../src/open.ts";
import { preflight } from "../src/preflight.ts";
import { newCode } from "../src/secret.ts";

const DEADLINE_MS = 30_000;

/** The whole flow on testnet with real transactions, in about a minute. */
export async function runDemo(status: (batch: bigint) => Promise<void>): Promise<void> {
  const say = (text: string) => console.log(`\n${text}`);
  const tx = (label: string, hash: string) => console.log(`  ${label.padEnd(26)}${txUrl(hash)}`);

  console.log(`Contract  ${contractUrl(CONTRACT_ID)}`);
  const world = await createDemoWorld((step) => console.log(`${step}...`));
  const { organizer, ana, ben, chloe, asset, lines } = world;

  say("1. Check the list before sending anything");
  (await preflight(lines, asset)).forEach((found, i) =>
    console.log(`  ${lines[i]!.name.padEnd(7)}${found.map((f) => f.text).join(" ") || "ok"}`),
  );

  say("2. Send everyone 1 DEMOUSD and lock the rest, bad addresses included");
  const deadline = new Date(Date.now() + DEADLINE_MS);
  const opened = await openBatch(organizer, asset, lines, DEMO_TEST_AMOUNT, deadline);
  const batch = opened.value;
  tx("open", opened.hash);
  await status(batch);

  say("3. Someone who can sign for Ana's address but has no link tries to confirm");
  const asAna = await Pennyfirst.connect(ana);
  const refusal = await asAna.confirm(batch, 0, lines[0]!.to, newCode()).then(
    () => {
      throw new Error("The contract accepted a wrong code.");
    },
    (error: Error) => error.message,
  );
  console.log(`  Refused: ${refusal}`);

  say("4. Ben adds the token and the test is sent again");
  tx("add token", await addToken(ben, asset));
  const asBen = await Pennyfirst.connect(ben);
  tx("retry", (await asBen.retry(batch, 1)).hash);

  say("5. Ana, Ben and Chloe confirm, and the rest arrives");
  const asChloe = await Pennyfirst.connect(chloe);
  const confirmed = await Promise.all(
    [asAna, asBen, asChloe].map((app, i) =>
      app.confirm(batch, i, lines[i]!.to, opened.codes[i]!),
    ),
  );
  confirmed.forEach(({ hash, value }, i) => tx(`${lines[i]!.name} +${fromUnits(value)}`, hash));

  say("6. Dan's address never existed. After the deadline the organizer takes his part back");
  // The contract compares ledger time, which can trail the clock by a few seconds.
  await new Promise((r) => setTimeout(r, Math.max(0, deadline.getTime() - Date.now()) + 8_000));
  const back = await (await Pennyfirst.connect(organizer)).reclaim(batch);
  tx(`reclaim ${fromUnits(back.value)}`, back.hash);
  await status(batch);
  if (back.value !== lines[3]!.amount) throw new Error("The organizer got the wrong amount back.");
}
