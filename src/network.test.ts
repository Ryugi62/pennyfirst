import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { Horizon, Keypair, nativeToScVal, rpc } from "@stellar/stellar-sdk";
import { BusyError, waitOut } from "./busy.ts";
import { openedBy } from "./contract.ts";
import { TestnetRpc, fund, ledgerIsPast, outcomeOf } from "./network.ts";

// These go through the real SDK. Only the wire is replaced, so the answers have
// the shape the network gives them, not the shape we expect them to have.
type Answer = () => Response;
const json = (body: unknown, status = 200): Answer => () =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const result = (value: unknown) => json({ jsonrpc: "2.0", id: 1, result: value });
const rpcError = (message: string) =>
  json({ jsonrpc: "2.0", id: 1, error: { code: -32603, message } });
const unreachable = (message: string): Answer => () => {
  throw new TypeError(message);
};
const QUEUE_FULL = "preflight queue full; retry later";
const noWait = async () => {};

/** Gives the answers in order, then repeats the last one. Returns how often it was asked. */
function network(...answers: Answer[]): () => number {
  let asked = 0;
  mock.method(globalThis, "fetch", async () => answers[Math.min(asked++, answers.length - 1)]!());
  return () => asked;
}
const rpcServer = () => new TestnetRpc("https://rpc.test", noWait);
const healthy = result({ status: "healthy" });

afterEach(() => mock.restoreAll());

const busyAnswers: Record<string, Answer> = {
  "an RPC error object": rpcError(QUEUE_FULL),
  "a result that carries the error": result({ error: QUEUE_FULL, latestLedger: 1 }),
  "a transaction that was not queued": result({ status: "TRY_AGAIN_LATER", hash: "00" }),
  "HTTP 429": json({}, 429),
  "HTTP 503": json({}, 503),
  "no connection in Node": unreachable("fetch failed"),
  "no connection in Chrome": unreachable("Failed to fetch"),
  "no connection in Safari": unreachable("Load failed"),
};
for (const [name, busy] of Object.entries(busyAnswers)) {
  test(`busy is waited out: ${name}`, async () => {
    const asked = network(busy, busy, healthy);
    assert.equal((await rpcServer().getHealth()).status, "healthy");
    assert.equal(asked(), 3);
  });
}

test("a network that stays busy is reported in words", async () => {
  network(rpcError(QUEUE_FULL));
  await assert.rejects(rpcServer().getHealth(), (error: Error) => {
    assert.ok(error instanceof BusyError);
    assert.match(error.message, /not answering/);
    return true;
  });
});

test("any other refusal is passed on at once, in its own words", async () => {
  const asked = network(rpcError("invalid parameters"));
  await assert.rejects(rpcServer().getHealth(), { message: "invalid parameters" });
  assert.equal(asked(), 1);
});

test("a contract error is an answer, whatever number it carries", async () => {
  const asked = network(result({ status: "healthy", error: "HostError: Error(Contract, #429)" }));
  await rpcServer().getHealth();
  assert.equal(asked(), 1);
});

test("a busy network is not mistaken for a missing account", async () => {
  network(rpcError(QUEUE_FULL));
  await assert.rejects(rpcServer().getAccount(Keypair.random().publicKey()), BusyError);
});

test("Horizon is waited out too", async () => {
  const address = Keypair.random().publicKey();
  const asked = network(json({}, 503), json({ account_id: address, sequence: "1", balances: [] }));
  const horizon = waitOut(new Horizon.Server("https://horizon.test"), noWait);
  await horizon.loadAccount(address);
  assert.equal(asked(), 2);
});

// Creating a test account is the first step of a run, before any money moves.
const testnet = () => waitOut(new Horizon.Server("https://horizon.test"), noWait);
const ADDRESS = Keypair.random().publicKey();
const NO_RESPONSE = "The Stellar test network did not respond. Wait a moment, then run it again.";
const missing = json({ status: 404, title: "Resource Missing" }, 404);

test("a server error while creating a test account says what to do", async () => {
  for (const broken of [json({ status: 500 }, 500), () => new Response("<h1>Oops</h1>", { status: 500 })]) {
    network(broken, missing);
    await assert.rejects(fund(ADDRESS, testnet()), { message: NO_RESPONSE });
    network(broken); // The check whether the account exists fails the same way.
    await assert.rejects(fund(ADDRESS, testnet()), { message: NO_RESPONSE });
    mock.restoreAll();
  }
});

test("a server error after the account was created is not a failure", async () => {
  network(json({}, 500), json({ account_id: ADDRESS, sequence: "1", balances: [] }));
  await fund(ADDRESS, testnet());
});

test("a refusal to create a test account is not called a silent network", async () => {
  network(json({ status: 400, title: "Bad Request" }, 400), missing);
  await assert.rejects(fund(ADDRESS, testnet()), (error: Error) => error.message !== NO_RESPONSE);
});

test("a deadline has passed when the ledger says so, not the clock", async () => {
  const at = (closeTime: number) =>
    ({ getLatestLedger: async () => ({ closeTime: String(closeTime) }) }) as unknown as rpc.Server;
  assert.equal(await ledgerIsPast(1_000n, at(999)), false);
  assert.equal(await ledgerIsPast(1_000n, at(1_000)), false);
  assert.equal(await ledgerIsPast(1_000n, at(1_010)), true);
});

// The last answer to a payment is lost. Asking again must end in a certain answer, or in none.
const HASH = "ab".repeat(32);
const notFound = (closeTime: number) =>
  result({ status: "NOT_FOUND", latestLedger: 1, latestLedgerCloseTime: String(closeTime), oldestLedger: 1, oldestLedgerCloseTime: "0" });
const lookUp = (isOver = () => false) => outcomeOf(HASH, 1_000n, isOver, rpcServer(), noWait);

test("a lost outcome is asked for until the ledger can no longer take the transaction", async () => {
  const asked = network(...Array(20).fill(unreachable("Failed to fetch")), notFound(999), notFound(1_001));
  assert.equal((await lookUp())?.status, "NOT_FOUND");
  assert.equal(asked(), 22);
});

test("a lost outcome stays unknown while nothing answers", async () => {
  network(unreachable("Failed to fetch"));
  let turns = 0;
  assert.equal(await lookUp(() => ++turns > 3), undefined);
});

test("a transaction that can still run is not called lost", async () => {
  network(notFound(999));
  let turns = 0;
  assert.equal(await lookUp(() => ++turns > 3), undefined);
});

// A list sent before a reload is found again by its hash alone.
const handed = { hash: HASH, expires: 1_000 };
const answer = (status: string, oldest = 0) => ({
  getTransaction: async () => ({
    status, latestLedgerCloseTime: 5_000, oldestLedgerCloseTime: oldest, returnValue: nativeToScVal(42n, { type: "u64" }),
  }),
}) as unknown as TestnetRpc;
const find = (from: TestnetRpc, isOver = () => false) => openedBy(handed, isOver, from);

test("a list sent before a reload is found by its transaction", async () => {
  assert.equal(await find(answer("SUCCESS")), 42n);
});

test("a list that never went through can be sent again", async () => {
  await assert.rejects(find(answer("NOT_FOUND")), /did not go through/);
  await assert.rejects(find(answer("FAILED")), /did not go through/);
});

test("an outcome the network no longer keeps is not called a failure", async () => {
  await assert.rejects(find(answer("NOT_FOUND", 1_001)), /too long ago/);
});

test("nothing is said about a list once its page is left", async () => {
  assert.equal(await find(answer("NOT_FOUND"), () => true), undefined);
});
