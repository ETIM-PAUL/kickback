// Mock USDCx for trying the app on preprod. The token sits at a script address
// that any transaction may spend from, so no server or key hands it out. Anyone
// could empty it, which only matters as far as a mock token does.
import { type NativeScript, output, type PartEntry, serializeNativeScript, spend, type UTxO } from "@meshsdk/core";

export const FAUCET_SCRIPT: NativeScript = { type: "all", scripts: [] };
/** What one request takes, in the token's smallest unit: 1,000 mUSDCx. */
export const FAUCET_AMOUNT = 1_000_000_000n;

export const faucetAddress = (networkId: number): string =>
  serializeNativeScript(FAUCET_SCRIPT, undefined, networkId).address;

const held = (u: UTxO, unit: string) => BigInt(u.output.amount.find((a) => a.unit === unit)?.quantity ?? 0);

/**
 * Takes the amount from one faucet UTxO and puts the rest back. The wallet that
 * pays the fee receives the tokens as change. `pick` (0 to 1) spreads requests
 * over the UTxOs, so two at once rarely collide.
 */
export function faucetParts(utxos: UTxO[], unit: string, networkId: number, pick = Math.random()): PartEntry[] {
  const ready = utxos.filter((u) => held(u, unit) >= FAUCET_AMOUNT);
  const utxo = ready[Math.floor(pick * ready.length)];
  if (!utxo) throw new Error("The faucet is empty.");
  const rest: Record<string, bigint> = {};
  for (const a of utxo.output.amount) {
    const left = BigInt(a.quantity) - (a.unit === unit ? FAUCET_AMOUNT : 0n);
    if (left > 0n) rest[a.unit] = left;
  }
  return [spend.native({ utxo, script: FAUCET_SCRIPT }), output({ address: faucetAddress(networkId), value: rest })];
}
