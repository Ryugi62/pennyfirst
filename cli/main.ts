import { readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { Keypair } from "@stellar/stellar-sdk";
import { fromUnits, toUnits } from "../src/amount.ts";
import { Pennyfirst, State, UnclearError } from "../src/contract.ts";
import { parseList, type Line } from "../src/list.ts";
import { assetOf, parseAsset, txUrl } from "../src/network.ts";
import { openBatch } from "../src/open.ts";
import { bounceReason, preflight } from "../src/preflight.ts";
import { fromHex, payeePath } from "../src/secret.ts";
import { runDemo } from "./demo.ts";

const HELP = `Pennyfirst (Stellar testnet)

  demo                                   Run the whole flow with throwaway accounts
  check   <list.csv> --token <asset>     Report bad addresses. Moves no money
  open    <list.csv> --token <asset>     Lock the payouts and send the tests
          [--test 1] [--days 7] [--site <url>]
  status  <batch>                        Show where every payout is
  confirm <batch> <index> <code>         Payee: the test arrived, send the rest
  retry   <batch> <index>                Send a bounced test again
  reclaim <batch>                        Organizer: take back what nobody confirmed

<asset> is XLM or CODE:ISSUER.
open, confirm, retry and reclaim sign with the key in STELLAR_SECRET.`;

function signer(): Keypair {
  const secret = process.env.STELLAR_SECRET;
  if (!secret) throw new Error("Set STELLAR_SECRET to the testnet secret key that should sign.");
  return Keypair.fromSecret(secret);
}

async function readList(path: string): Promise<Line[]> {
  const { lines, errors } = parseList(await readFile(path, "utf8"));
  for (const { row, message } of errors) console.error(`Row ${row}: ${message}`);
  if (errors.length > 0) throw new Error("Fix the rows above. Nothing was sent.");
  return lines;
}

async function check(path: string, token: string): Promise<boolean> {
  const lines = await readList(path);
  const findings = await preflight(lines, parseAsset(token));
  let clean = true;
  lines.forEach((line, i) => {
    const found = findings[i]!;
    if (found.some((f) => f.level === "stop")) clean = false;
    console.log(`${found.length === 0 ? "ok   " : found[0]!.level.padEnd(5)} ${line.name}`);
    for (const f of found) console.log(`        ${f.text}`);
  });
  return clean;
}

export async function status(id: bigint): Promise<void> {
  const app = await Pennyfirst.connect();
  const [batch, payouts] = await Promise.all([app.batch(id), app.payouts(id)]);
  const code = (await assetOf(batch.token)).getCode();
  console.log(`Batch ${id}, deadline ${new Date(Number(batch.deadline) * 1000).toISOString()}`);
  payouts.forEach((p, i) => {
    const note = p.state === State.Bounced ? `  ${bounceReason(p.reason, code)}` : "";
    const paid = `${fromUnits(p.sent)} of ${fromUnits(p.amount)} ${code}`;
    console.log(`  ${i}  ${State[p.state]!.padEnd(9)}  ${paid.padEnd(22)}${note}`);
  });
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      token: { type: "string", default: "XLM" },
      test: { type: "string", default: "1" },
      days: { type: "string", default: "7" },
      site: { type: "string", default: "https://ryugi62.github.io/pennyfirst/" },
    },
  });
  const [command, first, second, third] = positionals;
  const need = (value: string | undefined, what: string) => {
    if (!value) throw new Error(`Missing ${what}.\n\n${HELP}`);
    return value;
  };

  switch (command) {
    case "demo":
      return runDemo(status);
    case "check":
      process.exitCode = (await check(need(first, "list file"), values.token)) ? 0 : 1;
      return;
    case "open": {
      const path = need(first, "list file");
      const lines = await readList(path);
      const opened = await openBatch(
        signer(),
        parseAsset(values.token),
        lines,
        toUnits(values.test),
        Number(values.days) * 86_400,
      );
      const links = lines.map(
        (l, i) => `${l.name},${values.site}${payeePath(opened.value, i, opened.codes[i]!)}`,
      );
      const file = `batch-${opened.value}-links.csv`;
      await writeFile(file, links.join("\n") + "\n", { mode: 0o600 });
      console.log(txUrl(opened.hash));
      await status(opened.value);
      console.log(`Private payee links saved to ${file}. Send each one only to its payee.`);
      return;
    }
    case "status":
      return status(BigInt(need(first, "batch id")));
    case "confirm": {
      const [id, index] = [BigInt(need(first, "batch id")), Number(need(second, "payout index"))];
      const app = await Pennyfirst.connect(signer());
      const payout = (await app.payouts(id))[index];
      if (!payout) throw new Error("There is no such payout.");
      console.log(`Releasing the rest to ${payout.to}`);
      const { hash } = await app.confirm(id, index, payout.to, fromHex(need(third, "code")));
      return console.log(txUrl(hash));
    }
    case "retry": {
      const app = await Pennyfirst.connect(signer());
      const id = BigInt(need(first, "batch id"));
      const { hash, value } = await app.retry(id, Number(need(second, "payout index")));
      return console.log(`${State[value]}  ${txUrl(hash)}`);
    }
    case "reclaim": {
      const app = await Pennyfirst.connect(signer());
      const { hash, value } = await app.reclaim(BigInt(need(first, "batch id")));
      return console.log(`${fromUnits(value)} returned  ${txUrl(hash)}`);
    }
    default:
      console.log(HELP);
      if (command) process.exitCode = 1;
  }
}

main().catch((error: Error) => {
  console.error(error.message);
  if (error instanceof UnclearError) console.error(error.url);
  process.exitCode = 1;
});
