import type { ModuleInterface } from "@creit.tech/stellar-wallets-kit/types";
import { PASSPHRASE } from "../src/network.ts";
import { WalletError, WalletSigner } from "../src/wallet.ts";

/** A wallet on the list. The code that talks to it loads only when someone needs it. */
export interface Wallet {
  id: string;
  name: string;
  /** Where to get it, for a browser extension. The others open a window of their own. */
  install?: string;
  load: () => Promise<ModuleInterface>;
}

export const WALLETS: Wallet[] = [
  {
    id: "varial",
    name: "Varial",
    install: "https://varialwallet.com",
    load: async () => new (await import("@creit.tech/stellar-wallets-kit/modules/varial")).VarialModule(),
  },
  {
    id: "albedo",
    name: "Albedo",
    load: async () => new (await import("@creit.tech/stellar-wallets-kit/modules/albedo")).AlbedoModule(),
  },
  {
    id: "xbull",
    name: "xBull",
    load: async () => new (await import("@creit.tech/stellar-wallets-kit/modules/xbull")).xBullModule(),
  },
];

export interface Connection {
  wallet: Wallet;
  signer: WalletSigner;
  /** The network the wallet is set to, when it is not the test network. */
  otherNetwork: string | null;
}

export const isInstalled = async (wallet: Wallet) => (await wallet.load()).isAvailable();

/** Asks the wallet which account to use. This moves no money. */
export async function connect(wallet: Wallet): Promise<Connection> {
  const module = await wallet.load();
  const ask = wallet.install ? <T>(request: () => Promise<T>) => request() : inWindow;
  const { address } = await ask(() => module.getAddress());
  const signer = new WalletSigner(address, async (xdr) => {
    if (wallet.install) {
      // The person may have switched account or network in the extension since.
      const now = await module.getAddress({ skipRequestAccess: true }).catch(() => null);
      if (now?.address !== address || (await otherNetwork(wallet, module))) throw new WalletError("moved");
    }
    const signed = await ask(() => module.signTransaction(xdr, { networkPassphrase: PASSPHRASE, address }));
    return signed.signedTxXdr;
  });
  return { wallet, signer, otherNetwork: await otherNetwork(wallet, module) };
}

const LOOK_MS = 500;

/**
 * Runs a request that opens the wallet's window at once, and watches that window.
 * The wallets do not say that it was blocked, and Albedo not that it was closed.
 */
async function inWindow<T>(request: () => Promise<T>): Promise<T> {
  const open = window.open;
  let opened: Window | null | undefined; // undefined when it needs none, as with the xBull extension
  window.open = (...args) => (opened = open.apply(window, args));
  let answer: Promise<T>;
  try {
    answer = request();
  } finally {
    window.open = open;
  }
  let timer = 0;
  const gone = new Promise<never>((_, reject) => {
    if (opened === undefined) return;
    if (opened === null) reject(new WalletError("blocked"));
    let wasClosed = false; // an answer can still be on its way when the window closes
    timer = window.setInterval(() => {
      if (wasClosed) reject(new WalletError("declined"));
      wasClosed = Boolean(opened?.closed);
    }, LOOK_MS);
  });
  return Promise.race([answer, gone]).finally(() => clearInterval(timer));
}

/** Only an extension can say. The others are told the network with each request. */
async function otherNetwork(wallet: Wallet, module: ModuleInterface): Promise<string | null> {
  if (!wallet.install) return null;
  const { network, networkPassphrase } = await module.getNetwork();
  if (networkPassphrase === PASSPHRASE) return null;
  return network === "PUBLIC" ? "Mainnet" : network;
}
