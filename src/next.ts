import { State } from "./contract.ts";

/** A payout as this browser sees it. */
export interface Row {
  name: string;
  state: State;
  reason: number;
  /** This browser knows the payee's private link. */
  hasLink: boolean;
  /** It holds their key as well, so their page can answer. */
  canOpen: boolean;
  /** Paid to the wallet that confirms, not to an exchange or someone else's account. */
  ownWallet: boolean;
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

  const add = bounced.find((r) => r.canOpen && needsToken(r));
  if (add) return say(`Next: open ${add.name}'s page and add ${code}.`, rows.indexOf(add));

  const wrong = bounced.find((r) => r.reason === NO_ACCOUNT);
  if (!isSender) return null;
  if (wrong) return say(`Next: correct ${wrong.name}'s address.`);
  const text = askFor(bounced.filter((r) => r.hasLink), code);
  return text === null ? null : say(text);
}

/** What the sender has to ask someone for, when only bounced tests are left. */
function askFor(bounced: Row[], code: string): string | null {
  const adding = bounced.filter(needsToken);
  if (adding.length > 1) return `Next: send ${adding.length} people their private links, so they can add ${code}.`;
  if (adding[0]) return `Next: send ${adding[0].name} their private link, so they can add ${code}.`;

  const elsewhere = bounced.find((r) => !r.ownWallet && [NOT_ADDED, LIMIT_TOO_LOW, NOT_AUTHORIZED].includes(r.reason));
  if (elsewhere) return `Next: ask ${elsewhere.name} for another address. This one cannot take ${code}.`;

  const full = bounced.find((r) => r.reason === LIMIT_TOO_LOW);
  if (full) return `Next: ask ${full.name} to raise their ${code} limit, then send the test again.`;

  const barred = bounced.find((r) => r.reason === NOT_AUTHORIZED);
  if (barred) return `Next: ask the ${code} issuer to approve ${barred.name}'s account, then send the test again.`;

  const [other] = bounced;
  return other ? `Next: send ${other.name}'s test again. If it bounces, ask for another address.` : null;
}

/** Adding the token on their own page is all that is missing. */
const needsToken = (r: Row) => r.ownWallet && r.reason === NOT_ADDED;

/** The contract's own code for an address nobody ever created. */
export const NO_ACCOUNT = 100;
/** The token's code for an account that has not added it. */
export const NOT_ADDED = 13;
/** The token's code for an account its issuer has not approved. */
export const NOT_AUTHORIZED = 11;
/** The token's code for an account whose own limit is too low. */
export const LIMIT_TOO_LOW = 10;
