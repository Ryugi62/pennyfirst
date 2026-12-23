import { UnclearError } from "../src/contract.ts";

/** Says what is wrong under the button, while the work goes on. */
export type Warn = (text: string, lookUp?: string) => void;

type Child = Node | string | null | false | undefined;
type Props = Record<string, string | boolean | ((event: Event) => void) | undefined>;

/** Creates an element. Text always goes in as text, never as HTML. */
export function h(tag: string, props: Props = {}, ...children: Child[]): HTMLElement {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (typeof value === "function") element.addEventListener(key, value);
    else if (value === true) element.setAttribute(key, "");
    else if (typeof value === "string") element.setAttribute(key, value);
  }
  element.append(...children.filter((c): c is Node | string => c != null && c !== false));
  return element;
}

export const link = (href: string, text: string, kind?: "primary") =>
  h("a", { href, class: kind, ...(!href.startsWith("#") && { target: "_blank", rel: "noopener" }) }, text);

/** A button that shows progress while its work runs, and the error if it fails. */
export function action(
  label: string,
  busy: string,
  run: (warn: Warn) => Promise<void>,
  kind: "primary" | "plain" = "plain",
  /** Work from an earlier visit to finish first. The button stays busy until it is done. */
  unfinished?: ((warn: Warn) => Promise<void>) | null,
): HTMLElement {
  const problem = h("p", { class: "problem", role: "alert", hidden: true });
  const warn: Warn = (text, lookUp) => {
    problem.replaceChildren(text);
    if (lookUp) problem.append(" ", link(lookUp, "Look it up"));
    problem.hidden = false;
    problem.scrollIntoView({ block: "nearest" });
  };
  const work = async (task: typeof run, text: string) => {
    button.setAttribute("disabled", "");
    button.textContent = text;
    problem.hidden = true;
    try {
      await task(warn);
    } catch (error) {
      warn((error as Error).message, error instanceof UnclearError ? error.url : undefined);
    } finally {
      button.removeAttribute("disabled");
      button.textContent = label;
    }
  };
  const button = h("button", { type: "button", class: kind, click: () => void work(run, busy) }, label);
  if (unfinished) void work(unfinished, "Finding out…");
  return h("div", { class: "action" }, button, problem);
}

/** Fills in what just happened, next to where the person pressed, and brings it into view. */
export function announce(place: HTMLElement, text: string, href: string): void {
  const time = new Date().toLocaleTimeString("en", { timeStyle: "medium" });
  place.replaceChildren(`${text} `, link(href, "See the transaction"), h("small", {}, ` ${time}`));
  place.scrollIntoView({ block: "nearest" });
}
