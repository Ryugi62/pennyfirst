import assert from "node:assert/strict";
import { test } from "node:test";
import { isBusy, patiently } from "./busy.ts";

test("a busy RPC is told apart from an answer that will not change", () => {
  assert.equal(isBusy(new Error("preflight queue full; retry later")), true);
  assert.equal(isBusy(new Error("HTTP 429 Too Many Requests")), true);
  assert.equal(isBusy(new Error("fetch failed")), true);
  assert.equal(isBusy(new Error("This account has not added DEMOUSD yet.")), false);
  assert.equal(isBusy(new Error("HostError: Error(Contract, #13)")), false);
});

test("a busy answer is waited out, anything else is passed on at once", async () => {
  let tries = 0;
  const answer = await patiently(async () => {
    if (++tries < 3) throw new Error("preflight queue full; retry later");
    return "read";
  });
  assert.equal(answer, "read");
  assert.equal(tries, 3);

  let once = 0;
  await assert.rejects(
    patiently(async () => {
      once++;
      throw new Error("There is no such payout.");
    }),
    /no such payout/,
  );
  assert.equal(once, 1);
});
