import { describe, expect, it } from "vitest";

import { short, units } from "./format.js";

describe("format", () => {
  it("shows six-decimal amounts without rounding", () => {
    expect(units(0n)).toBe("0");
    expect(units(1n)).toBe("0.000001");
    expect(units(3_100_000_000n)).toBe("3,100");
    expect(units(9_939_553_344n)).toBe("9,939.553344");
    expect(units(-1_500_000n)).toBe("-1.5");
  });

  it("shortens long identifiers", () => {
    expect(short("abc")).toBe("abc");
    expect(short("a".repeat(20) + "b".repeat(20))).toBe(`${"a".repeat(12)}…${"b".repeat(6)}`);
  });
});
