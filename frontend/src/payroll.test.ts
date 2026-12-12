import { stream, type StreamRecord } from "kickback-off-chain";
import { describe, expect, it } from "vitest";

import { checkRows, parseAmount, parseBatch, summarize, workerKeyHash } from "./payroll.js";

// The deployer's public preprod address.
const ADDRESS =
  "addr_test1qq85zw4h0szkh5rcudhlv9mhpalr46tlsz3h0vn9p954xcsl7war47cfvqrtmpl9ck7peaxt9ya53g8k2z3ph2x8msds0assqa";
const KEY = "0f413ab77c056bd078e36ff617770f7e3ae97f80a377b26509695362";

describe("amounts", () => {
  it("reads typed figures without losing units", () => {
    expect(parseAmount("600")).toBe(600_000_000n);
    expect(parseAmount("1,250.5")).toBe(1_250_500_000n);
    expect(parseAmount("0.000001")).toBe(1n);
  });

  it("refuses what is not a positive amount", () => {
    for (const bad of ["", "0", "-5", "abc", "1.0000001", "1e3"]) {
      expect(parseAmount(bad)).toBeNull();
    }
  });
});

describe("payroll rows", () => {
  it("takes a testnet wallet address and keeps its key", () => {
    expect(workerKeyHash(ADDRESS)).toBe(KEY);
    expect(() => workerKeyHash("addr1qxyz")).toThrow("testnet");
    expect(() => workerKeyHash("addr_test1nonsense")).toThrow();
  });

  it("reads a pasted batch", () => {
    expect(parseBatch(`${ADDRESS}, 600\n\n${ADDRESS} 1,000`)).toEqual([
      { address: ADDRESS, amount: "600" },
      { address: ADDRESS, amount: "1,000" },
    ]);
    expect(() => parseBatch(ADDRESS)).toThrow("Line 1");
  });

  it("names the row that is wrong, and caps the batch", () => {
    expect(() =>
      checkRows([
        { address: ADDRESS, amount: "1" },
        { address: ADDRESS, amount: "0" },
      ]),
    ).toThrow("Worker 2");
    expect(() => checkRows(Array(21).fill({ address: ADDRESS, amount: "1" }))).toThrow("at most 20");
    expect(() => checkRows([])).toThrow("Add a worker");
  });
});

describe("dashboard", () => {
  it("totals what is locked, claimed, claimable and advanced", () => {
    const datum = {
      salary: 3_100n,
      topUp: 0n,
      startTime: 0,
      endTime: 31_000,
      dayLength: 1000,
      intervalDays: 1,
      claimed: 100n,
      advance: { amount: 50n, fee: 1n, dueTime: 0 },
      yieldPrincipal: 200n,
    } as stream.StreamDatum;
    const record = { datum, held: 2_800n } as StreamRecord;
    expect(summarize([record, record], 3_000)).toEqual({
      streams: 2,
      locked: 6_000n,
      claimed: 200n,
      claimable: 400n,
      advanced: 100n,
    });
  });
});
