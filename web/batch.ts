import { splitMuxed, addressKind, short, withMemoId } from "../src/address.ts";
import { fromUnits } from "../src/amount.ts";
import { type Batch, type Payout, Pennyfirst, State } from "../src/contract.ts";
import { CONTRACT_ID, assetOf, contractUrl, ledgerIsPast, txUrl } from "../src/network.ts";
import { NOT_ADDED, NO_ACCOUNT, nextStep } from "../src/next.ts";
import { hashCode, newCode, payeePath, toHex } from "../src/secret.ts";
import { announce, h, link } from "./dom.ts";
import { keepFresh } from "./live.ts";
import { codeFor, keepCodes, keyFor } from "./store.ts";
import { headline, shortDate, statusText, track } from "./track.ts";

type Mine = NonNullable<ReturnType<typeof codeFor>>;

export function batchPage(id: bigint) {
  return (root: HTMLElement) => {
    const title = h("h1", {}, "Loading the payout list…");
    const summary = h("dl", { class: "sums", hidden: true });
    const next = h("p", { class: "next", hidden: true });
    const rows = h("ul", { class: "payees", hidden: true });
    const footer = h("div", { class: "foot" });
    const receipt = h("p", { class: "receipt", role: "status" });
    root.append(title, summary, next, rows, receipt, footer);

    let code = "";
    let shown = "";
    /** One place per payee for the result of what was pressed there. Kept across redraws. */
    const results: HTMLElement[] = [];
    const resultFor = (i: number) => (results[i] ??= h("p", { class: "receipt", role: "status" }));

    async function read(force: boolean, isLatest: () => boolean) {
      const app = await Pennyfirst.connect();
      const [batch, payouts] = await Promise.all([app.batch(id), app.payouts(id)]);
      code ||= (await assetOf(batch.token)).getCode();
      const late = await ledgerIsPast(batch.deadline);
      if (!isLatest()) return;
      // Redraw only on a change, so an open form is not wiped while typing.
      const state = JSON.stringify([late, payouts.map((p) => [p.to, p.state, p.reason, `${p.sent}`, toHex(p.code_hash)])]);
      if (state === shown && !force) return;
      shown = state;
      draw(batch, payouts, late);
    }

    /** Shows the new state, and what the transaction did right where it was asked for. */
    const after = async (place: HTMLElement, text: string, hash: string) => {
      for (const old of [receipt, ...results]) old?.replaceChildren();
      // The transaction went through. If reading fails now, the timer reads again.
      await live.refresh(true).catch(() => {});
      announce(place, text, txUrl(hash));
    };

    function draw(batch: Batch, payouts: Payout[], late: boolean) {
      const organizer = keyFor(batch.organizer);
      const total = payouts.reduce((sum, p) => sum + p.amount, 0n);
      const open = payouts.filter((p) => p.state === State.Testing || p.state === State.Bounced);
      const held = open.reduce((sum, p) => sum + p.amount - p.sent, 0n);
      title.textContent = `${fromUnits(total)} ${code} to ${payouts.length} ${payouts.length === 1 ? "person" : "people"}`;
      const sent = payouts.reduce((sum, p) => sum + p.sent, 0n);
      const sum = (name: string, value: string) => h("div", {}, h("dt", {}, name), h("dd", {}, value));
      summary.replaceChildren(
        sum("Sent", `${fromUnits(sent)} ${code}`),
        sum("Held by the contract", `${fromUnits(held)} ${code}`),
        sum("Confirm by", shortDate(batch.deadline)),
      );

      const people = payouts.map((p, i) => {
        const mine = codeFor(p.code_hash);
        const canOpen = Boolean(mine && keyFor(p.confirmer));
        return {
          mine,
          name: mine?.name ?? `Payee ${i + 1}`,
          state: p.state,
          reason: p.reason,
          canOpen,
          canAddToken: canOpen && p.reason === NOT_ADDED && p.confirmer === p.to,
        };
      });
      const step = nextStep({
        rows: people,
        late,
        held: `${fromUnits(held)} ${code}`,
        code,
        isSender: Boolean(organizer),
      });
      next.textContent = step?.text ?? "";
      next.hidden = !step;
      summary.hidden = rows.hidden = false;

      rows.replaceChildren(
        ...payouts.map((p, i) => {
          const { mine, name } = people[i]!;
          const { account, id: memo } = splitMuxed(p.to);
          return h(
            "li",
            {},
            headline(name, p.state, `${fromUnits(p.amount)} ${code}`),
            h("code", { title: p.to }, short(account), memo && ` memo ${memo}`),
            track(p.state),
            h("p", { class: "state" }, statusText(p, code)),
            mine && controls(batch, p, i, mine, step?.press === i),
            resultFor(i),
          );
        }),
      );

      footer.replaceChildren(
        ...(organizer && late && held > 0n
          ? [
              live.act(
                `Take back ${fromUnits(held)} ${code}`,
                "Taking it back…",
                async () => {
                  const app = await Pennyfirst.connect(organizer);
                  const { hash } = await app.reclaim(id);
                  await after(receipt, "Returned to the sender.", hash);
                },
                "primary",
              ),
            ]
          : []),
        h("p", { class: "note" }, `Batch ${id} in contract `, link(contractUrl(CONTRACT_ID), short(CONTRACT_ID))),
      );
    }

    function controls(batch: Batch, p: Payout, i: number, { name, code: secret }: Mine, isNext: boolean): HTMLElement | null {
      if (p.state !== State.Testing && p.state !== State.Bounced) return null;
      const organizer = keyFor(batch.organizer);
      const path = payeePath(id, i, secret);
      const canAct = keyFor(p.confirmer);
      const box = h("div", { class: "buttons" });
      if (canAct) box.append(link(path, `Open ${name}'s page`, isNext ? "primary" : undefined));
      if (p.reason !== NO_ACCOUNT) {
        box.append(
          live.act("Copy private link", "Copied", async () => {
            await navigator.clipboard.writeText(new URL(path, location.href).href);
            await new Promise((r) => setTimeout(r, 1200));
          }),
        );
      }
      if (organizer && p.state === State.Bounced) {
        box.append(
          live.act("Send the test again", "Sending…", async () => {
            const app = await Pennyfirst.connect(organizer);
            const { value, hash } = await app.retry(id, i);
            await after(resultFor(i), outcome(name, value), hash);
          }),
          correction(batch, p, i, name),
        );
      }
      return box;
    }

    const outcome = (name: string, state: State) =>
      state === State.Testing ? `The test reached ${name}.` : `The test to ${name} bounced again.`;

    /** Lets the organizer replace an address whose test bounced. */
    function correction(batch: Batch, p: Payout, i: number, name: string): HTMLElement {
      const address = h("input", { spellcheck: "false", placeholder: "G…" }) as HTMLInputElement;
      const memo = h("input", { inputmode: "numeric", placeholder: "Optional" }) as HTMLInputElement;
      const wallet = h("input", { spellcheck: "false", placeholder: "Only with a memo id" }) as HTMLInputElement;
      const save = async () => {
        const to = address.value.trim();
        const confirmer = wallet.value.trim() || to;
        if (!addressKind(to)) throw new Error("That address is not valid. Check for a missing character.");
        if (memo.value.trim() && !wallet.value.trim()) {
          throw new Error(`Add a wallet ${name} can sign with. An exchange cannot confirm for them.`);
        }
        const secret = newCode();
        const hash = await hashCode(secret);
        keepCodes([{ name, code: secret, hash }]);
        const app = await Pennyfirst.connect(keyFor(batch.organizer)!);
        const sent = await app.amend(id, i, {
          to: memo.value.trim() ? withMemoId(to, memo.value.trim()) : to,
          confirmer,
          amount: p.amount,
          code_hash: hash,
        });
        await after(resultFor(i), outcome(name, sent.value), sent.hash);
      };
      return h(
        "details",
        {},
        h("summary", {}, "Correct the address"),
        h("label", {}, h("span", {}, "New address"), address),
        h("label", {}, h("span", {}, "Memo id"), memo),
        h("label", {}, h("span", {}, "Wallet that confirms"), wallet),
        live.act("Save and send a test", "Sending…", save, "primary"),
      );
    }

    const fail = (error: Error) => {
      if (shown) return;
      title.textContent = error.message;
      footer.replaceChildren(h("p", {}, link("#/", "Go to the start")));
    };
    const live = keepFresh(read, fail);
    return live.stop;
  };
}
