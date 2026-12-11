import { describe, expect, it } from "vitest";
import { accrued, type StreamDatum, streamTokenName, unlocked } from "./stream.js";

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

  it("accrues by the second", () => {
    expect(accrued(month, 10 * day + day / 2)).toBe(1_050_000_000n);
  });
});
