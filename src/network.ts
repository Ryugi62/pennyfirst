import {
  Account,
  Asset,
  BASE_FEE,
  Horizon,
  Keypair,
  NetworkError,
  Networks,
  NotFoundError,
  Operation,
  type Transaction,
  TransactionBuilder,
  contract,
  rpc,
  xdr,
} from "@stellar/stellar-sdk";
import { sleep, waitOut } from "./busy.ts";
import type { Signer } from "./wallet.ts";
import deployment from "../deployments/testnet.json" with { type: "json" };

export const PASSPHRASE = Networks.TESTNET;
export const RPC_URL = "https://soroban-testnet.stellar.org";
export const HORIZON_URL = "https://horizon-testnet.stellar.org";
export const CONTRACT_ID: string = deployment.contractId;

/** The RPC, except that a busy moment is waited out and never misreported. */
export class TestnetRpc extends rpc.Server {
  constructor(url: string, wait?: (ms: number) => Promise<void>) {
    super(url);
    waitOut(this, wait);
  }

  /** The SDK reports every failure here as a missing account, a busy network included. */
  override async getAccount(address: string): Promise<Account> {
    const accountId = Keypair.fromPublicKey(address).xdrPublicKey();
    const key = xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId }));
    const value = (await this.getLedgerEntries(key)).entries[0]?.val;
    if (value?.type !== "account") throw new Error(`The account ${address} does not exist.`);
    return new Account(address, value.value.seqNum.toString());
  }

  /** A transaction handed in twice is a duplicate, and its outcome can be looked up as usual. */
  override async sendTransaction(...args: Parameters<rpc.Server["sendTransaction"]>) {
    const sent = await super.sendTransaction(...args);
    return sent.status === "DUPLICATE" ? { ...sent, status: "PENDING" as const } : sent;
  }
}

export const horizon = waitOut(new Horizon.Server(HORIZON_URL));
export const server = new TestnetRpc(RPC_URL);

/** RPC nodes can be one ledger apart, so the next one asked may be this far behind. */
const LEDGER_SECONDS = 5n;

/** The contract compares deadlines with ledger time, which trails the clock. */
export async function ledgerIsPast(deadline: bigint, from: rpc.Server = server): Promise<boolean> {
  return BigInt((await from.getLatestLedger()).closeTime) > deadline + LEDGER_SECONDS;
}

const ASK_AGAIN_MS = 3_000;

/**
 * What became of a transaction whose answer was lost. NOT_FOUND means it never
 * ran and never will, because the ledger is past `expires`. Undefined means
 * still unknown when `isOver` said to stop asking.
 */
export async function outcomeOf(
  hash: string,
  expires: bigint,
  isOver: () => boolean,
  from: rpc.Server = server,
  wait = sleep,
): Promise<rpc.Api.GetTransactionResponse | undefined> {
  while (!isOver()) {
    // No answer says nothing about the transaction, so ask again.
    const found = await from.getTransaction(hash).catch(() => undefined);
    if (found && found.status !== rpc.Api.GetTransactionStatus.NOT_FOUND) return found;
    if (found && BigInt(found.latestLedgerCloseTime) > expires) return found;
    await wait(ASK_AGAIN_MS);
  }
  return undefined;
}

export const txUrl = (hash: string) => `https://stellar.expert/explorer/testnet/tx/${hash}`;
export const contractUrl = (id: string) => `https://stellar.expert/explorer/testnet/contract/${id}`;

/** Creates and funds an account with testnet XLM. */
export async function fund(address: string, from = horizon): Promise<void> {
  try {
    await from.friendbot(address).call().catch(async (error: unknown) => {
      // Asked again after a lost answer, it refuses because the account is already funded.
      if (!(await accountExists(address, from))) throw error;
    });
  } catch (error) {
    if (!isServerError(error)) throw error;
    throw new Error("The Stellar test network did not respond. Wait a moment, then run it again.", { cause: error });
  }
}

/** The SDK keeps the body of a refused request, not its status. A refusal by Horizon names its status there. */
function isServerError(error: unknown): boolean {
  if (!(error instanceof NetworkError) || error instanceof NotFoundError) return false;
  const status = (error.response as { status?: number } | undefined)?.status;
  return status === undefined || status >= 500;
}

async function accountExists(address: string, from: Horizon.Server): Promise<boolean> {
  try {
    await from.loadAccount(address);
    return true;
  } catch (error) {
    if (error instanceof NotFoundError) return false;
    throw error;
  }
}

/** Long enough for a person to read the request in their wallet and approve it. */
const SIGN_SECONDS = 300;

const signedBy = async (wallet: Exclude<Signer, Keypair>, tx: Transaction) =>
  TransactionBuilder.fromXdr((await wallet.signTransaction(tx.toXdr())).signedTxXdr, PASSPHRASE);

/** Builds, signs and submits a classic transaction. Returns its hash. */
export async function submitClassic(
  source: Signer,
  operations: xdr.Operation[],
  coSigners: Keypair[] = [],
): Promise<string> {
  const account = await horizon.loadAccount(source.publicKey());
  const builder = new TransactionBuilder(account, {
    fee: String(Number(BASE_FEE) * 100),
    networkPassphrase: PASSPHRASE,
  });
  for (const op of operations) builder.addOperation(op);
  const built = builder.setTimeout(SIGN_SECONDS).build();
  const tx = source instanceof Keypair ? built : await signedBy(source, built);
  tx.sign(...(source instanceof Keypair ? [source] : []), ...coSigners);
  const { hash } = await horizon.submitTransaction(tx);
  return hash;
}

/** "XLM" or "CODE:ISSUER" to an asset. */
export function parseAsset(text: string): Asset {
  if (text === "XLM" || text === "native") return Asset.native();
  const [code, issuer] = text.split(":");
  if (!code || !issuer) throw new Error(`"${text}" is not XLM or CODE:ISSUER`);
  return new Asset(code, issuer);
}

export const assetContract = (asset: Asset) => asset.contractId(PASSPHRASE);

/** Every asset has a reserved contract address; the first user deploys it. */
export async function deployAssetContract(payer: Keypair, asset: Asset): Promise<void> {
  const account = await server.getAccount(payer.publicKey());
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
    .addOperation(Operation.createStellarAssetContract({ asset }))
    .setTimeout(60)
    .build();
  const prepared = await server.prepareTransaction(tx);
  prepared.sign(payer);
  const { hash } = await server.sendTransaction(prepared);
  const done = await server.pollTransaction(hash);
  if (done.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
    throw new Error("The token's contract could not be created. Try again.");
  }
}

/** Adds a trustline, so the account can hold the asset. */
export function addToken(account: Signer, asset: Asset): Promise<string> {
  return submitClassic(account, [Operation.changeTrust({ asset })]);
}

/** The asset behind a token contract, read from the contract's own name. */
export async function assetOf(token: string): Promise<Asset> {
  if (token === assetContract(Asset.native())) return Asset.native();
  const client = await contract.Client.from<{
    name: () => Promise<contract.AssembledTransaction<string>>;
  }>({ contractId: token, networkPassphrase: PASSPHRASE, rpcUrl: RPC_URL, server });
  const asset = parseAsset((await client.name()).result);
  if (assetContract(asset) !== token) throw new Error("This token is not a Stellar asset.");
  return asset;
}
