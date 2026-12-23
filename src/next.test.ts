import assert from "node:assert/strict";
import { test } from "node:test";
import { State } from "./contract.ts";
import { type Row, nextStep } from "./next.ts";

const row = (name: string, state: State, more: Partial<Row> = {}): Row => ({
  name,
  state,
  reason: 0,
  canOpen: false,
  canAddToken: false,
  ...more,
});
const ask = (rows: Row[], more: Partial<Parameters<typeof nextStep>[0]> = {}) =>
  nextStep({ rows, late: false, held: "399 DEMOUSD", code: "DEMOUSD", isSender: true, ...more });

const ana = row("Ana", State.Testing, { canOpen: true });
const ben = row("Ben", State.Bounced, { reason: 13, canOpen: true, canAddToken: true });
const dan = row("Dan", State.Bounced, { reason: 100 });
const paid = row("Ana", State.Paid);

test("a waiting payee whose key is here comes first", () => {
  assert.deepEqual(ask([dan, ben, ana]), {
    text: "Next: open Ana's page and answer as the payee. This browser holds the test keys.",
    press: 2,
  });
});

test("then the one who only has to add the token", () => {
  assert.deepEqual(ask([paid, ben, dan]), { text: "Next: open Ben's page and add DEMOUSD.", press: 1 });
});

test("a sender without the payees' keys passes the links on", () => {
  assert.deepEqual(ask([row("Mina", State.Testing), dan]), {
    text: "Next: send each person their private link.",
    press: null,
  });
});

test("only a wrong address is left", () => {
  assert.deepEqual(ask([paid, dan]), { text: "Next: correct Dan's address.", press: null });
});

test("after the deadline, taking back wins over everything else", () => {
  assert.deepEqual(ask([ana, ben], { late: true }), {
    text: "The deadline has passed. You can take back 399 DEMOUSD.",
    press: "take back",
  });
  assert.deepEqual(ask([ana, ben], { late: true, isSender: false }), {
    text: "The deadline has passed. The sender can take back 399 DEMOUSD.",
    press: null,
  });
});

test("nothing is held any more, also for a stranger and after the deadline", () => {
  for (const more of [{}, { late: true }, { isSender: false }]) {
    assert.deepEqual(ask([paid, row("Dan", State.Reclaimed)], more), { text: "Everything is settled.", press: null });
  }
});

test("a stranger is told nothing to do", () => {
  assert.equal(ask([row("Payee 1", State.Testing), row("Payee 2", State.Bounced, { reason: 100 })], { isSender: false }), null);
});
