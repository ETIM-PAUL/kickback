import { stream, type StreamRecord } from "kickback-off-chain";
import { describe, expect, it } from "vitest";

import { advanceQuote, claimNow, countdown, intervalWindow, nextClaimAt, SETTLE, YIELD_WINDOW, yieldQuote } from "./claims.js";

// A 31-"day" period of 100 units a day, on 3-day unlocks.
const day = 1_000_000;
const datum = {
  salary: 3_100n,
  topUp: 0n,
  startTime: 0,
  endTime: 31 * day,
  dayLength: day,
  intervalDays: 3,
  claimed: 0n,
  advance: null,
  yieldPrincipal: 0n,
} as stream.StreamDatum;
const record = (change: Partial<stream.StreamDatum> = {}, held = 3_100n) =>
  ({ datum: { ...datum, ...change }, held }) as StreamRecord;
/** The moment at which a claim's validity range starts at day `n`. */
const at = (n: number) => n * day + SETTLE;

describe("claiming", () => {
  it("offers what unlocked at the last boundary", () => {
    expect(claimNow(record(), at(2))).toMatchObject({ amount: 0n, blocked: "nothing" });
    expect(claimNow(record(), at(7))).toEqual({ amount: 600n, repays: 0n, closes: false });
    expect(claimNow(record({ claimed: 600n }, 2_500n), at(7)).blocked).toBe("nothing");
  });

  it("closes the stream on the last claim", () => {
    expect(claimNow(record({ claimed: 3_000n }, 100n), at(31))).toMatchObject({
      amount: 100n,
      closes: true,
    });
  });

  it("repays an advance, and waits until the unlock covers it", () => {
    const advance = { amount: 500n, fee: 10n, dueTime: 0 };
    expect(claimNow(record({ advance }), at(3))).toMatchObject({ blocked: "advance" });
    expect(claimNow(record({ advance }), at(6))).toEqual({
      amount: 600n,
      repays: 510n,
      closes: false,
    });
  });

  it("offers no more than the stream holds while pay is in the vault", () => {
    expect(claimNow(record({ yieldPrincipal: 2_900n }, 200n), at(7)).amount).toBe(200n);
  });
});

describe("unlocks and intervals", () => {
  it("counts down to the next boundary, then stops", () => {
    expect(nextClaimAt(datum, at(4))).toBe(at(6));
    expect(nextClaimAt(datum, at(30))).toBe(at(31));
    expect(nextClaimAt(datum, at(31))).toBeNull();
  });

  it("lets the interval be chosen only in the first 3 days, without an advance", () => {
    expect(intervalWindow(datum, day).open).toBe(true);
    expect(intervalWindow(datum, 3 * day).open).toBe(false);
    expect(intervalWindow({ ...datum, advance: { amount: 1n, fee: 0n, dueTime: 0 } }, day).open).toBe(false);
  });

  it("prints a countdown", () => {
    expect(countdown(125_000)).toBe("2m 05s");
    expect(countdown(3 * 3_600_000 + 720_000)).toBe("3h 12m");
    expect(countdown(28 * 3_600_000)).toBe("1d 4h");
  });
});

describe("advances", () => {
  // Day 2 of 3: 200 earned and still locked, so 196 plus a fee of 4 fits.
  it("lends up to what has been earned, less the fee", () => {
    expect(advanceQuote(record(), at(2), 1_000n)).toEqual({ cap: 196n });
    expect(stream.advanceFee(196n)).toBe(4n);
  });

  it("is limited by what the pool holds", () => {
    expect(advanceQuote(record(), at(2), 50n)).toEqual({ cap: 50n });
    expect(advanceQuote(record(), at(2), 0n)).toMatchObject({ cap: 0n, why: "The advance pool is empty." });
  });

  it("is refused while one is open, after the period, or with too much in the vault", () => {
    const advance = { amount: 1n, fee: 1n, dueTime: 0 };
    expect(advanceQuote(record({ advance }), at(2), 1_000n).why).toContain("already open");
    expect(advanceQuote(record(), at(31), 1_000n).why).toContain("over");
    expect(advanceQuote(record({ yieldPrincipal: 3_000n }, 100n), at(2), 1_000n).why).toContain("vault");
    expect(advanceQuote(record(), at(0), 1_000n).why).toContain("Nothing has been earned");
  });
});

describe("yield", () => {
  // At day 2 a 7-day cooldown ends about day 9, when 900 will be earned.
  it("offers only what is not due within the cooldown", () => {
    expect(yieldQuote(record({ intervalDays: 7 }), 2 * day - YIELD_WINDOW)).toEqual({ max: 2_200n });
  });

  it("needs a long interval, no advance, nothing parked and time left", () => {
    expect(yieldQuote(record(), day).why).toContain("7 or 14");
    const advance = { amount: 1n, fee: 1n, dueTime: 0 };
    expect(yieldQuote(record({ intervalDays: 7, advance }), day).why).toContain("advance");
    expect(yieldQuote(record({ intervalDays: 7, yieldPrincipal: 5n }), day).why).toContain("already");
    expect(yieldQuote(record({ intervalDays: 14 }), 25 * day)).toMatchObject({ max: 0n });
  });
});
