// Connecting to a public network (preprod). A Blockfrost project key is used
// when given; without one the public Koios endpoint is used, which needs no key.
// Read from the environment only; nothing here is written to disk.
import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import type { Api } from "./indexer.js";
import {
  BlockfrostProvider,
  KoiosProvider,
  MeshWallet,
  type NetworkInput,
  type YaciProvider,
} from "@meshsdk/core";

export type PublicNetwork = "preview" | "preprod" | "mainnet";

export type Chain = {
  /** A public network's name; a local devnet in tests. */
  network: string;
  networkId: 0 | 1;
  provider: BlockfrostProvider | KoiosProvider | YaciProvider;
  /** Which service answers, for messages. */
  via: string;
  /** How to reach the same service for `createIndexer`. */
  api?: Api;
  /** What to build for when the network is not a public one. */
  builderNetwork?: NetworkInput;
};

const KOIOS: Record<PublicNetwork, string> = {
  preview: "https://preview.koios.rest/api/v1",
  preprod: "https://preprod.koios.rest/api/v1",
  mainnet: "https://api.koios.rest/api/v1",
};

export function loadChainEnv(files = ["../.env", ".env.local", ".env"]): void {
  for (const path of files) {
    if (existsSync(path)) loadDotenv({ path, override: false });
  }
}

/**
 * The chain described by the environment. `CARDANO_NETWORK` picks the network;
 * `BLOCKFROST_API_KEY` (a project id for that network) picks Blockfrost;
 * `KOIOS_URL` overrides the public Koios endpoint.
 */
export function createChain(): Chain {
  loadChainEnv();
  const network = (process.env.CARDANO_NETWORK ?? "preprod").trim() as PublicNetwork;
  if (!(network in KOIOS)) {
    throw new Error("CARDANO_NETWORK must be preview, preprod or mainnet.");
  }
  const key = (process.env.BLOCKFROST_API_KEY ?? "").trim();
  const provider = key
    ? new BlockfrostProvider(key)
    : new KoiosProvider((process.env.KOIOS_URL ?? "").trim() || KOIOS[network]);
  if (!key) {
    // Mesh sends "Authorization: Bearer undefined" when Koios is given a URL
    // and no token; Koios answers 403, and Mesh turns that into "no UTxOs".
    const headers = (provider as unknown as { _axiosInstance: { defaults: { headers: Record<string, unknown> } } })
      ._axiosInstance.defaults.headers;
    delete headers.Authorization;
  }
  const blockfrostUrl =
    (process.env.BLOCKFROST_URL ?? "").trim() ||
    `https://cardano-${network}.blockfrost.io/api/v0`;
  const api: Api = key
    ? { kind: "blockfrost", url: blockfrostUrl, headers: { project_id: key } }
    : { kind: "koios", url: (process.env.KOIOS_URL ?? "").trim() || KOIOS[network] };
  return {
    network,
    networkId: network === "mainnet" ? 1 : 0,
    provider,
    via: key ? "Blockfrost" : "Koios",
    api,
  };
}

export async function openWallet(chain: Chain, mnemonic: string): Promise<MeshWallet> {
  const wallet = new MeshWallet({
    networkId: chain.networkId,
    fetcher: chain.provider,
    submitter: chain.provider,
    key: { type: "mnemonic", words: mnemonic.trim().split(/\s+/) },
  });
  await wallet.init();
  return wallet;
}
