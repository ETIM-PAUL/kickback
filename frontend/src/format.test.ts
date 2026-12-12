import { describe, expect, it } from "vitest";

import { reason, short, units } from "./format.js";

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

describe("reason", () => {
  it("says the chain service was unreachable instead of dumping the response", () => {
    const dump = 'fetching the protocol parameters failed: {"data":"","headers":{},"status":502}';
    expect(reason(new Error(dump))).toContain("Could not reach the chain service");
    expect(reason(new Error(dump.replace("502", "429")))).toContain("try again");
  });

  it("passes other failures through", () => {
    expect(reason({ info: "User declined" })).toBe("User declined");
    expect(reason(new Error('{"status":400,"message":"bad"}'))).toContain("400");
  });
});
