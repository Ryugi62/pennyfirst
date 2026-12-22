import { splitMuxed, addressKind, short, withMemoId } from "../src/address.ts";
import { fromUnits } from "../src/amount.ts";
import { type Batch, type Payout, Pennyfirst, State } from "../src/contract.ts";
import { CONTRACT_ID, assetOf, contractUrl, txUrl } from "../src/network.ts";
import { bounceReason } from "../src/preflight.ts";
import { hashCode, newCode, payeePath, fromHex, toHex } from "../src/secret.ts";
import { action, h, link } from "./dom.ts";
import { type BatchNotes, keyFor, loadNotes, saveNotes } from "./store.ts";
import { statusText, track } from "./track.ts";

const REFRESH_MS = 6_000;

export function batchPage(id: bigint) {
  return (root: HTMLElement) => {
    const title = h("h1", {}, "Loading the payout list…");
    const summary = h("p", { class: "lead" });
    const rows = h("ul", { class: "payees" });
    const footer = h("div", { class: "foot" });
    const receipt = h("p", { class: "receipt", role: "status" });
    root.append(title, summary, rows, receipt, footer);

    let code = "";
    let shown = "";

    async function refresh(force = false) {
      const app = await Pennyfirst.connect();
      const [batch, payouts] = await Promise.all([app.batch(id), app.payouts(id)]);
      code ||= (await assetOf(batch.token)).getCode();
      const late = Date.now() / 1000 > Number(batch.deadline);
      // Redraw only on a change, so an open form is not wiped while typing.
      const state = JSON.stringify([late, payouts.map((p) => [p.to, p.state, p.reason, `${p.sent}`])]);
      if (state === shown && !force) return;
      shown = state;
      draw(batch, payouts, late);
    }

    /** Runs a transaction, then shows its receipt and the new state. */
    const after = async (label: string, sent: Promise<{ hash: string }>) => {
      const { hash } = await sent;
      receipt.replaceChildren(`${label} `, link(txUrl(hash), "See the transaction"));
      await refresh(true);
    };

    function draw(batch: Batch, payouts: Payout[], late: boolean) {
      const notes = loadNotes(id);
      const organizer = keyFor(batch.organizer);
      const total = payouts.reduce((sum, p) => sum + p.amount, 0n);
      const open = payouts.filter((p) => p.state === State.Testing || p.state === State.Bounced);
      const held = open.reduce((sum, p) => sum + p.amount - p.sent, 0n);
      title.textContent = `${fromUnits(total)} ${code} to ${payouts.length} ${payouts.length === 1 ? "person" : "people"}`;
      const until = new Date(Number(batch.deadline) * 1000).toLocaleString("en", {
        dateStyle: "medium",
        timeStyle: "short",
      });
      summary.textContent =
        held === 0n
          ? "Everything is settled."
          : late
            ? `${fromUnits(held)} ${code} was not confirmed by ${until}. The sender can take it back.`
            : `${fromUnits(held)} ${code} is held by the contract. People can confirm until ${until}.`;

      rows.replaceChildren(
        ...payouts.map((p, i) => {
          const { account, id: memo } = splitMuxed(p.to);
          return h(
            "li",
            {},
            h(
              "div",
              { class: "who" },
              h("strong", {}, notes?.names[i] ?? `Payee ${i + 1}`),
              h("span", { class: "amount" }, `${fromUnits(p.amount)} ${code}`),
            ),
            h("code", { title: p.to }, short(account), memo && ` memo ${memo}`),
            track(p.state),
            h("p", { class: "state" }, statusText(p, code)),
            p.state === State.Bounced && h("p", { class: "why" }, bounceReason(p.reason, code)),
            notes && controls(batch, p, i, notes),
          );
        }),
      );

      footer.replaceChildren(
        ...(organizer && late && held > 0n
          ? [
              action(
                `Take back ${fromUnits(held)} ${code}`,
                "Taking it back…",
                async () => {
                  const app = await Pennyfirst.connect(organizer);
                  await after("Returned to the sender.", app.reclaim(id));
                },
                "primary",
              ),
            ]
          : []),
        h("p", { class: "note" }, `Batch ${id} in contract `, link(contractUrl(CONTRACT_ID), short(CONTRACT_ID))),
      );
    }

    function controls(batch: Batch, p: Payout, i: number, notes: BatchNotes): HTMLElement | null {
      if (p.state !== State.Testing && p.state !== State.Bounced) return null;
      const organizer = keyFor(batch.organizer);
      const name = notes.names[i]!;
      const path = payeePath(id, i, fromHex(notes.codes[i]!));
      const canAct = keyFor(p.confirmer);
      const box = h("div", { class: "buttons" });
      if (canAct) box.append(link(path, `Open ${name}'s page`));
      if (p.reason !== 100) {
        box.append(
          action("Copy private link", "Copied", async () => {
            await navigator.clipboard.writeText(new URL(path, location.href).href);
            await new Promise((r) => setTimeout(r, 1200));
          }),
        );
      }
      if (organizer && p.state === State.Bounced) {
        box.append(
          action("Send the test again", "Sending…", async () => {
            const app = await Pennyfirst.connect(organizer);
            const { value, hash } = await app.retry(id, i);
            await after(
              value === State.Testing ? `The test reached ${name}.` : `The test to ${name} bounced again.`,
              Promise.resolve({ hash }),
            );
          }),
          correction(batch, p, i, notes),
        );
      }
      return box;
    }

    /** Lets the organizer replace an address whose test bounced. */
    function correction(batch: Batch, p: Payout, i: number, notes: BatchNotes): HTMLElement {
      const name = notes.names[i]!;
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
        const app = await Pennyfirst.connect(keyFor(batch.organizer)!);
        const sent = await app.amend(id, i, {
          to: memo.value.trim() ? withMemoId(to, memo.value.trim()) : to,
          confirmer,
          amount: p.amount,
          code_hash: await hashCode(secret),
        });
        notes.codes[i] = toHex(secret);
        saveNotes(id, notes);
        await after(
          sent.value === State.Testing ? `The test reached ${name}.` : `The test to ${name} bounced again.`,
          Promise.resolve(sent),
        );
      };
      return h(
        "details",
        {},
        h("summary", {}, "Correct the address"),
        h("label", {}, h("span", {}, "New address"), address),
        h("label", {}, h("span", {}, "Memo id"), memo),
        h("label", {}, h("span", {}, "Wallet that confirms"), wallet),
        action("Save and send a test", "Sending…", save, "primary"),
      );
    }

    const fail = (error: Error) => {
      if (!shown) title.textContent = error.message;
    };
    refresh().catch(fail);
    const timer = setInterval(() => {
      if (!document.hidden) refresh().catch(fail);
    }, REFRESH_MS);
    return () => clearInterval(timer);
  };
}
