import { Asset, Horizon, NotFoundError } from "@stellar/stellar-sdk";
import { addressKind, splitMuxed } from "./address.ts";
import type { Line } from "./list.ts";
import { horizon } from "./network.ts";

export interface Finding {
  level: "stop" | "warn";
  text: string;
}

/** What the network says about one destination. Null when it does not exist. */
export type AccountFacts = Pick<Horizon.AccountResponse, "balances" | "data_attr"> | null;

export async function fetchFacts(address: string): Promise<Horizon.AccountResponse | null> {
  try {
    return await horizon.loadAccount(splitMuxed(address).account);
  } catch (error) {
    if (error instanceof NotFoundError) return null;
    throw error;
  }
}

/** Whether the account can spend 1 XLM on fees, beyond the 0.5 XLM it must keep per entry. */
export function canPayFees(facts: Pick<Horizon.AccountResponse, "balances" | "subentry_count"> | null): boolean {
  const xlm = facts?.balances.find((b) => b.asset_type === "native");
  if (!facts || !xlm) return false;
  return Number(xlm.balance) - Number(xlm.selling_liabilities) - (2 + facts.subentry_count) * 0.5 >= 1;
}

/** Reads each destination and reports what would go wrong, before any money moves. */
export async function preflight(lines: Line[], asset: Asset): Promise<Finding[][]> {
  const findings = await Promise.all(
    lines.map(async (line) =>
      addressKind(line.to) === "contract" ? [] : inspect(line, asset, await fetchFacts(line.to)),
    ),
  );
  const seen = new Map<string, string>();
  lines.forEach((line, i) => {
    const first = seen.get(line.to);
    if (first) findings[i]!.push({ level: "warn", text: `Same destination as ${first}.` });
    else seen.set(line.to, line.name);
  });
  return findings;
}

export function inspect(line: Line, asset: Asset, facts: AccountFacts): Finding[] {
  const stop = (text: string): Finding => ({ level: "stop", text });
  const { account, id } = splitMuxed(line.to);
  if (!facts) return [stop("This account does not exist on the network.")];

  const found: Finding[] = [];
  if (!asset.isNative() && account === asset.getIssuer()) {
    return [stop("This is the token's issuer. Anything sent here is destroyed.")];
  }
  // SEP-29: exchanges set this so senders do not forget the memo.
  if ("config.memo_required" in facts.data_attr && id === null) {
    found.push(stop("This address needs a memo id. Without one the exchange cannot credit it."));
  }
  if (!asset.isNative()) {
    const trustline = facts.balances.find(
      (b) =>
        "asset_code" in b && b.asset_code === asset.getCode() && b.asset_issuer === asset.getIssuer(),
    );
    if (!trustline || !("limit" in trustline)) {
      found.push(stop(`This account has not added ${asset.getCode()} yet.`));
    } else {
      if (!trustline.is_authorized) {
        found.push(stop(`The issuer has not authorized this account to hold ${asset.getCode()}.`));
      }
      const room = Number(trustline.limit) - Number(trustline.balance);
      if (room < Number(line.amount) / 1e7) {
        found.push(stop("This account's limit for the token is too low for the amount."));
      }
      if (trustline.is_clawback_enabled) {
        found.push({ level: "warn", text: "The issuer can take this token back after payment." });
      }
    }
  }
  return found;
}

/** The reason stored with a bounced test, in words. */
export function bounceReason(reason: number, code: string): string {
  switch (reason) {
    case 100:
      return "This account does not exist on the network.";
    case 13:
      return `This account has not added ${code} yet.`;
    case 11:
      return `The issuer has not authorized this account to hold ${code}.`;
    case 10:
      return "This account's limit for the token is too low.";
    default:
      return `The token refused the transfer (code ${reason}).`;
  }
}
