// A shared treasury as the employer: an m-of-n native script. The validator
// accepts it when the transaction makes a withdrawal from the script's reward
// account, which makes the ledger check the script's signatures.
//
// The reward account must be registered once, with `registerTreasuryParts`.
import {
  certificate,
  guard,
  type NativeScript,
  output,
  type PartEntry,
  resolveNativeScriptHash,
  serializeNativeScript,
  serializeRewardAddress,
  spend,
  type UTxO,
  withdrawal,
} from "@meshsdk/core";

export type Treasury = {
  /** How many members must sign. */
  required: number;
  /** Payment key hashes of all members. */
  members: string[];
};

/** A treasury and the members who will sign one transaction. */
export type Approval = {
  treasury: Treasury;
  /** At least `treasury.required` of its members. */
  signers: string[];
  networkId: 0 | 1;
  /** Reward balance, which a withdrawal must take in full. Usually zero. */
  rewards?: bigint;
};

export function treasuryScript(t: Treasury): NativeScript {
  return {
    type: "atLeast",
    required: t.required,
    scripts: t.members.map((keyHash) => ({ type: "sig" as const, keyHash })),
  };
}

/** What a stream stores as its employer. */
export const treasuryHash = (t: Treasury): string =>
  resolveNativeScriptHash(treasuryScript(t));

/** Where the treasury holds funds. It stakes with the same script. */
export function treasuryAddress(t: Treasury, networkId: number): string {
  return serializeNativeScript(treasuryScript(t), treasuryHash(t), networkId, true)
    .address;
}

function signerGuards(a: Approval): PartEntry {
  const members = new Set(a.signers.filter((s) => a.treasury.members.includes(s)));
  if (members.size < a.treasury.required) {
    throw new Error(
      `This treasury needs ${a.treasury.required} members to sign, got ${members.size}.`,
    );
  }
  return [...members].map((keyHash) => guard.pubKey({ keyHash }));
}

/** The treasury's approval of whatever else is in the transaction. */
export function approvalParts(a: Approval): PartEntry[] {
  return [
    withdrawal.native({
      script: treasuryScript(a.treasury),
      amount: a.rewards ?? 0n,
    }),
    signerGuards(a),
  ];
}

/** Register the treasury's reward account. Once per treasury; costs a deposit. */
export function registerTreasuryParts(a: Approval): PartEntry[] {
  return [
    certificate.stakeRegistration({
      stake: serializeRewardAddress(treasuryHash(a.treasury), true, a.networkId),
      witness: { native: treasuryScript(a.treasury) },
    }),
    signerGuards(a),
  ];
}

/**
 * Spend treasury UTxOs on `pays` (unit to quantity) and send the rest back to
 * the treasury. Without that output the change would go to whoever pays the
 * fee. Put these after any parts whose outputs must come first.
 */
export function treasurySpendParts(p: {
  treasury: Treasury;
  funds: UTxO[];
  pays: Record<string, bigint>;
  networkId: number;
}): PartEntry[] {
  const left: Record<string, bigint> = {};
  for (const utxo of p.funds) {
    for (const a of utxo.output.amount) {
      left[a.unit] = (left[a.unit] ?? 0n) + BigInt(a.quantity);
    }
  }
  for (const [unit, quantity] of Object.entries(p.pays)) {
    left[unit] = (left[unit] ?? 0n) - quantity;
    if (left[unit] < 0n) throw new Error("The treasury UTxOs do not cover this.");
  }
  const rest = Object.fromEntries(Object.entries(left).filter(([, q]) => q > 0n));
  const script = treasuryScript(p.treasury);
  return [
    ...p.funds.map((utxo) => spend.native({ utxo, script })),
    Object.keys(rest).length > 0 &&
      output({ address: treasuryAddress(p.treasury, p.networkId), value: rest }),
  ];
}
