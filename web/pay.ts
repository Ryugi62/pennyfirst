import { Keypair, StrKey } from "@stellar/stellar-sdk";
import { addressKind, splitMuxed, withMemoId } from "../src/address.ts";
import { fromUnits } from "../src/amount.ts";
import { type Payout, Pennyfirst, State } from "../src/contract.ts";
import { addToken, assetOf, txUrl } from "../src/network.ts";
import { bounceReason, fetchFacts } from "../src/preflight.ts";
import { fromHex } from "../src/secret.ts";
import { action, announce, h, link } from "./dom.ts";
import { keepFresh } from "./live.ts";
import { keyFor, rememberKeys } from "./store.ts";
import { track } from "./track.ts";

/** What a payee sees when they open their private link. */
export function payPage(id: bigint, index: number, codeHex: string) {
  return (root: HTMLElement) => {
    root.classList.add("narrow");

    const receipt = h("p", { class: "receipt", role: "status" });

    /** Shows the new state. The transaction went through, also when reading it back fails. */
    async function done(text: string, hash: string) {
      await live.refresh(true).catch(failed);
      announce(receipt, text, txUrl(hash));
    }

    /** What is on the page, or nothing while the payment could not be read. */
    let shown = "";

    const failed = (error: Error) => {
      shown = "";
      root.replaceChildren(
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
      const state = JSON.stringify([payout.to, payout.state, payout.reason, `${payout.sent}`]);
      if (state === shown && !force) return;
      const asset = await assetOf(batch.token);
      const facts = await fetchFacts(payout.to);
      const balance = facts?.balances.find((b) =>
        asset.isNative()
          ? b.asset_type === "native"
          : "asset_code" in b && b.asset_code === asset.getCode() && b.asset_issuer === asset.getIssuer(),
      )?.balance;
      if (!isLatest()) return;
      shown = state;
      draw(payout, batch.test_amount, asset.getCode(), balance ?? null);
    }

    function draw(p: Payout, test: bigint, token: string, balance: string | null) {
      const rest = fromUnits(p.amount - p.sent);
      const { account, id: memo } = splitMuxed(p.to);
      const signer = keyFor(p.confirmer);
      const open = p.state === State.Testing || p.state === State.Bounced;

      const heading = {
        [State.Testing]: `Did ${fromUnits(test)} ${token} arrive?`,
        [State.Bounced]: `${rest} ${token} is waiting for you`,
        [State.Paid]: `You have been paid ${fromUnits(p.amount)} ${token}`,
        [State.Reclaimed]: "The sender took this payment back",
      }[p.state];
      const explanation = {
        [State.Testing]: `It was sent to the address below. Say yes and the other ${rest} ${token} goes to the same place. Say yes only if you can see it.`,
        [State.Bounced]: `The test payment could not be delivered. ${bounceReason(p.reason, token)}`,
        [State.Paid]: "Nothing more to do.",
        [State.Reclaimed]: "It was not confirmed before the deadline. Contact the sender if you still expect it.",
      }[p.state];

      root.replaceChildren(
        ...[
          h("h1", {}, heading),
          track(p.state),
          h("p", { class: "lead" }, explanation),
          receipt,
          h(
            "dl",
            {},
            h("dt", {}, "Address"),
            h("dd", {}, h("code", {}, account)),
            ...(memo ? [h("dt", {}, "Memo id"), h("dd", {}, h("code", {}, memo))] : []),
            ...(balance !== null
              ? [
                  h("dt", {}, memo ? "Exchange account holds" : "It now holds"),
                  h("dd", {}, `${balance.replace(/\.?0+$/, "")} ${token}`),
                ]
              : []),
          ),
          open && (signer ? choices(p, signer, token, rest) : signIn(p.confirmer)),
          h("p", { class: "note" }, link(`#/batch/${id}`, "See the whole payout list")),
        ].filter((node): node is HTMLElement => Boolean(node)),
      );
    }

    function choices(p: Payout, signer: Keypair, token: string, rest: string): HTMLElement {
      const box = h("div", { class: "choices" });
      if (p.state === State.Testing) {
        box.append(
          live.act(
            `Yes, send the other ${rest} ${token}`,
            "Sending the rest…",
            async () => {
              const app = await Pennyfirst.connect(signer);
              const { hash } = await app.confirm(id, index, p.to, fromHex(codeHex));
              await done("The rest was sent.", hash);
            },
            "primary",
          ),
        );
      } else if (p.reason === 13 && p.confirmer === p.to) {
        box.append(
          live.act(
            `Add ${token} and try again`,
            `Adding ${token}…`,
            async () => {
              const app = await Pennyfirst.connect(signer);
              await addToken(signer, await assetOf((await app.batch(id)).token));
              const { hash, value } = await app.retry(id, index);
              await done(outcome(value), hash);
            },
            "primary",
          ),
        );
      }
      box.append(elsewhere(signer));
      return box;
    }

    const outcome = (state: State) =>
      state === State.Testing ? "The test arrived." : "The test bounced.";

    function elsewhere(signer: Keypair): HTMLElement {
      const address = h("input", { spellcheck: "false", placeholder: "G…" }) as HTMLInputElement;
      const memo = h("input", { inputmode: "numeric", placeholder: "If the exchange gave you one" }) as HTMLInputElement;
      const move = async () => {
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
        live.act("Send a test there", "Sending…", move, "primary"),
      );
    }

    function signIn(confirmer: string): HTMLElement {
      const secret = h("input", { type: "password", autocomplete: "off", placeholder: "S…" }) as HTMLInputElement;
      return h(
        "div",
        { class: "choices" },
        h("p", {}, "To answer, sign with this wallet:"),
        h("code", {}, confirmer),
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

    root.append(h("h1", {}, "Loading your payment…"));
    const live = keepFresh(read, (error) => {
      if (!shown) failed(error);
    });
    return live.stop;
  };
}
