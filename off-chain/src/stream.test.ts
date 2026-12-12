import { describe, expect, it } from "vitest";
import {
  accrued,
  advanceFee,
  maxAdvance,
  maxYield,
  nextUnlock,
  type StreamDatum,
  streamTokenName,
  unlocked,
  vaultScriptHash,
  yieldSplit,
} from "./stream.js";

const day = 86_400_000;
const month = {
  salary: 3_100_000_000n,
  topUp: 0n,
  startTime: 0,
  endTime: 31 * day,
  dayLength: day,
  intervalDays: 14,
} as StreamDatum;

describe("stream", () => {
  it("derives the same token name as the validator", () => {
    // The same vector as token_name_matches_off_chain in stream.test.ak.
    expect(streamTokenName({ txHash: "aa".repeat(32), outputIndex: 3 }, 1)).toBe(
      "cb80bb04b23073d3b41c63714f07bbdb9dfb34e752f56015875a8493ec12ccd0",
    );
  });

  it("unlocks in the same steps as the validator", () => {
    expect(unlocked(month, 14 * day)).toBe(1_400_000_000n);
    expect(unlocked(month, 30 * day)).toBe(2_800_000_000n);
    expect(unlocked(month, 31 * day)).toBe(3_100_000_000n);
  });

  it("caps an advance at the same figure as the validator", () => {
    // The same case as advance_up_to_accrued_pay_not_yet_unlocked.
    const datum = { ...month, intervalDays: 3, claimed: 0n, advance: null };
    expect(maxAdvance(datum, 4.5 * day)).toBe(147_058_823n);
    expect(advanceFee(147_058_823n)).toBe(2_941_177n);
    expect(advanceFee(101n)).toBe(3n);
    expect(nextUnlock(datum, 4.5 * day)).toBe(6 * day);
    expect(nextUnlock({ ...datum, intervalDays: 14 }, 29 * day)).toBe(31 * day);
  });

  it("accrues by the second", () => {
    expect(accrued(month, 10 * day + day / 2)).toBe(1_050_000_000n);
  });
});

describe("yield vault", () => {
  const weekly = { ...month, intervalDays: 7, claimed: 0n } as StreamDatum;

  it("keeps a week of pay in the stream, like the validator", () => {
    // The case opt_in_moves_unneeded_pay_into_the_vault: day 5, cooldown to day 12.
    expect(maxYield(weekly, 3_100_000_000n, 5 * day)).toBe(1_900_000_000n);
    expect(maxYield(weekly, 1_000n, 5 * day)).toBe(0n);
  });

  it("splits yield nine tenths to the worker, rounding the fee down", () => {
    expect(yieldSplit(1000n)).toEqual({ worker: 900n, fee: 100n });
    expect(yieldSplit(19n)).toEqual({ worker: 18n, fee: 1n });
    expect(yieldSplit(0n)).toEqual({ worker: 0n, fee: 0n });
  });

  it("binds positions to the stream and the fee key", () => {
    const a = vaultScriptHash({ feeKey: "aa".repeat(28) });
    expect(a).toHaveLength(56);
    expect(vaultScriptHash({ feeKey: "bb".repeat(28) })).not.toBe(a);
  });
});
