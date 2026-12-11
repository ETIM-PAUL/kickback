import { describe, expect, it } from "vitest";

import { approvalParts, type Treasury, treasuryHash } from "./treasury.js";

const member = (c: string) => c.repeat(56);
const treasury: Treasury = {
  required: 2,
  members: [member("a"), member("b"), member("c")],
};

describe("treasury", () => {
  it("refuses fewer signers than the threshold", () => {
    const approve = (signers: string[]) =>
      approvalParts({ treasury, signers, networkId: 0 });
    expect(() => approve([member("a")])).toThrow(/needs 2/);
    // The same member twice, and a stranger, do not count.
    expect(() => approve([member("a"), member("a"), member("d")])).toThrow(/got 1/);
    expect(approve([member("a"), member("c")])).toHaveLength(2);
  });

  it("is a different employer for a different threshold", () => {
    expect(treasuryHash(treasury)).not.toBe(
      treasuryHash({ ...treasury, required: 3 }),
    );
  });
});
