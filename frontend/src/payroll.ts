// What the employer screens compute, apart from the screens themselves.
import { deserializeAddress } from "@meshsdk/core";
import { stream, type StreamRecord } from "kickback-off-chain";

/** A typed figure as smallest units; null unless it is a positive amount. */
export function parseAmount(text: string, decimals = 6): bigint | null {
  const match = /^(\d+)(?:\.(\d*))?$/.exec(text.trim().replace(/,(?=\d{3}(\D|$))/g, ""));
  if (!match) return null;
  const part = match[2] ?? "";
  if (part.length > decimals) return null;
  const amount = BigInt(match[1]!) * 10n ** BigInt(decimals) + BigInt(part.padEnd(decimals, "0") || "0");
  return amount > 0n ? amount : null;
}

/** The payment key hash of a testnet address a stream can pay. */
export function workerKeyHash(address: string): string {
  const text = address.trim();
  if (!text.startsWith("addr_test1")) {
    throw new Error("Use a testnet address (it starts addr_test1).");
  }
  let parsed;
  try {
    parsed = deserializeAddress(text);
  } catch {
    throw new Error("That is not a valid address.");
  }
  if (!parsed.pubKeyHash) throw new Error("That is a script address. Use a wallet address.");
  return parsed.pubKeyHash;
}

export type Row = { address: string; amount: string };

/** "address, amount" per line, as pasted from a spreadsheet. */
export function parseBatch(text: string): Row[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line, i) => {
      const [address, ...rest] = line.split(/[\s,;]+/);
      if (rest.length === 0) throw new Error(`Line ${i + 1} needs an address and an amount.`);
      // "1,000" splits on its comma: the pieces of the figure go back together.
      return { address: address!, amount: rest.join(",") };
    });
}

export type Checked = { address: string; keyHash: string; amount: bigint };

/** The rows of a payroll form, or what is wrong with the first bad one. */
export function checkRows(rows: Row[], decimals = 6): Checked[] {
  if (rows.length === 0) throw new Error("Add a worker.");
  if (rows.length > stream.MAX_BATCH) {
    throw new Error(`One transaction opens at most ${stream.MAX_BATCH} streams.`);
  }
  return rows.map((row, i) => {
    const where = rows.length > 1 ? `Worker ${i + 1}: ` : "";
    let keyHash: string;
    try {
      keyHash = workerKeyHash(row.address);
    } catch (e) {
      throw new Error(where + (e as Error).message);
    }
    const amount = parseAmount(row.amount, decimals);
    if (amount === null) throw new Error(`${where}enter a salary above zero.`);
    return { address: row.address.trim(), keyHash, amount };
  });
}

export type Summary = {
  streams: number;
  /** Pay token held by the streams and parked in the vault. */
  locked: bigint;
  claimed: bigint;
  /** Unlocked and waiting to be claimed. */
  claimable: bigint;
  advanced: bigint;
};

export function summarize(records: StreamRecord[], now: number): Summary {
  return records.reduce<Summary>(
    (sum, { datum, held }) => {
      const waiting = stream.unlocked(datum, now) - datum.claimed;
      return {
        streams: sum.streams + 1,
        locked: sum.locked + held + datum.yieldPrincipal,
        claimed: sum.claimed + datum.claimed,
        claimable: sum.claimable + (waiting > 0n ? waiting : 0n),
        advanced: sum.advanced + (datum.advance?.amount ?? 0n),
      };
    },
    { streams: 0, locked: 0n, claimed: 0n, claimable: 0n, advanced: 0n },
  );
}

/** Share of the period's pay earned by `now`, 0 to 100. */
export function earnedPercent(record: StreamRecord, now: number): number {
  const total = stream.total(record.datum);
  return total === 0n ? 0 : Number((stream.accrued(record.datum, now) * 1000n) / total) / 10;
}

export const DAY = 86_400_000;
/** For showing the app in minutes rather than weeks. */
export const DEMO_DAY = 60_000;

/** How much of a stream has passed an unlock, as a percentage for the timeline. */
export function unlockedPercent(record: StreamRecord, now: number): number {
  const total = stream.total(record.datum);
  return total === 0n ? 0 : Number((stream.unlocked(record.datum, now) * 100n) / total);
}
