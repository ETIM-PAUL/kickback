// A shared treasury as the employer: its members, the transaction that passes
// between them, and what that transaction does, read before anyone signs it.
import { deserializeAddress, SLOT_CONFIG_NETWORK, slotToBeginUnixTime, type UTxO } from "@meshsdk/core";
import { deserializeTx, Ed25519PublicKey } from "@meshsdk/core-cst";
import { treasury as dao } from "kickback-off-chain";

import { workerKeyHash } from "./payroll.js";

export type Treasury = dao.Treasury;

/** One member's address per line, and how many of them must sign. */
export function parseMembers(text: string, required: number): Treasury {
  const members = text
    .split(/\s+/)
    .filter(Boolean)
    .map((address, i) => {
      try {
        return workerKeyHash(address);
      } catch (e) {
        throw new Error(`Member ${i + 1}: ${(e as Error).message}`);
      }
    });
  return checkTreasury({ required, members });
}

export function checkTreasury(t: Treasury): Treasury {
  const { members, required } = t;
  if (!Array.isArray(members) || members.length < 2 || members.length > 10) {
    throw new Error("A treasury has 2 to 10 members.");
  }
  if (members.some((m) => !/^[0-9a-f]{56}$/.test(m))) throw new Error("A member key is not valid.");
  if (new Set(members).size !== members.length) throw new Error("The same member is listed twice.");
  if (!Number.isInteger(required) || required < 1 || required > members.length) {
    throw new Error(`Signatures needed: 1 to ${members.length}.`);
  }
  return { required, members };
}

export type Proposal = { treasury: Treasury; title: string; tx: string };

export const encodeProposal = (p: Proposal): string => JSON.stringify({ kickback: 1, ...p });

export function decodeProposal(text: string): Proposal {
  let raw: any;
  try {
    raw = JSON.parse(text.trim());
  } catch {
    throw new Error("That is not a Kickback proposal.");
  }
  if (raw?.kickback !== 1 || typeof raw.tx !== "string" || !/^[0-9a-f]+$/.test(raw.tx)) {
    throw new Error("That is not a Kickback proposal.");
  }
  return {
    treasury: checkTreasury(raw.treasury),
    // Written by whoever made the proposal: shown as their words, never trusted.
    title: String(raw.title ?? "").slice(0, 120),
    tx: raw.tx,
  };
}

export type Amounts = { lovelace: bigint; token: bigint };

export type Review = {
  hash: string;
  fee: bigint;
  /** POSIX ms the transaction expires; null if it does not. */
  expires: number | null;
  /** What leaves the treasury, after what comes back to it. */
  fromTreasury: Amounts;
  /** What leaves the reader's wallet, after change. */
  fromYou: Amounts;
  /** Outputs to anyone but the treasury and the reader. */
  pays: ({ to: string; isStream: boolean; keyHash: string } & Amounts)[];
  /** Certificates, votes and the like: what else the signatures would allow. */
  extras: string[];
  /** Key hashes that must sign, and those that have. */
  required: string[];
  signed: string[];
};

export type ReviewContext = {
  treasuryAddress: string;
  treasuryUtxos: UTxO[];
  myKeyHash: string;
  myUtxos: UTxO[];
  /** Pay token, policy and name in hex. */
  token: string;
  streamScript: string;
};

const sum = (list: Amounts[]): Amounts =>
  list.reduce((a, b) => ({ lovelace: a.lovelace + b.lovelace, token: a.token + b.token }), {
    lovelace: 0n,
    token: 0n,
  });

export async function review(tx: string, c: ReviewContext): Promise<Review> {
  const parsed = deserializeTx(tx);
  const body = parsed.body();
  const spent = new Set(body.inputs().values().map((i) => `${i.transactionId()}#${i.index()}`));
  const spentOf = (utxos: UTxO[]) =>
    sum(
      utxos
        .filter((u) => spent.has(`${u.input.txHash}#${u.input.outputIndex}`))
        .map((u) => {
          const of = (unit: string) =>
            BigInt(u.output.amount.find((a) => a.unit === unit)?.quantity ?? 0);
          return { lovelace: of("lovelace"), token: of(c.token) };
        }),
    );

  const outputs = body.outputs().map((o) => {
    const address = o.address().toBech32().toString();
    const parts = deserializeAddress(address);
    let token = 0n;
    for (const [unit, quantity] of o.amount().multiasset()?.entries() ?? []) {
      if (String(unit) === c.token) token += quantity;
    }
    return {
      address,
      keyHash: parts.pubKeyHash,
      scriptHash: parts.scriptHash,
      lovelace: BigInt(o.amount().coin()),
      token,
    };
  });
  const toTreasury = outputs.filter((o) => o.address === c.treasuryAddress);
  const toMe = outputs.filter((o) => o.keyHash === c.myKeyHash);
  const less = (spentSide: Amounts, back: Amounts[]): Amounts => {
    const returned = sum(back);
    return {
      lovelace: spentSide.lovelace - returned.lovelace,
      token: spentSide.token - returned.token,
    };
  };

  const extras = (body.certs()?.values() ?? []).map((cert) =>
    String((cert.toCore() as { __typename: string }).__typename)
      .replace(/Certificate$/, "")
      .replace(/([a-z])([A-Z])/g, "$1 $2"),
  );
  if (body.votingProcedures()) extras.push("Governance vote");
  if (body.proposalProcedures()?.size()) extras.push("Governance proposal");

  const signed: string[] = [];
  for (const witness of parsed.witnessSet().vkeys()?.values() ?? []) {
    signed.push((await Ed25519PublicKey.fromHex(witness.vkey()).hash()).hex().toString());
  }

  const ttl = body.ttl();
  return {
    hash: parsed.getId().toString(),
    fee: BigInt(body.fee()),
    expires: ttl === undefined ? null : slotToBeginUnixTime(Number(ttl), SLOT_CONFIG_NETWORK.preprod),
    fromTreasury: less(spentOf(c.treasuryUtxos), toTreasury),
    fromYou: less(spentOf(c.myUtxos), toMe),
    pays: outputs
      .filter((o) => o.address !== c.treasuryAddress && o.keyHash !== c.myKeyHash)
      .map((o) => ({
        to: o.address,
        isStream: o.scriptHash === c.streamScript,
        keyHash: o.keyHash,
        lovelace: o.lovelace,
        token: o.token,
      })),
    extras,
    required: (body.requiredSigners()?.values() ?? []).map((k) => String(k.value())),
    signed,
  };
}
