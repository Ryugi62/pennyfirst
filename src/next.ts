import { State } from "./contract.ts";

/** A payout as this browser sees it. */
export interface Row {
  name: string;
  state: State;
  reason: number;
  /** This browser holds the payee's link and key, so their page can answer. */
  canOpen: boolean;
  /** On that page, adding the token is all that is missing. */
  canAddToken: boolean;
}

export interface NextStep {
  text: string;
  /** The one button to stand out: a row's link, taking the money back, or none. */
  press: number | "take back" | null;
}

/** The one thing to do next on a payout list, or null when it is not this person's move. */
export function nextStep({ rows, late, held, code, isSender }: {
  rows: Row[];
  late: boolean;
  /** What the contract still holds, in words. */
  held: string;
  code: string;
  isSender: boolean;
}): NextStep | null {
  const waiting = rows.filter((r) => r.state === State.Testing);
  const bounced = rows.filter((r) => r.state === State.Bounced);
  const say = (text: string, press: NextStep["press"] = null): NextStep => ({ text, press });

  if (waiting.length + bounced.length === 0) return say("Everything is settled.");
  if (late) {
    return isSender
      ? say(`The deadline has passed. You can take back ${held}.`, "take back")
      : say(`The deadline has passed. The sender can take back ${held}.`);
  }

  const answer = waiting.find((r) => r.canOpen);
  if (answer) {
    return say(
      `Next: open ${answer.name}'s page and answer as the payee. This browser holds the test keys.`,
      rows.indexOf(answer),
    );
  }
  if (waiting.length > 0) return isSender ? say("Next: send each person their private link.") : null;

  const add = bounced.find((r) => r.canAddToken);
  if (add) return say(`Next: open ${add.name}'s page and add ${code}.`, rows.indexOf(add));

  const wrong = bounced.find((r) => r.reason === NO_ACCOUNT);
  return isSender && wrong ? say(`Next: correct ${wrong.name}'s address.`) : null;
}

/** The contract's own code for an address nobody ever created. */
export const NO_ACCOUNT = 100;
/** The token's code for an account that has not added it. */
export const NOT_ADDED = 13;
