/** How often a busy answer is worth waiting out, and the first wait. */
const ATTEMPTS = 5;
const FIRST_WAIT_MS = 400;

/**
 * The RPC says so when it is busy for a moment: its simulation queue is full,
 * or the request did not get through. Nothing was asked of the ledger, so the
 * same question a moment later is safe to ask and usually answered.
 */
const BUSY =
  /queue full|too many requests|rate limit|\b(429|502|503|504)\b|timed out|timeout|fetch failed|network error|ECONNRESET|socket hang up/i;

export const isBusy = (error: unknown): boolean =>
  BUSY.test(error instanceof Error ? error.message : String(error));

/** Runs something that only reads, waiting out a busy answer. */
export async function patiently<T>(run: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await run();
    } catch (error) {
      if (attempt >= ATTEMPTS || !isBusy(error)) throw error;
      await new Promise((r) => setTimeout(r, FIRST_WAIT_MS * 2 ** (attempt - 1)));
    }
  }
}
