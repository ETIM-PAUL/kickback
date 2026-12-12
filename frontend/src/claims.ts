// What the worker screen computes: what can be claimed, when the next unlock
// lands, and whether the interval can still be changed.
import { stream, type StreamRecord } from "kickback-off-chain";

/** A validity range starts this far back, because the chain's clock trails ours. */
export const SETTLE = 90_000;

export const INTERVALS = [1, 3, 7, 14] as const;
export type Interval = (typeof INTERVALS)[number];

/** The start of the validity range for a claim built at `now`. Slots are whole seconds. */
export const claimFrom = (now: number): number => Math.floor((now - SETTLE) / 1000) * 1000;

const owedBy = (d: stream.StreamDatum): bigint =>
  d.advance ? d.advance.amount + d.advance.fee : 0n;

export type Claim = {
  /** Taken out of the stream. */
  amount: bigint;
  /** Part of `amount` that goes back to the advance pool. */
  repays: bigint;
  /** This claim empties the stream and closes it. */
  closes: boolean;
  /** Why it cannot be sent now, if it cannot. */
  blocked?: "nothing" | "advance";
};

export function claimNow({ datum, held }: StreamRecord, now: number): Claim {
  const due = stream.unlocked(datum, claimFrom(now)) - datum.claimed;
  // Pay parked in the vault is unlocked but not in the stream.
  const amount = due > held ? held : due > 0n ? due : 0n;
  const repays = owedBy(datum);
  return {
    amount,
    repays,
    closes: datum.claimed + amount === stream.total(datum),
    blocked: amount <= 0n ? "nothing" : amount < repays ? "advance" : undefined,
  };
}

/** When the claimable figure next grows; null once everything has unlocked. */
export function nextClaimAt(d: stream.StreamDatum, now: number): number | null {
  const at = claimFrom(now);
  if (at >= d.endTime) return null;
  return stream.nextUnlock(d, Math.max(at, d.startTime)) + SETTLE;
}

/** The time left to choose an interval, or why it cannot be chosen. */
export function intervalWindow(
  d: stream.StreamDatum,
  now: number,
): { open: true; until: number } | { open: false; why: string } {
  if (d.advance) return { open: false, why: "An advance is open." };
  const deadline = stream.intervalDeadline(d);
  // Signing and submitting take a moment.
  if (now > deadline - 30_000) {
    return { open: false, why: "It can only be chosen in the first 3 days of the period." };
  }
  return { open: true, until: Math.min(now + 5 * 60_000, deadline) };
}

/** 1d 4h, 3h 12m, 2m 05s. */
export function countdown(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const [d, h, m] = [Math.floor(s / 86_400), Math.floor(s / 3600) % 24, Math.floor(s / 60) % 60];
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${m}m`;
  return `${m}m ${String(s % 60).padStart(2, "0")}s`;
}

export type AdvanceQuote = {
  /** The most that can be borrowed now. */
  cap: bigint;
  /** Why nothing can be borrowed, when `cap` is zero. */
  why?: string;
};

/** `pooled` is the largest amount one pool UTxO can lend. */
export function advanceQuote(
  { datum, held }: StreamRecord,
  now: number,
  pooled: bigint,
): AdvanceQuote {
  const at = claimFrom(now);
  const none = (why: string) => ({ cap: 0n, why });
  if (datum.advance) return none("An advance is already open.");
  if (at >= datum.endTime) return none("The period is over.");
  // The stream must hold enough to repay when the advance falls due.
  if (held < stream.unlocked(datum, stream.nextUnlock(datum, at)) - datum.claimed) {
    return none("Too much of this pay is in the yield vault.");
  }
  const most = stream.maxAdvance(datum, at);
  if (most === 0n) return none("Nothing has been earned since the last unlock yet.");
  if (pooled === 0n) return none("The advance pool is empty.");
  return { cap: most < pooled ? most : pooled };
}

/** An opt-in transaction is valid this long; the vault counts from its expiry. */
export const YIELD_WINDOW = 3 * 60_000;

/** The pay that may be parked: what is not due within the vault's cooldown. */
export function yieldQuote(
  { datum, held }: StreamRecord,
  now: number,
): { max: bigint; why?: string } {
  const none = (why: string) => ({ max: 0n, why });
  if (datum.intervalDays < 7) return none("Yield needs unlocks every 7 or 14 days.");
  if (datum.advance) return none("Repay your advance first.");
  if (datum.yieldPrincipal > 0n) return none("Pay is already in the vault.");
  const max = stream.maxYield(datum, held, now + YIELD_WINDOW);
  if (max === 0n) return none("All the pay left is due within the vault's 7-day cooldown.");
  return { max };
}
