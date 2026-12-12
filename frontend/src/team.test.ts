import { describe, expect, it } from "vitest";

import { draftRows, newPerson } from "./team.js";

const ADDRESS =
  "addr_test1qq85zw4h0szkh5rcudhlv9mhpalr46tlsz3h0vn9p954xcsl7war47cfvqrtmpl9ck7peaxt9ya53g8k2z3ph2x8msds0assqa";

describe("team", () => {
  it("takes a named person with a testnet address", () => {
    expect(newPerson(" Ada ", "designer", ADDRESS, "1")).toMatchObject({ name: "Ada", address: ADDRESS });
    expect(() => newPerson("", "designer", ADDRESS, "1")).toThrow("name");
    expect(() => newPerson("Ada", "", "nope", "1")).toThrow();
  });

  it("fills addresses into a draft, only for people it knows", () => {
    const ada = newPerson("Ada", "designer", ADDRESS, "1");
    expect(draftRows([{ id: "1", amount: "600" }, { id: "9", amount: "1" }], [ada])).toEqual([
      { address: ADDRESS, amount: "600" },
    ]);
  });
});
