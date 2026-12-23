import { fromUnits } from "../src/amount.ts";
import { type Payout, State } from "../src/contract.ts";
import { bounceReason } from "../src/preflight.ts";
import { h } from "./dom.ts";

/** The line a payout travels: the penny goes first, the rest follows it. */
export function track(state: State, animate = false): HTMLElement {
  return h(
    "div",
    { class: `track ${State[state]!.toLowerCase()}${animate ? " moving" : ""}`, "aria-hidden": "true" },
    h("span", { class: "rest" }),
    h("span", { class: "penny" }),
  );
}

const PILL = {
  [State.Bounced]: "Bounced",
  [State.Testing]: "Waiting",
  [State.Paid]: "Paid",
  [State.Reclaimed]: "Taken back",
};

/** The top line of a payout: who, how it stands, how much. */
export const headline = (name: string, state: State, amount: string) =>
  h(
    "div",
    { class: "who" },
    h("strong", {}, name),
    h(
      "div",
      {},
      h("span", { class: `pill ${State[state]!.toLowerCase()}` }, PILL[state]),
      h("span", { class: "amount" }, amount),
    ),
  );

/** Date and time are written apart, because browsers disagree on what goes between them. */
export function shortDate(seconds: bigint): string {
  const at = new Date(Number(seconds) * 1000);
  const day = at.toLocaleDateString("en", { month: "short", day: "numeric" });
  return `${day}, ${at.toLocaleTimeString("en", { hour: "numeric", minute: "2-digit" })}`;
}

export function statusText(payout: Payout, code: string): string {
  const { state, sent, amount, reason } = payout;
  switch (state) {
    case State.Bounced:
      return `${bounceReason(reason, code)} ${fromUnits(amount - sent)} ${code} is safe in the contract.`;
    case State.Testing:
      return `Test arrived. ${fromUnits(amount - sent)} ${code} waits for a yes.`;
    case State.Paid:
      return "Paid in full.";
    case State.Reclaimed:
      return `${fromUnits(amount - sent)} ${code} went back to the sender.`;
  }
}
