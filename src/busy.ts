import type { rpc } from "@stellar/stellar-sdk";

/** How often a busy network is asked, and how long to wait in between: about 20 seconds in all. */
const ATTEMPTS = 8;
const FIRST_WAIT_MS = 400;
const LONGEST_WAIT_MS = 5_000;

export const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** The network was asked several times and did not answer. */
export class BusyError extends Error {
  constructor(options?: ErrorOptions) {
    super("The Stellar network is not answering right now. Wait a moment, then try again.", options);
  }
}

type HttpClient = rpc.Server["httpClient"];
type Reply<T> = { data: T };

/**
 * Makes a server wait out a busy network, for everything that is asked of it.
 * Asking twice is safe: a read changes nothing, and a signed transaction runs at
 * most once however often it is handed in.
 */
export function waitOut<S extends { httpClient: HttpClient }>(server: S, wait = sleep): S {
  const http = server.httpClient;
  const get = http.get.bind(http) as HttpClient["get"];
  const post = http.post.bind(http) as HttpClient["post"];
  http.get = (...args) => patiently(() => get(...args), wait);
  http.post = (...args) => patiently(() => post(...args), wait);
  return server;
}

async function patiently<R extends Reply<any>>(ask: () => Promise<R>, wait: typeof sleep): Promise<R> {
  for (let attempt = 1; ; attempt++) {
    let reply: R | undefined;
    let cause: unknown;
    try {
      reply = await ask();
      cause = reply.data;
    } catch (error) {
      if (!failedToAnswer(error)) throw error;
      cause = error;
    }
    if (reply && !saysBusy(reply.data)) return inWords(reply);
    if (attempt >= ATTEMPTS) throw new BusyError({ cause });
    await wait(Math.min(FIRST_WAIT_MS * 2 ** (attempt - 1), LONGEST_WAIT_MS));
  }
}

const TRY_LATER = /queue full|(retry|try again) later/i;

/** The RPC can say it is busy in a successful reply, in any of three places. */
function saysBusy(data: any): boolean {
  return (
    TRY_LATER.test(data?.error?.message) ||
    TRY_LATER.test(data?.result?.error) ||
    data?.result?.status === "TRY_AGAIN_LATER"
  );
}

/** Nothing came back, or a gateway answered that it could not pass the question on. */
function failedToAnswer(error: any): boolean {
  const status = error?.response?.status;
  return status === undefined || [429, 502, 503, 504].includes(status);
}

/** The SDK throws an RPC refusal as a bare object, which people see as "[object Object]". */
function inWords<R extends Reply<any>>(reply: R): R {
  const refusal = reply.data?.error;
  if (typeof refusal?.message === "string") throw new Error(refusal.message, { cause: refusal });
  return reply;
}
