import { fromUnits } from "../src/amount.ts";
import { type Payout, State } from "../src/contract.ts";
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

export function statusText(payout: Pick<Payout, "state" | "sent" | "amount">, code: string): string {
  const { state, sent, amount } = payout;
  switch (state) {
    case State.Bounced:
      return `Test bounced. ${fromUnits(amount - sent)} ${code} is safe in the contract.`;
    case State.Testing:
      return `Test arrived. ${fromUnits(amount - sent)} ${code} waits for a yes.`;
    case State.Paid:
      return "Paid in full.";
    case State.Reclaimed:
      return `${fromUnits(amount - sent)} ${code} went back to the sender.`;
  }
}
