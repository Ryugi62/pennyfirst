import { toUnits } from "../src/amount.ts";
import { State, UnclearError, openedBy } from "../src/contract.ts";
import { DEMO_TEST_AMOUNT, createDemoWorld } from "../src/demo.ts";
import { LIST_FORMAT, parseList } from "../src/list.ts";
import { parseAsset, txUrl } from "../src/network.ts";
import { openBatch } from "../src/open.ts";
import { preflight } from "../src/preflight.ts";
import { type Warn, action, h } from "./dom.ts";
import { type From, forgetSending, keepCodes, keepSending, organizerKey, rememberKeys, sending } from "./store.ts";
import { stepList } from "./steps.ts";
import { headline, track } from "./track.ts";

const DEMO_SECONDS = 600;

const UNCLEAR =
  "The network stopped answering, so it is not clear whether the money was sent. Do not send it again, even if the transaction page shows no batch number. Keep this page open: it keeps asking, and opens your list as soon as it knows.";

const SENT_EARLIER =
  "You sent a list just before you left this page. Do not send it again. Your list opens here as soon as the network says what became of it.";

export function homePage(root: HTMLElement): () => void {
  let left = false;

  /** Opens the list once its number is known. Whoever left stays where they are and finds it on coming back. */
  const show = async (from: From, find: () => Promise<bigint | undefined>) => {
    try {
      const id = await find();
      if (!left && id !== undefined) location.hash = `#/batch/${id}`;
    } finally {
      if (!left) forgetSending(from);
    }
  };

  const openAndShow: OpenAndShow = (from, warn, ...order) =>
    show(from, async () => {
      const sent = await openBatch(...order, keepCodes, (handed) => {
        // This page may be open anew and telling what became of the last attempt.
        if (left && sending(from)) throw new Error("This page was left, so the list is not sent again.");
        keepSending(from, handed);
      }).catch((error: unknown) => {
        if (!(error instanceof UnclearError)) throw error;
        // The button stays busy meanwhile, so nobody pays twice.
        warn(UNCLEAR, error.url);
        return error.settle(() => left);
      });
      return sent?.value as bigint | undefined;
    });

  const unfinished = (from: From): Unfinished => {
    const earlier = sending(from);
    if (!earlier) return null;
    return async (warn) => {
      await Promise.resolve(); // the page is in place after this, so the text can come into view
      warn(SENT_EARLIER, txUrl(earlier.hash));
      await show(from, () => openedBy(earlier, () => left));
    };
  };

  root.append(
    h(
      "section",
      { class: "hero" },
      h(
        "div",
        {},
        h("h1", {}, "Send one dollar first. The rest follows when it lands."),
        h(
          "p",
          { class: "lead" },
          "Pennyfirst pays a list of people on Stellar. A contract sends everyone a small test and holds the rest until they say it arrived. Wrong addresses cost you a dollar, not the prize.",
        ),
        demoButton(openAndShow, unfinished("demo")),
      ),
      example(),
    ),
    ownList(openAndShow, unfinished("own")),
  );
  return () => void (left = true);
}

type Order = Parameters<typeof openBatch> extends [...infer Order, unknown?, unknown?] ? Order : never;
/** Opens a batch and goes to its page, also when the answer has to be looked up. */
type OpenAndShow = (from: From, warn: Warn, ...order: Order) => Promise<void>;
type Unfinished = ((warn: Warn) => Promise<void>) | null;

function demoButton(openAndShow: OpenAndShow, unfinished: Unfinished): HTMLElement {
  const steps = stepList([
    "Create six test accounts",
    "Issue a demo dollar",
    "Make it usable from contracts",
    "Send four test payments",
  ]);
  const note = h("p", { class: "note" }, "Takes about 30 seconds, longer when others run it at the same time. No wallet needed, and every payment is a real testnet transaction.");
  const start = async (warn: Warn) => {
    note.hidden = true;
    steps.start();
    try {
      const world = await createDemoWorld(steps.next);
      rememberKeys(world.organizer, world.ana, world.ben, world.chloe);
      steps.next();
      const unclear: Warn = (text, lookUp) => {
        steps.rename("Finding out what happened");
        warn(text, lookUp);
      };
      await openAndShow("demo", unclear, world.organizer, world.asset, world.lines, DEMO_TEST_AMOUNT, DEMO_SECONDS);
    } catch (error) {
      steps.fail();
      throw error;
    }
  };
  return h(
    "div",
    { class: "start" },
    action("Run it with test money", "Setting up…", start, "primary", unfinished),
    steps.element,
    note,
  );
}

function example(): HTMLElement {
  const row = (name: string, amount: string, state: State, text: string) =>
    h(
      "li",
      {},
      headline(name, state, `${amount} DEMOUSD`),
      track(state, true),
      h("p", { class: "state" }, text),
    );
  return h(
    "ul",
    { class: "payees example", "aria-label": "Example of a payout list" },
    h("li", { class: "sum" }, h("span", {}, "Example payout list"), h("span", {}, "625 DEMOUSD")),
    row("Ana", "300", State.Paid, "Said yes. Paid in full."),
    row("Chloe", "125", State.Testing, "Test arrived. 124 DEMOUSD waits for a yes."),
    row("Ben", "200", State.Bounced, "Has not added this token yet. Nothing lost."),
  );
}

function ownList(openAndShow: OpenAndShow, unfinished: Unfinished): HTMLElement {
  const field = (label: string, input: HTMLElement, hint?: string) =>
    h("label", {}, h("span", {}, label), input, hint && h("small", {}, hint));
  const list = h("textarea", {
    rows: "5",
    spellcheck: "false",
    placeholder: "Mina, GABC…, 40\nJoon, GEXCHANGE…, 25, 90210, GWALLET…",
  }) as HTMLTextAreaElement;
  const input = (value: string, mode = "text") =>
    h("input", { value, inputmode: mode, spellcheck: "false" }) as HTMLInputElement;
  const token = input("XLM");
  const test = input("1", "decimal");
  const days = input("7", "numeric");
  const report = h("ul", { class: "report" });

  /** Shows problems per person. Returns the list only when every row can be read. */
  const check = async () => {
    const { lines, errors } = parseList(list.value);
    report.replaceChildren(
      ...errors.map((e) => h("li", { class: "stop" }, h("strong", {}, `Row ${e.row}`), e.message)),
    );
    if (errors.length > 0) return null;
    if (lines.length === 0) throw new Error("Add at least one person to the list.");
    const findings = await preflight(lines, parseAsset(token.value.trim()));
    report.replaceChildren(
      ...lines.map((line, i) => {
        const found = findings[i]!;
        const level = found.some((f) => f.level === "stop") ? "stop" : (found[0]?.level ?? "ok");
        const text = found.map((f) => f.text).join(" ") || "Ready to receive.";
        return h("li", { class: level }, h("strong", {}, line.name), text);
      }),
    );
    return lines;
  };

  const open = async (warn: Warn) => {
    const lines = await check();
    if (!lines) return;
    const dayCount = Number(days.value);
    if (!(dayCount > 0)) throw new Error("Enter how many days people have to confirm.");
    await openAndShow(
      "own",
      warn,
      await organizerKey(),
      parseAsset(token.value.trim()),
      lines,
      toUnits(test.value),
      dayCount * 86_400,
    );
  };

  return h(
    "section",
    { class: "own" },
    h(
      "div",
      {},
      h("h2", {}, "Try your own list"),
      h("p", {}, "This browser gets its own test account with 10,000 test XLM to pay from."),
    ),
    h(
      "div",
      { class: "card" },
      field("People", list, `One per line: ${LIST_FORMAT}`),
      h(
        "div",
        { class: "fields" },
        field("Token", token, "XLM or CODE:ISSUER"),
        field("Test payment", test),
        field("Days to confirm", days),
      ),
      h(
        "div",
        { class: "buttons" },
        action("Check addresses", "Checking…", async () => void (await check())),
        action("Lock the money and send tests", "Sending…", open, "primary", unfinished),
      ),
      report,
    ),
  );
}
