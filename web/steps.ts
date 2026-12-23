import { h } from "./dom.ts";

/** A list of steps that shows where the work is and how long each step really took. */
export function stepList(labels: string[]) {
  const spoken = h("p", { class: "spoken", role: "status" });
  // The page announces changes by itself. The running seconds must not be read out.
  const list = h("ol", { class: "steps", "aria-live": "off" });
  const element = h("div", { hidden: true }, list, spoken);
  let rows: { row: HTMLElement; label: HTMLElement; time: HTMLElement }[] = [];
  let current = -1;
  let since = 0;
  let timer = 0;

  const showTime = () => {
    if (!element.isConnected) return clearInterval(timer);
    rows[current]!.time.textContent = `${Math.floor((performance.now() - since) / 1000)}s`;
  };
  const end = (state: "done" | "failed") => {
    if (current < 0) return;
    showTime();
    clearInterval(timer);
    rows[current]!.row.className = state;
  };
  const rename = (text: string) => {
    rows[current]!.label.textContent = text;
    spoken.textContent = text;
  };

  return {
    element,
    rename,
    start() {
      current = -1;
      rows = labels.map((text) => {
        const label = h("span", {}, text);
        const time = h("span", { class: "time" });
        return { row: h("li", {}, h("i", { "aria-hidden": "true" }), label, time), label, time };
      });
      list.replaceChildren(...rows.map(({ row }) => row));
      element.hidden = false;
    },
    next() {
      end("done");
      current++;
      since = performance.now();
      rows[current]!.row.className = "now";
      rename(labels[current]!);
      showTime();
      timer = window.setInterval(showTime, 250);
    },
    fail() {
      end("failed");
      spoken.textContent = "";
    },
  };
}
