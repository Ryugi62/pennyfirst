import assert from "node:assert/strict";
import { test } from "node:test";
import { Asset, Keypair } from "@stellar/stellar-sdk";
import { withMemoId } from "./address.ts";
import { toUnits } from "./amount.ts";
import { type AccountFacts, inspect } from "./preflight.ts";

const issuer = Keypair.random().publicKey();
const payee = Keypair.random().publicKey();
const asset = new Asset("USDX", issuer);
const line = (to = payee) => ({ name: "Ana", to, confirmer: payee, amount: toUnits("100") });

function facts(trustline: object | null, data: Record<string, string> = {}): AccountFacts {
  const held = trustline && {
    asset_type: "credit_alphanum4",
    asset_code: "USDX",
    asset_issuer: issuer,
    balance: "0",
    limit: "1000",
    is_authorized: true,
    is_clawback_enabled: false,
    ...trustline,
  };
  return { balances: held ? [held] : [], data_attr: data } as unknown as AccountFacts;
}
const stops = (to: string, f: AccountFacts) =>
  inspect(line(to), asset, f).filter((x) => x.level === "stop").map((x) => x.text);

test("a ready account has no findings", () => {
  assert.deepEqual(inspect(line(), asset, facts({})), []);
});

test("each way a payment can fail is named", () => {
  assert.match(stops(payee, null)[0]!, /does not exist/);
  assert.match(stops(payee, facts(null))[0]!, /has not added USDX/);
  assert.match(stops(payee, facts({ is_authorized: false }))[0]!, /not authorized/);
  assert.match(stops(payee, facts({ limit: "50" }))[0]!, /too low/);
  assert.match(stops(issuer, facts({}))[0]!, /destroyed/);
});

test("an exchange address needs its memo id", () => {
  const exchange = facts({}, { "config.memo_required": "MQ==" });
  assert.match(stops(payee, exchange)[0]!, /memo id/);
  assert.deepEqual(stops(withMemoId(payee, "42"), exchange), []);
});

test("clawback is a warning, not a stop", () => {
  const found = inspect(line(), asset, facts({ is_clawback_enabled: true }));
  assert.deepEqual(found.map((f) => f.level), ["warn"]);
});
