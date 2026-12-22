import {
  Asset,
  BASE_FEE,
  Horizon,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  contract,
  rpc,
  xdr,
} from "@stellar/stellar-sdk";
import { patiently } from "./busy.ts";
import deployment from "../deployments/testnet.json" with { type: "json" };

export const PASSPHRASE = Networks.TESTNET;
export const RPC_URL = "https://soroban-testnet.stellar.org";
export const HORIZON_URL = "https://horizon-testnet.stellar.org";
export const CONTRACT_ID: string = deployment.contractId;

export const horizon = new Horizon.Server(HORIZON_URL);
export const server = new rpc.Server(RPC_URL);

export const txUrl = (hash: string) => `https://stellar.expert/explorer/testnet/tx/${hash}`;
export const contractUrl = (id: string) => `https://stellar.expert/explorer/testnet/contract/${id}`;

/** Creates and funds an account with testnet XLM. */
export async function fund(address: string): Promise<void> {
  await horizon.friendbot(address).call();
}

/** Builds, signs and submits a classic transaction. Returns its hash. */
export async function submitClassic(
  source: Keypair,
  operations: xdr.Operation[],
  coSigners: Keypair[] = [],
): Promise<string> {
  const account = await horizon.loadAccount(source.publicKey());
  const builder = new TransactionBuilder(account, {
    fee: String(Number(BASE_FEE) * 100),
    networkPassphrase: PASSPHRASE,
  });
  for (const op of operations) builder.addOperation(op);
  const tx = builder.setTimeout(60).build();
  tx.sign(source, ...coSigners);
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
export function addToken(account: Keypair, asset: Asset): Promise<string> {
  return submitClassic(account, [Operation.changeTrust({ asset })]);
}

/** The asset behind a token contract, read from the contract's own name. */
export async function assetOf(token: string): Promise<Asset> {
  if (token === assetContract(Asset.native())) return Asset.native();
  const asset = await patiently(async () => {
    const client = await contract.Client.from<{
      name: () => Promise<contract.AssembledTransaction<string>>;
    }>({ contractId: token, networkPassphrase: PASSPHRASE, rpcUrl: RPC_URL });
    return parseAsset((await client.name()).result);
  });
  if (assetContract(asset) !== token) throw new Error("This token is not a Stellar asset.");
  return asset;
}
