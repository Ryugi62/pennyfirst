import { UnclearError } from "../src/contract.ts";
import { fund } from "../src/network.ts";
import { canPayFees, fetchFacts } from "../src/preflight.ts";
import { type Signer, WalletError, type WalletSigner, walletError } from "../src/wallet.ts";
import { action, h, link } from "./dom.ts";
import { type Connection, WALLETS, type Wallet, connect, isInstalled } from "./wallets.ts";

/** The wallet a payee connected. It outlives a redraw of the page, not a reload. */
export interface Session {
  connection: Connection | null;
  /** The right wallet, but it cannot pay the network fee. */
  needsXlm: boolean;
  /** What went wrong just before the page was drawn again. */
  problem: string | null;
}

export const newSession = (): Session => ({ connection: null, needsXlm: false, problem: null });

/** Makes a main button whose work needs a signature. The note under it says what the wallet will ask. */
export type Press = (label: string, busy: string, run: (signer: Signer) => Promise<void>, note?: string) => HTMLElement;

interface Payment {
  /** The account that has to sign. */
  confirmer: string;
  /** The money goes to another account, such as an exchange. */
  isElsewhere: boolean;
  /** What to add when they decline: the money is still there. */
  stillThere: string;
  /** What this payee can do once the right wallet is connected. */
  choices: (press: Press, wallet: Wallet) => Node[];
  /** Another way in, under the list. */
  otherWay: Node;
  /** Runs work during which the page must not be drawn again. */
  hold: (work: () => Promise<void>) => Promise<void>;
  /** Reads the ledger again after a failure. */
  reread: () => void;
}

const short = (address: string) => `${address.slice(0, 4)}…${address.slice(-4)}`;
const icon = ({ id }: Wallet) => h("img", { src: `https://stellar.creit.tech/wallet-icons/${id}.png`, alt: "" });
const hint = ({ name }: Wallet) => `Don’t see it? The ${name} window may be behind this one.`;
const locked = (name: string) => `${name} is locked. Unlock it, then try again.`;
const blocked = (name: string) =>
  `Your browser blocked the ${name} window. Allow pop-ups for this page, then try again. Nothing was sent.`;
const quiet = (text: string, click: () => void) => h("button", { type: "button", class: "quiet", click }, text);
const ask = (title: string, text: string) => h("div", { class: "ask" }, h("h2", {}, title), h("p", {}, text));
const problemText = (text: string | null) => h("p", { class: "problem", role: "alert", hidden: !text }, text);

/** A phone browser cannot take the extension, so offering it there leads nowhere. */
const isPhone = () => matchMedia("(hover: none) and (pointer: coarse)").matches;

/** Lets the payee connect a wallet and answer with it. */
export function walletPanel(session: Session, payment: Payment): HTMLElement {
  const panel = h("div", { class: "choices" });
  const show = (nodes: Node[]) => panel.replaceChildren(...nodes);
  const draw = () => show(session.connection ? connected(session.connection) : list());
  const focus = (selector: string) => panel.querySelector<HTMLElement>(selector)?.focus();

  function backToList(problem: string | null = null) {
    Object.assign(session, newSession());
    show(list(problem));
    focus(".wallets li:not([hidden]) > *");
  }

  const invitation = () =>
    ask(
      "Connect your wallet to answer",
      `${payment.isElsewhere ? "Use your own wallet above, not the exchange." : "Use the wallet with the address above."} Connecting does not move money.`,
    );

  const list = (problem: string | null = null): Node[] => [
    invitation(),
    h("ul", { class: "wallets" }, ...WALLETS.map(row)),
    problemText(problem),
    payment.otherWay,
  ];

  function row(wallet: Wallet): HTMLElement {
    const inside = (text: string) => [icon(wallet), wallet.name, h("small", {}, text)];
    const button = (text: string) => h("button", { type: "button", click: () => start(wallet) }, ...inside(text));
    if (!wallet.install) {
      // Loaded ahead, because a browser only lets a window open right after a press.
      void wallet.load().catch(() => {});
      return h("li", {}, button("Opens a window"));
    }

    const item = h("li", { hidden: isPhone() }, button(""));
    const get = h("a", { href: wallet.install, target: "_blank", rel: "noopener" }, ...inside("Get the extension"));
    get.addEventListener("click", () => {
      // An extension only reaches pages that were opened after it was installed.
      const onReturn = () => {
        if (document.hidden) return;
        document.removeEventListener("visibilitychange", onReturn);
        if (get.isConnected) location.reload();
      };
      document.addEventListener("visibilitychange", onReturn);
    });
    void isInstalled(wallet)
      .catch(() => false)
      .then((yes) => {
        const hadFocus = item.contains(document.activeElement);
        const found = yes ? button("Installed") : get;
        item.replaceChildren(found);
        if (yes) item.hidden = false;
        if (hadFocus) found.focus();
      });
    return item;
  }

  /** Asks the wallet for its account. The list stays in place meanwhile. */
  function start(wallet: Wallet) {
    const stop = new AbortController();
    const rows = WALLETS.filter((w) => w === wallet || !w.install || !isPhone()).map((w) =>
      h(
        "li",
        {},
        h(
          "button",
          { type: "button", disabled: true, class: w === wallet ? "now" : "off" },
          icon(w),
          w.name,
          h("small", {}, w === wallet ? `Approve in ${w.name}` : !w.install && "Opens a window"),
          w === wallet && h("i", { class: "spin" }),
        ),
      ),
    );
    const cancel = quiet("Cancel", () => stop.abort());
    show([invitation(), h("ul", { class: "wallets" }, ...rows), h("small", { role: "status" }, hint(wallet)), cancel]);
    cancel.focus();

    void payment.hold(async () => {
      try {
        await take(wallet, stop.signal);
        draw();
        focus(".wallet [role=status]");
      } catch (error) {
        backToList(whyNotConnected(wallet, error));
      }
    });
  }

  function whyNotConnected({ name }: Wallet, error: unknown): string | null {
    switch (walletError(error).kind) {
      case "cancelled":
        return null;
      case "declined":
        return `You closed the request in ${name}. Nothing was sent.`;
      case "locked":
        return locked(name);
      case "blocked":
        return blocked(name);
      default:
        return `${name} did not answer. Nothing was sent. Try again.`;
    }
  }

  /** Connects, and looks whether the payee has to change something first. */
  async function take(wallet: Wallet, stop: AbortSignal) {
    const work = async () => {
      const connection = await connect(wallet);
      const isRight = connection.signer.publicKey() === payment.confirmer && !connection.otherNetwork;
      return { connection, needsXlm: isRight && !canPayFees(await fetchFacts(payment.confirmer)), problem: null };
    };
    const cancelled = new Promise<never>((_, reject) =>
      stop.addEventListener("abort", () => reject(new WalletError("cancelled"))),
    );
    Object.assign(session, await Promise.race([work(), cancelled]));
  }

  function connected({ wallet, signer, otherNetwork }: Connection): Node[] {
    const { name, install } = wallet;
    const box = (text: string, kind: "ok" | "bad") =>
      h(
        "div",
        { class: "wallet" },
        icon(wallet),
        h(
          "div",
          {},
          h("strong", {}, short(signer.publicKey())),
          h("span", { class: kind, role: "status", tabindex: "-1" }, text),
        ),
        quiet("Change", () => backToList()),
      );
    const again = (label: string) => asking(wallet, signer, label, "Checking…", () => recheck(wallet, signer));

    if (signer.publicKey() !== payment.confirmer) {
      return [
        box("Wrong wallet", "bad"),
        ask(
          `Switch to ${short(payment.confirmer)}`,
          `Only that wallet can answer. ${install ? `Change the account in ${name}, then check again.` : `Choose that account in ${name}.`}`,
        ),
        again(install ? "Check again" : "Connect again"),
      ];
    }
    if (otherNetwork) {
      return [
        box(`On ${otherNetwork}`, "bad"),
        ask(
          `Switch ${name} to Testnet`,
          `This payment is on Testnet. Change the network in ${name}, then check again. No money moved.`,
        ),
        again("Check again"),
      ];
    }
    const right = box("✓ Right wallet", "ok");
    if (session.needsXlm) {
      const getXlm = async () => {
        await fund(payment.confirmer);
        if (!canPayFees(await fetchFacts(payment.confirmer))) throw new Error("The test XLM did not arrive. Try again.");
        session.needsXlm = false;
        draw();
      };
      return [
        right,
        ask("This wallet needs test XLM", "It pays the small network fee. Test XLM is free and has no value."),
        action("Get free test XLM", "Getting test XLM…", getXlm, "primary"),
      ];
    }
    return [
      right,
      ...payment.choices((label, busy, run, note) => asking(wallet, signer, label, busy, () => run(signer), note), wallet),
    ];
  }

  async function recheck(wallet: Wallet, signer: WalletSigner) {
    await take(wallet, signer.signal);
    draw();
    focus(".wallet [role=status]");
  }

  /** A button that waits for the wallet, lets the payee stop waiting, and says how it ended. */
  function asking(
    wallet: Wallet,
    signer: WalletSigner,
    label: string,
    busy: string,
    run: () => Promise<void>,
    note = "",
  ): HTMLElement {
    const { name } = wallet;
    const button = h("button", { type: "button", class: "primary", click: () => void work() }, label);
    const problem = problemText(note ? session.problem : null);
    const below = h("small", { role: "status", hidden: !note || !problem.hidden }, note);
    const cancel = quiet("Cancel", () => signer.cancel());
    cancel.hidden = true;

    async function work() {
      const buttons = [...panel.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")].filter((b) => b !== cancel);
      for (const b of buttons) b.disabled = true;
      session.problem = null;
      problem.hidden = true;
      below.textContent = hint(wallet);
      const change = (isAsking: boolean) => {
        button.textContent = isAsking ? `Approve in ${name}…` : busy;
        below.hidden = cancel.hidden = !isAsking;
      };
      change(true);
      signer.begin(change);
      try {
        await payment.hold(async () => {
          try {
            await run();
          } catch (error) {
            if (!(error instanceof WalletError && error.kind === "moved")) throw error;
            await recheck(wallet, signer);
          }
        });
      } catch (error) {
        const text = whyNotSigned(wallet, error);
        problem.replaceChildren(text ?? "");
        if (error instanceof UnclearError) problem.append(" ", link(error.url, "Look it up"));
        problem.hidden = !text;
        payment.reread();
      }
      for (const b of buttons) b.disabled = false;
      button.textContent = label;
      below.textContent = note;
      below.hidden = !note || !problem.hidden;
      cancel.hidden = true;
      if (!problem.hidden) problem.scrollIntoView({ block: "nearest" });
    }
    return h("div", { class: "asks" }, button, below, problem, cancel);
  }

  function whyNotSigned({ name }: Wallet, error: unknown): string | null {
    // Our own errors are sentences already. A wallet's are not.
    if (error instanceof Error && !(error instanceof WalletError)) return error.message;
    switch (walletError(error).kind) {
      case "cancelled":
        return null;
      case "declined":
        return `You declined in ${name}, so nothing was sent. ${payment.stillThere}`;
      case "locked":
        return locked(name);
      case "blocked":
        return blocked(name);
      case "mismatch":
        return `${name} signed with another account or network, so nothing was sent. ${payment.stillThere}`;
      default:
        return `${name} did not answer, so nothing was sent. ${payment.stillThere}`;
    }
  }

  draw();
  return panel;
}
