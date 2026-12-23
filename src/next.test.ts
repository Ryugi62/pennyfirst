import assert from "node:assert/strict";
import { test } from "node:test";
import { State } from "./contract.ts";
import { type Row, nextStep } from "./next.ts";

const row = (name: string, state: State, more: Partial<Row> = {}): Row => ({
  name,
  state,
  reason: 0,
  hasLink: true,
  canOpen: false,
  ownWallet: true,
  ...more,
});
const ask = (rows: Row[], more: Partial<Parameters<typeof nextStep>[0]> = {}) =>
  nextStep({ rows, late: false, held: "399 DEMOUSD", code: "DEMOUSD", isSender: true, ...more });

const ana = row("Ana", State.Testing, { canOpen: true });
const ben = row("Ben", State.Bounced, { reason: 13, canOpen: true });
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

const bounced = (name: string, reason: number, more: Partial<Row> = {}) => row(name, State.Bounced, { reason, ...more });
const says = (rows: Row[], text: string) => assert.deepEqual(ask(rows), { text, press: null });

test("payees who have to add the token get their links, counted when there are several", () => {
  says([paid, bounced("Ben", 13)], "Next: send Ben their private link, so they can add DEMOUSD.");
  says([bounced("Ben", 13), paid, bounced("Eve", 13)], "Next: send 2 people their private links, so they can add DEMOUSD.");
});

test("an address the payee does not hold needs replacing, even when their wallet's key is here", () => {
  for (const reason of [13, 10, 11]) {
    for (const canOpen of [false, true]) {
      says(
        [paid, bounced("Ben", reason, { ownWallet: false, canOpen })],
        "Next: ask Ben for another address. This one cannot take DEMOUSD.",
      );
    }
  }
});

test("a limit or a missing approval is fixed first, then the test goes again", () => {
  says([bounced("Ben", 10)], "Next: ask Ben to raise their DEMOUSD limit, then send the test again.");
  says([bounced("Ben", 11)], "Next: ask the DEMOUSD issuer to approve Ben's account, then send the test again.");
});

test("a refusal nobody can explain is tried once more", () => {
  for (const ownWallet of [true, false]) {
    says([bounced("Ben", 9, { ownWallet })], "Next: send Ben's test again. If it bounces, ask for another address.");
  }
});

test("bounced payees are taken in the order of the table, then of the list", () => {
  const order = [
    bounced("Dan", 100),
    bounced("Ben", 13),
    bounced("Chloe", 13, { ownWallet: false }),
    bounced("Finn", 10),
    bounced("Gus", 11),
    bounced("Hal", 9),
  ];
  const firsts = order.map((_, i) => ask(order.slice(i).reverse())!.text);
  assert.deepEqual(
    firsts.map((text) => /Dan|Ben|Chloe|Finn|Gus|Hal/.exec(text)?.[0]),
    ["Dan", "Ben", "Chloe", "Finn", "Gus", "Hal"],
  );
  assert.match(ask([bounced("Ida", 10), bounced("Finn", 10)])!.text, /Ida/);
});

test("a bounced payee whose link is not here is passed over, and a stranger sees nothing", () => {
  const lost = bounced("Payee 1", 13, { hasLink: false });
  assert.equal(ask([lost]), null);
  says([lost, bounced("Ben", 13)], "Next: send Ben their private link, so they can add DEMOUSD.");
  for (const reason of [13, 10, 11, 9]) assert.equal(ask([bounced("Ben", reason)], { isSender: false }), null);
});
