import "@fontsource-variable/bricolage-grotesque";
import "./style.css";
import { batchPage } from "./batch.ts";
import { h, link } from "./dom.ts";
import { homePage } from "./home.ts";
import { payPage } from "./pay.ts";

const app = document.querySelector<HTMLElement>("#app")!;
let leave: (() => void) | null = null;

/** A page fills `root` and may return a function that stops its timers. */
export type Page = (root: HTMLElement) => (() => void) | void;

function pageFor(hash: string): Page {
  const [name, ...rest] = hash.replace(/^#\//, "").split("/");
  if (!name) return homePage;
  if (name === "batch" && /^\d+$/.test(rest[0] ?? "")) return batchPage(BigInt(rest[0]!));
  if (name === "pay" && /^\d+$/.test(rest[0] ?? "") && /^\d+$/.test(rest[1] ?? "")) {
    return payPage(BigInt(rest[0]!), Number(rest[1]), rest[2] ?? "");
  }
  return (root) => root.append(h("h1", {}, "There is nothing here"), link("#/", "Go to the start"));
}

function route() {
  leave?.();
  const root = h("div", { class: "page" });
  app.replaceChildren(root);
  leave = pageFor(location.hash)(root) ?? null;
  scrollTo(0, 0);
}

// A page starts at its top, or at the text that needs reading. Not where a reload left it.
history.scrollRestoration = "manual";
addEventListener("hashchange", route);
route();
