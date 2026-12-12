import { describe, expect, it } from "vitest";

import { decodeProposal, encodeProposal, parseMembers, review } from "./dao.js";

const A = "addr_test1qq85zw4h0szkh5rcudhlv9mhpalr46tlsz3h0vn9p954xcsl7war47cfvqrtmpl9ck7peaxt9ya53g8k2z3ph2x8msds0assqa";
const B = "addr_test1qz3e6y8da4nm7ll5239y9a0403vws9nyekjrff27yk7kd3vv6m8zuu2qh582d68suraay7eed70fsw932ekd0thg6s9s02wnkr";
const KEY_A = "0f413ab77c056bd078e36ff617770f7e3ae97f80a377b26509695362";

// A real preprod payment of 20 ada from A to B, with A's signature.
const TX = "84a300d901028182582024a859d06af3caa880c2e41142586578c132254c880a23187c7091d80de8b48d01018282583900a39d10eded67bf7ff4544a42f5f57c58e81664cda434a55e25bd66c58cd6ce2e7140bd0ea6e8f0e0fbd27b396f9e9838b1566cd7aee8d40b1a01312d00825839000f413ab77c056bd078e36ff617770f7e3ae97f80a377b265096953621ff3ba3afb096006bd87e5c5bc1cf4cb293b48a0f650a21ba8c7dc1b821b0000000250718c40a1581c15134a16ed6138242ab53b81a0567730f62dbd5e2f87a1c6542defc6a1466d55534443781b000000d18c2e2800021a000299e9a100d9010281825820e0e1101103e4f3133a930e0198418b20d0ad70b9fdc1f33dd756072204a7ca5c5840cc4a613d1dad06194124417760cb063410375865347e8a3a9f295a877ae63921582eed2837747ecdf95db9c752a6248730c875f3b9347443bb21747b1eea000bf5f6";

describe("treasury members", () => {
  it("takes addresses and a threshold", () => {
    expect(parseMembers(`${A}\n${B}`, 2).members).toHaveLength(2);
    expect(() => parseMembers(A, 1)).toThrow("2 to 10");
    expect(() => parseMembers(`${A} ${A}`, 1)).toThrow("twice");
    expect(() => parseMembers(`${A} ${B}`, 3)).toThrow("1 to 2");
    expect(() => parseMembers(`${A} nonsense`, 1)).toThrow("Member 2");
  });

  it("round-trips a proposal and refuses anything else", () => {
    const proposal = { treasury: parseMembers(`${A} ${B}`, 2), title: "Grant", tx: TX };
    expect(decodeProposal(encodeProposal(proposal))).toEqual(proposal);
    for (const bad of ["", "{}", '{"kickback":1,"tx":"zz"}']) {
      expect(() => decodeProposal(bad)).toThrow();
    }
  });
});

describe("review before signing", () => {
  it("reads who is paid, the fee and who has signed", async () => {
    const seen = await review(TX, {
      treasuryAddress: "none",
      treasuryUtxos: [],
      myKeyHash: KEY_A,
      myUtxos: [],
      token: "15134a16ed6138242ab53b81a0567730f62dbd5e2f87a1c6542defc66d5553444378",
      streamScript: "477e521e0af5042e62fd9e1f3c41935e976e62af74b00850150956c6",
    });
    expect(seen.hash).toBe("d5e0093f2008633d998bd5f3fdec604201a5525d25c477edf6879d018b0eb825");
    expect(seen.fee).toBe(170_473n);
    expect(seen.expires).toBeNull();
    expect(seen.pays).toMatchObject([{ to: B, lovelace: 20_000_000n, token: 0n, isStream: false }]);
    expect(seen.signed).toEqual([KEY_A]);
    expect(seen.required).toEqual([]);
    expect(seen.extras).toEqual([]);
  });
});
