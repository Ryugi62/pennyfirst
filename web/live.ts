import { action } from "./dom.ts";

const REFRESH_MS = 6_000;

/**
 * Keeps a page in step with the ledger. `read` fetches and draws; it must not
 * draw when `isLatest` says a newer reading has started, because a slow answer
 * must not undo a newer one.
 */
export function keepFresh(
  read: (force: boolean, isLatest: () => boolean) => Promise<void>,
  fail: (error: Error) => void,
) {
  let reading = 0;
  let latest = 0;

  async function refresh(force = false): Promise<void> {
    const turn = ++latest;
    reading++;
    try {
      await read(force, () => turn === latest);
    } finally {
      reading--;
    }
  }

  /** A button that also reads again when its work fails: the page may be what was out of date. */
  const act: typeof action = (label, busy, run, kind) =>
    action(
      label,
      busy,
      async (warn) => {
        try {
          await run(warn);
        } catch (error) {
          void refresh().catch(fail);
          throw error;
        }
      },
      kind,
    );

  void refresh().catch(fail);
  const timer = setInterval(() => {
    if (!document.hidden && reading === 0) void refresh().catch(fail);
  }, REFRESH_MS);
  return { refresh, act, stop: () => clearInterval(timer) };
}
