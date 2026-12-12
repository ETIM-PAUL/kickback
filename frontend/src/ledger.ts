// The monthly ledger and payslips, worked out from each stream's own
// transactions. Months are calendar months in UTC, by block time.
import type { StreamAccount } from "kickback-off-chain";

export const monthOf = (time: number): string => new Date(time).toISOString().slice(0, 7);

export type Line = {
  time: number;
  txHash: string;
  stream: string;
  event: string;
  worker: string;
  employer: string;
  /** Salary and advances the worker received, net of fees. */
  salary: bigint;
  /** The worker's share of vault yield. */
  yield: bigint;
  /** Advance fee taken out of the worker's pay. */
  fee: bigint;
  /** Change in the employer's holdings; negative is paid in. */
  employerNet: bigint;
};

export function lines(accounts: StreamAccount[], month: string): Line[] {
  return accounts
    .flatMap((a) =>
      a.entries.map((e) => ({
        time: e.time,
        txHash: e.txHash,
        stream: a.name,
        event: e.kind,
        worker: a.datum.worker,
        employer: a.datum.employer.hash,
        salary: e.kind === "yield-out" ? 0n : e.worker,
        yield: e.kind === "yield-out" ? e.worker : 0n,
        fee: e.fee,
        employerNet: e.employer,
      })),
    )
    .filter((l) => monthOf(l.time) === month)
    .sort((a, b) => a.time - b.time);
}

/** A figure without separators, for spreadsheets. */
export function plain(amount: bigint, decimals = 6): string {
  const sign = amount < 0n ? "-" : "";
  const size = amount < 0n ? -amount : amount;
  const unit = 10n ** BigInt(decimals);
  const part = (size % unit).toString().padStart(decimals, "0").replace(/0+$/, "");
  return `${sign}${size / unit}${part ? `.${part}` : ""}`;
}

export function csv(rows: Line[], token: string, decimals = 6): string {
  const head = [
    "date_utc", "transaction", "stream", "event", "worker_key", "employer_key",
    "paid_to_worker", "yield_to_worker", "advance_fee", "employer_net", "token",
  ];
  const body = rows.map((l) => [
    new Date(l.time).toISOString(),
    l.txHash,
    l.stream,
    l.event,
    l.worker,
    l.employer,
    plain(l.salary, decimals),
    plain(l.yield, decimals),
    plain(l.fee, decimals),
    plain(l.employerNet, decimals),
    token,
  ]);
  return [head, ...body].map((row) => row.join(",")).join("\r\n") + "\r\n";
}

export type Payslip = {
  worker: string;
  month: string;
  received: bigint;
  fees: bigint;
  /** Pay before the advance fees: what was received plus the fees. */
  gross: bigint;
  yield: bigint;
  lines: Line[];
};

/** One payslip per worker paid in the month. */
export function payslips(rows: Line[], month: string): Payslip[] {
  const by = new Map<string, Line[]>();
  for (const l of rows) {
    if (l.salary === 0n && l.fee === 0n && l.yield === 0n) continue;
    by.set(l.worker, [...(by.get(l.worker) ?? []), l]);
  }
  return [...by].map(([worker, list]) => {
    const total = (pick: (l: Line) => bigint) => list.reduce((s, l) => s + pick(l), 0n);
    const received = total((l) => l.salary);
    const fees = total((l) => l.fee);
    return { worker, month, received, fees, gross: received + fees, yield: total((l) => l.yield), lines: list };
  });
}

export function payslipText(p: Payslip, token: string, network: string, decimals = 6): string[] {
  const n = (x: bigint) => `${plain(x, decimals)} ${token}`;
  return [
    "KICKBACK PAYSLIP",
    `Month (UTC): ${p.month}`,
    `Network: Cardano ${network} (test network, not real money)`,
    `Worker key: ${p.worker}`,
    "",
    `Gross pay:       ${n(p.gross)}`,
    `Advance fees:    ${n(p.fees)}`,
    `Pay received:    ${n(p.received)}`,
    `Yield received:  ${n(p.yield)}`,
    "",
    "Payments",
    ...p.lines.flatMap((l) => [
      `${new Date(l.time).toISOString().slice(0, 16).replace("T", " ")}  ${l.event.padEnd(10)} ${n(l.salary + l.yield)}${l.fee ? `  (fee ${plain(l.fee, decimals)})` : ""}`,
      `  tx ${l.txHash}`,
    ]),
    "",
    "Built from on-chain transactions. It is a record, not tax advice.",
  ];
}
