import { describe, expect, it } from "vitest";
import { vestedQuantity, vestingScriptAddress } from "./vesting.js";

const day = 86_400_000;
const salary = 3_100_000_000n;

describe("contracts-library linear vesting", () => {
  it("vests the same amount as the on-chain predicate", () => {
    expect(vestedQuantity(salary, 0, 31 * day, 3 * day)).toBe(300_000_000n);
  });

  it("derives a testnet script address", () => {
    expect(vestingScriptAddress(0)).toMatch(/^addr_test1/);
  });
});
