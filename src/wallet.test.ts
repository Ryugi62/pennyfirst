import assert from "node:assert/strict";
import { test } from "node:test";
import { Account, Keypair, Networks, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { PASSPHRASE } from "./network.ts";
import { canPayFees } from "./preflight.ts";
import { type Ask, WalletError, WalletSigner, walletError } from "./wallet.ts";

const owner = Keypair.random();
const bump = (to: string, sequence: string) =>
  new TransactionBuilder(new Account(owner.publicKey(), sequence), { fee: "100", networkPassphrase: PASSPHRASE })
    .addOperation(Operation.bumpSequence({ bumpTo: to }))
    .setTimeout(300)
    .build();
const request = () => bump("5", "1").toXdr();

/** A wallet that signs what it is given with `key`, as if on `passphrase`. */
const signs =
  (key: Keypair, passphrase: string = PASSPHRASE): Ask =>
  async (xdr) => {
    const tx = TransactionBuilder.fromXdr(xdr, passphrase);
    tx.sign(key);
    return tx.toXdr();
  };
const kind = (expected: string) => (error: unknown) => error instanceof WalletError && error.kind === expected;

test("a wallet's refusals are told apart, also when they are not errors", () => {
  assert.equal(walletError({ code: -4, message: "The user rejected this request." }).kind, "declined");
  assert.equal(walletError({ code: -1, message: "Request rejected from the wallet" }).kind, "declined");
  assert.equal(walletError({ code: -1, message: "no elements in sequence" }).kind, "declined");
  assert.equal(walletError({ code: -1, message: "The wallet is locked" }).kind, "locked");
  assert.equal(walletError({ code: -1, message: "Something else" }).kind, "failed");
  assert.equal(walletError("odd").kind, "failed");
  const own = new WalletError("moved");
  assert.equal(walletError(own), own);
});

test("a signature by the right account passes through", async () => {
  const signer = new WalletSigner(owner.publicKey(), signs(owner));
  const { signedTxXdr } = await signer.signTransaction(request());
  assert.equal(TransactionBuilder.fromXdr(signedTxXdr, PASSPHRASE).signatures.length, 1);
});

test("it says when the wallet is asked and when it has signed, each time", async () => {
  const seen: boolean[] = [];
  const signer = new WalletSigner(owner.publicKey(), signs(owner));
  signer.begin((isAsking) => seen.push(isAsking));
  await signer.signTransaction(request());
  await signer.signTransaction(request());
  assert.deepEqual(seen, [true, false, true, false]);
});

test("a signature by another account or for another network is not used", async () => {
  const other = new WalletSigner(owner.publicKey(), signs(Keypair.random()));
  await assert.rejects(other.signTransaction(request()), kind("mismatch"));
  const mainnet = new WalletSigner(owner.publicKey(), signs(owner, Networks.PUBLIC));
  await assert.rejects(mainnet.signTransaction(request()), kind("mismatch"));
});

test("a transaction the wallet changed is not used", async () => {
  const swapped = new WalletSigner(owner.publicKey(), async () => {
    const tx = bump("99", "9");
    tx.sign(owner);
    return tx.toXdr();
  });
  await assert.rejects(swapped.signTransaction(request()), kind("mismatch"));
});

test("a signature that arrives after cancelling is thrown away", async () => {
  let answer = () => {};
  const late = new Promise<void>((resolve) => (answer = resolve));
  const seen: boolean[] = [];
  const signer = new WalletSigner(owner.publicKey(), async (xdr) => {
    await late;
    return signs(owner)(xdr);
  });
  signer.begin((isAsking) => seen.push(isAsking));
  const asked = signer.signTransaction(request());
  signer.cancel();
  await assert.rejects(asked, kind("cancelled"));
  answer();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(seen, [true]);
});

test("cancelling before the wallet is asked keeps it from being asked", async () => {
  let asked = 0;
  const signer = new WalletSigner(owner.publicKey(), async (xdr) => (asked++, xdr));
  signer.begin();
  signer.cancel();
  await assert.rejects(signer.signTransaction(request()), kind("cancelled"));
  assert.equal(asked, 0);
  signer.begin();
  await assert.rejects(signer.signTransaction(request()), kind("mismatch")); // it came back unsigned
  assert.equal(asked, 1);
});

test("fees need XLM beyond what the account must keep", () => {
  const holds = (balance: string, subentries: number) =>
    ({
      data_attr: {},
      subentry_count: subentries,
      balances: [{ asset_type: "native", balance, buying_liabilities: "0", selling_liabilities: "0" }],
    }) as unknown as Parameters<typeof canPayFees>[0];
  assert.equal(canPayFees(null), false);
  assert.equal(canPayFees(holds("10000", 0)), true);
  assert.equal(canPayFees(holds("1.9", 0)), false);
  assert.equal(canPayFees(holds("3", 4)), false);
  assert.equal(canPayFees(holds("4", 4)), true);
});
