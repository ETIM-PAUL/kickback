// Building, signing and sending a transaction from the connected wallet.
import { type BrowserWallet, type PartEntry, TxBuilder } from "@meshsdk/core";
import type { NetworkInput } from "@meshsdk/core";

import { network, provider } from "./chain.js";

export type Progress = { step: "building" | "signing" | "waiting"; txHash?: string };

export async function send(
  wallet: BrowserWallet,
  parts: PartEntry[],
  report: (p: Progress) => void,
): Promise<string> {
  report({ step: "building" });
  const builder = new TxBuilder({ network: network as NetworkInput, provider });
  const built = await builder.build(parts, { payer: wallet });
  report({ step: "signing" });
  await built.sign();
  await built.submit();
  report({ step: "waiting", txHash: built.txHash });
  await built.awaitInclusion({ pollMs: 5000 });
  return built.txHash;
}

/** Wallets and nodes report failures as strings, objects or errors. */
export function reason(e: unknown): string {
  if (typeof e === "string") return e;
  const x = e as { message?: string; info?: string };
  const text = x?.info ?? x?.message ?? JSON.stringify(e);
  return text.length > 300 ? `${text.slice(0, 300)}…` : text;
}

export const explorer = (txHash: string): string =>
  `https://${network === "mainnet" ? "" : `${network}.`}cardanoscan.io/transaction/${txHash}`;
