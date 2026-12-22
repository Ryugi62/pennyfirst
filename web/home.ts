import { toUnits } from "../src/amount.ts";
import { State } from "../src/contract.ts";
import { DEMO_TEST_AMOUNT, createDemoWorld } from "../src/demo.ts";
import { LIST_FORMAT, parseList } from "../src/list.ts";
import { parseAsset } from "../src/network.ts";
import { openBatch } from "../src/open.ts";
import { preflight } from "../src/preflight.ts";
import { toHex } from "../src/secret.ts";
import { action, h } from "./dom.ts";
import { organizerKey, rememberKeys, saveNotes } from "./store.ts";
import { track } from "./track.ts";

const DEMO_MINUTES = 10;

export function homePage(root: HTMLElement): void {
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
        demoButton(),
      ),
      example(),
    ),
    ownList(),
  );
}

function demoButton(): HTMLElement {
  const step = h("p", { class: "step", role: "status" });
  const start = async () => {
    try {
      const world = await createDemoWorld((text) => (step.textContent = `${text}…`));
      rememberKeys(world.organizer, world.ana, world.ben, world.chloe);
      step.textContent = "Sending four test payments…";
      const deadline = new Date(Date.now() + DEMO_MINUTES * 60_000);
      const opened = await openBatch(
        world.organizer,
        world.asset,
        world.lines,
        DEMO_TEST_AMOUNT,
        deadline,
      );
      saveNotes(opened.value, {
        names: world.lines.map((l) => l.name),
        codes: opened.codes.map(toHex),
      });
      location.hash = `#/batch/${opened.value}`;
    } finally {
      step.textContent = "";
    }
  };
  return h(
    "div",
    { class: "start" },
    action("Run it with test money", "Setting up…", start, "primary"),
    step,
    h("p", { class: "note" }, "Takes about 30 seconds, longer when others run it at the same time. No wallet needed, and every payment is a real testnet transaction."),
  );
}

function example(): HTMLElement {
  const row = (name: string, amount: string, state: State, text: string) =>
    h(
      "li",
      {},
      h("div", { class: "who" }, h("strong", {}, name), h("span", { class: "amount" }, amount)),
      track(state, true),
      h("p", { class: "state" }, text),
    );
  return h(
    "ul",
    { class: "payees example", "aria-label": "Example of a payout list" },
    row("Ana", "300", State.Paid, "Said yes. Paid in full."),
    row("Chloe", "125", State.Testing, "Test arrived. 124 waits for a yes."),
    row("Ben", "200", State.Bounced, "Has not added this token yet. Nothing lost."),
  );
}

function ownList(): HTMLElement {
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

  const open = async () => {
    const lines = await check();
    if (!lines) return;
    const dayCount = Number(days.value);
    if (!(dayCount > 0)) throw new Error("Enter how many days people have to confirm.");
    const opened = await openBatch(
      await organizerKey(),
      parseAsset(token.value.trim()),
      lines,
      toUnits(test.value),
      new Date(Date.now() + dayCount * 86_400_000),
    );
    saveNotes(opened.value, { names: lines.map((l) => l.name), codes: opened.codes.map(toHex) });
    location.hash = `#/batch/${opened.value}`;
  };

  return h(
    "section",
    { class: "own" },
    h("h2", {}, "Try your own list"),
    h("p", {}, "This browser gets its own test account with 10,000 test XLM to pay from."),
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
      action("Lock the money and send tests", "Sending…", open, "primary"),
    ),
    report,
  );
}
