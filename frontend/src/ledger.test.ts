import type { StreamAccount } from "kickback-off-chain";
import { describe, expect, it } from "vitest";

import { csv, lines, payslips, payslipText, plain } from "./ledger.js";
import { pdf } from "./pdf.js";

const DEC = Date.UTC(2026, 11, 12);
const entry = (kind: string, time: number, worker: bigint, employer: bigint, fee = 0n) =>
  ({ kind, txHash: `${kind}hash`, time, worker, employer, fee }) as StreamAccount["entries"][number];
const account = {
  name: "01",
  datum: { worker: "aa", employer: { kind: "key", hash: "bb" } },
  entries: [
    entry("open", DEC, 0n, -30_000_000n),
    entry("advance", DEC + 1, 2_000_000n, 0n),
    entry("claim", DEC + 2, 4_950_000n, 0n, 50_000n),
    entry("yield-out", DEC + 3, 100_000n, 0n),
    entry("claim", Date.UTC(2027, 0, 1), 9n, 0n),
  ],
} as StreamAccount;

describe("ledger", () => {
  const rows = lines([account], "2026-12");

  it("keeps one calendar month", () => {
    expect(rows.map((r) => r.event)).toEqual(["open", "advance", "claim", "yield-out"]);
    expect(lines([account], "2027-01")).toHaveLength(1);
  });

  it("writes figures a spreadsheet reads", () => {
    expect(plain(-1_234_500_000n)).toBe("-1234.5");
    const [head, open] = csv(rows, "mUSDCx").split("\r\n");
    expect(head!.split(",")).toHaveLength(11);
    expect(open).toBe("2026-12-12T00:00:00.000Z,openhash,01,open,aa,bb,0,0,0,-30,mUSDCx");
  });

  it("totals a payslip, with fees and yield apart", () => {
    const [slip] = payslips(rows, "2026-12");
    expect(slip).toMatchObject({ received: 6_950_000n, fees: 50_000n, gross: 7_000_000n, yield: 100_000n });
    expect(payslipText(slip!, "mUSDCx", "preprod")).toContain("Gross pay:       7 mUSDCx");
  });
});

describe("pdf", () => {
  it("points its index at each object", () => {
    const file = pdf(Array(120).fill("a (line) \\ with é"));
    expect(file.startsWith("%PDF-1.4")).toBe(true);
    expect(file).toContain("/Count 3");
    const table = file.slice(file.indexOf("\nxref\n") + 1).split("\n").slice(3);
    const offsets = table.filter((l) => l.endsWith("n ")).map((l) => Number(l.slice(0, 10)));
    offsets.forEach((at, i) => expect(file.slice(at).startsWith(`${i + 1} 0 obj`)).toBe(true));
    expect(file).toContain("a \\(line\\) \\\\ with ?");
  });
});
