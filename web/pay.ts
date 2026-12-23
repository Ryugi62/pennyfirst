import { type Asset, Keypair, StrKey } from "@stellar/stellar-sdk";
import { addressKind, splitMuxed, withMemoId } from "../src/address.ts";
import { fromUnits } from "../src/amount.ts";
import { type Batch, type Payout, Pennyfirst, State } from "../src/contract.ts";
import { addToken, assetOf, ledgerIsPast, txUrl } from "../src/network.ts";
import { bounceReason, fetchFacts } from "../src/preflight.ts";
import { fromHex } from "../src/secret.ts";
import { type Signer, WalletError } from "../src/wallet.ts";
import { type Press, newSession, walletPanel } from "./connect.ts";
import { action, announce, h, link } from "./dom.ts";
import { keepFresh } from "./live.ts";
import { keyFor, rememberKeys } from "./store.ts";
import { shortDate, track } from "./track.ts";

/** The token's own error code when an account has no trustline for it. */
const NOT_ADDED = 13;

/** Groups of four are easier to compare. The gaps are only drawn, so a copy has none. */
const inFours = (address: string) =>
  h("code", { class: "fours" }, ...address.match(/.{1,4}/g)!.flatMap((four) => [h("span", {}, four), h("wbr")]));

/** What a payee sees when they open their private link. */
export function payPage(id: bigint, index: number, codeHex: string) {
  return (root: HTMLElement) => {
    root.classList.add("narrow");
    const card = h("div", { class: "card" }, h("h1", {}, "Loading your payment…"));
    root.append(card);

    const receipt = h("p", { class: "receipt", role: "status" });

    /** Shows the new state. The transaction went through, also when reading it back fails. */
    async function done(text: string, hash: string) {
      await live.refresh(true).catch(failed);
      announce(receipt, text, txUrl(hash));
    }

    /** What is on the page, or nothing while the payment could not be read. */
    let shown = "";

    /** The wallet this payee connected, and how many requests are waiting for its answer. */
    const session = newSession();
    let waiting = 0;
    async function hold(work: () => Promise<void>) {
      waiting++;
      try {
        await work();
      } finally {
        waiting--;
      }
    }

    const whole = h("p", { class: "note" }, link(`#/batch/${id}`, "See the whole payout list"));

    const failed = (error: Error) => {
      shown = "";
      whole.remove();
      card.replaceChildren(
        h("h1", {}, "This payment could not be loaded"),
        h("p", { class: "lead" }, error.message),
        receipt,
        h("div", { class: "start" }, action("Try again", "Loading…", () => live.refresh(true), "primary")),
      );
    };

    async function read(force: boolean, isLatest: () => boolean) {
      const app = await Pennyfirst.connect();
      const [batch, payouts] = await Promise.all([app.batch(id), app.payouts(id)]);
      const payout = payouts[index];
      if (!payout) throw new Error("There is no such payout.");
      // Redraw only on a change, so an open form is not wiped while typing.
      const late = await ledgerIsPast(batch.deadline);
      const bounced = payout.state === State.Bounced;
      const status = [late, payout.to, payout.state, payout.reason, `${payout.sent}`];
      if (!bounced && JSON.stringify(status) === shown && !force) return;
      const asset = await assetOf(batch.token);
      const facts = await fetchFacts(payout.to);
      const balance = facts?.balances.find((b) =>
        asset.isNative()
          ? b.asset_type === "native"
          : "asset_code" in b && b.asset_code === asset.getCode() && b.asset_issuer === asset.getIssuer(),
      )?.balance;
      // A bounced payee may add the token elsewhere, which changes nothing in the contract.
      const state = JSON.stringify(bounced ? [...status, balance !== undefined] : status);
      if (!isLatest() || (!force && (state === shown || waiting > 0))) return;
      shown = state;
      draw(payout, batch, late, asset, balance ?? null);
    }

    function draw(p: Payout, batch: Batch, late: boolean, asset: Asset, balance: string | null) {
      const token = asset.getCode();
      const rest = fromUnits(p.amount - p.sent);
      const { account, id: memo } = splitMuxed(p.to);
      const signer = keyFor(p.confirmer);
      const open = p.state === State.Testing || p.state === State.Bounced;

      const canAddToken = p.state === State.Bounced && p.reason === NOT_ADDED && p.confirmer === p.to;
      const hasAdded = canAddToken && balance !== null;

      const heading = {
        [State.Testing]: `Did ${fromUnits(batch.test_amount)} ${token} arrive?`,
        [State.Bounced]: `${rest} ${token} is waiting for you`,
        [State.Paid]: `You have been paid ${fromUnits(p.amount)} ${token}`,
        [State.Reclaimed]: "The sender took this payment back",
      }[p.state];
      const explanation = {
        [State.Testing]: `It was sent to the address below. Say yes and the other ${rest} ${token} goes to the same place. Say yes only if you can see it.`,
        [State.Bounced]: `The test payment could not be delivered. ${hasAdded ? `${token} is added now, so the test can be sent again.` : bounceReason(p.reason, token)}`,
        [State.Paid]: "Nothing more to do.",
        [State.Reclaimed]: "It was not confirmed before the deadline. Contact the sender if you still expect it.",
      }[p.state];

      const fact = (name: string, value: Node | string, kind?: string) =>
        h("div", { class: kind }, h("dt", {}, name), h("dd", {}, value));

      card.replaceChildren(
        ...[
          h("h1", {}, heading),
          track(p.state),
          h("p", { class: "lead" }, explanation),
          receipt,
          h(
            "dl",
            {},
            fact("Address", inFours(account), "long"),
            memo && fact("Memo id", h("code", {}, memo)),
            balance !== null &&
              fact(memo ? "Exchange account holds" : "It now holds", `${balance.replace(/\.?0+$/, "")} ${token}`),
            open &&
              fact(
                "Answer by",
                late
                  ? "Passed, but you can answer until the sender takes it back."
                  : shortDate(batch.deadline),
              ),
            open && !signer && p.confirmer !== account && fact("Your wallet", inFours(p.confirmer), "long"),
          ),
          open && (signer ? h("div", { class: "choices" }, ...choices(withKey(signer))) : withWallet()),
        ].filter((node): node is HTMLElement => Boolean(node)),
      );
      root.append(whole);

      function withWallet(): HTMLElement {
        return walletPanel(session, {
          confirmer: p.confirmer,
          isElsewhere: p.confirmer !== account,
          stillThere: `${p.state === State.Testing ? "The other " : ""}${rest} ${token} is still waiting for you.`,
          choices: (press, wallet) => choices(press, wallet.name, !wallet.install),
          otherWay: useKey(p.confirmer),
          hold,
          reread: () => void live.refresh().catch(() => {}),
        });
      }

      /** `opensWindow`: a browser lets a wallet open one window for each press. */
      function choices(press: Press, wallet = "", opensWindow = false): HTMLElement[] {
        const once = `${wallet} will ask you to approve. The network fee comes from this wallet.`;
        const again = async (signer: Signer) => {
          const { hash, value } = await (await Pennyfirst.connect(signer)).retry(id, index);
          await done(outcome(value), hash);
        };
        const add = async (signer: Signer) => {
          await addToken(signer, asset);
          if (opensWindow) return live.refresh(true);
          try {
            await again(signer);
          } catch (error) {
            if (signer instanceof Keypair) throw error;
            // The page is drawn again with the token on it, so the message has to outlive this button.
            session.problem =
              error instanceof WalletError ? `${token} was added. The test was not sent again.` : (error as Error).message;
            await live.refresh(true);
          }
        };
        const confirm = async (signer: Signer) => {
          const app = await Pennyfirst.connect(signer);
          const { hash } = await app.confirm(id, index, p.to, fromHex(codeHex));
          await done("The rest was sent.", hash);
        };
        return [
          p.state === State.Testing && press(`Yes, send the other ${rest} ${token}`, "Sending the rest…", confirm, once),
          canAddToken && hasAdded && press("Send the test again", "Sending the test…", again, once),
          canAddToken &&
            !hasAdded &&
            press(
              `Add ${token} and try again`,
              `Adding ${token}…`,
              add,
              `${wallet} will ask twice: once to add ${token}, once to send the test again.`,
            ),
          elsewhere(press),
        ].filter((node): node is HTMLElement => Boolean(node));
      }
    }

    /** Signs with a key this browser holds, so there is nobody to ask. */
    const withKey =
      (key: Keypair): Press =>
      (label, busy, run) =>
        live.act(label, busy, () => hold(() => run(key)), "primary");

    const outcome = (state: State) =>
      state === State.Testing ? "The test arrived." : "The test bounced.";

    function elsewhere(press: Press): HTMLElement {
      const address = h("input", { spellcheck: "false", placeholder: "G…" }) as HTMLInputElement;
      const memo = h("input", { inputmode: "numeric", placeholder: "If the exchange gave you one" }) as HTMLInputElement;
      const move = async (signer: Signer) => {
        const to = address.value.trim();
        const memoId = memo.value.trim();
        if (!addressKind(to)) throw new Error("That address is not valid. Check for a missing character.");
        if (memoId && !(StrKey.isValidEd25519PublicKey(to) && /^\d{1,20}$/.test(memoId))) {
          throw new Error("A memo id is a number and goes with an address that starts with G.");
        }
        const facts = await fetchFacts(to);
        if (facts && "config.memo_required" in facts.data_attr && !memoId && addressKind(to) !== "muxed") {
          throw new Error("This address needs a memo id. Copy it from the exchange's deposit page.");
        }
        const app = await Pennyfirst.connect(signer);
        const { hash, value } = await app.repoint(id, index, memoId ? withMemoId(to, memoId) : to, fromHex(codeHex));
        await done(outcome(value), hash);
      };
      return h(
        "details",
        {},
        h("summary", {}, "Use a different address"),
        h("p", {}, "A new test goes there first. It comes out of your amount."),
        h("label", {}, h("span", {}, "Address"), address),
        h("label", {}, h("span", {}, "Memo id"), memo),
        press("Send a test there", "Sending…", move),
      );
    }

    /** For test wallets that exist only as a key, such as the ones the demo makes. */
    function useKey(confirmer: string): HTMLElement {
      const secret = h("input", { type: "password", autocomplete: "off", placeholder: "S…" }) as HTMLInputElement;
      return h(
        "details",
        { class: "key" },
        h("summary", {}, "Use a testnet secret key instead"),
        h(
          "label",
          {},
          h("span", {}, "Its testnet secret key"),
          secret,
          h("small", {}, "Testnet only. Never type a key that holds real money. It stays in this browser."),
        ),
        live.act(
          "Continue",
          "Checking…",
          async () => {
            const text = secret.value.trim();
            if (!StrKey.isValidEd25519SecretSeed(text)) throw new Error("That is not a secret key. It starts with S.");
            const key = Keypair.fromSecret(text);
            if (key.publicKey() !== confirmer) throw new Error("That key belongs to a different wallet.");
            rememberKeys(key);
            await live.refresh(true);
          },
          "primary",
        ),
      );
    }

    const live = keepFresh(read, (error) => {
      if (!shown) failed(error);
    });
    return live.stop;
  };
}
