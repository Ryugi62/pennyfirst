import assert from "node:assert/strict";
import { test } from "node:test";
import { Keypair } from "@stellar/stellar-sdk";
import { splitMuxed } from "./address.ts";
import { fromUnits, toUnits } from "./amount.ts";
import { parseList } from "./list.ts";

const account = () => Keypair.random().publicKey();

test("amounts keep all seven decimals", () => {
  assert.equal(toUnits("12.0000001"), 120_000_001n);
  assert.equal(fromUnits(120_000_001n), "12.0000001");
  assert.equal(fromUnits(toUnits("300")), "300");
  assert.throws(() => toUnits("1.00000001"));
  assert.throws(() => toUnits("-1"));
});

test("a payee signs with their own address unless another wallet is given", () => {
  const ana = account();
  const { lines, errors } = parseList(`name,address,amount\nAna, ${ana}, 300`);
  assert.deepEqual(errors, []);
  assert.deepEqual(lines, [{ name: "Ana", to: ana, confirmer: ana, amount: toUnits("300") }]);
});

test("an exchange memo id becomes part of the address and needs a wallet", () => {
  const [exchange, wallet] = [account(), account()];
  const ok = parseList(`Chloe, ${exchange}, 125, 4815162342, ${wallet}`);
  assert.deepEqual(splitMuxed(ok.lines[0]!.to), { account: exchange, id: "4815162342" });
  assert.equal(ok.lines[0]!.confirmer, wallet);
  assert.match(parseList(`Chloe, ${exchange}, 125, 42`).errors[0]!.message, /add a wallet/);
});

test("mistyped addresses and secret keys are refused by row", () => {
  const good = account();
  const typo = good.slice(0, -1) + (good.endsWith("A") ? "B" : "A");
  const { lines, errors } = parseList(`A, ${good}, 1\nB, ${typo}, 1\nC, ${Keypair.random().secret()}, 1`);
  assert.equal(lines.length, 1);
  assert.deepEqual(errors.map((e) => e.row), [2, 3]);
  assert.match(errors[1]!.message, /secret key/);
});
