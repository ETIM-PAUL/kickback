// The month's CSV ledger and payslips, for whichever side is looking.
import { DownloadSimple, FileText } from "@phosphor-icons/react";
import type { StreamFilter } from "kickback-off-chain";
import { useState } from "react";

import { indexer, network } from "./chain.js";
import { short } from "./format.js";
import { csv, type Line, lines, monthOf, type Payslip, payslips, payslipText } from "./ledger.js";
import { pdf } from "./pdf.js";
import { money, TOKEN } from "./shared.js";
import { PanelHead } from "./ui.js";
import { reason } from "./tx.js";

function download(name: string, type: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

export function Export({ filter }: { filter: StreamFilter }) {
  const [month, setMonth] = useState(monthOf(Date.now()));
  const [found, setFound] = useState<{ month: string; rows: Line[]; slips: Payslip[] } | null>(null);
  const [state, setState] = useState<{ busy?: boolean; error?: string }>({});

  const read = async () => {
    setState({ busy: true });
    try {
      const rows = lines(await indexer.accounts(filter), month);
      setFound({ month, rows, slips: payslips(rows, month) });
      setState({});
    } catch (e) {
      setState({ error: reason(e) });
    }
  };

  return (
    <section className="panel">
      <PanelHead icon={<FileText />} title="Tax and accounting export" />
      <div className="row form">
        <label className="inline">
          Month (UTC)
          <input aria-label="Month" type="month" value={month} onChange={(e) => setMonth(e.target.value)} />
        </label>
        <button className="ghost" disabled={state.busy || !month} onClick={() => void read()}>
          {state.busy ? "Reading the chain…" : "Read the records"}
        </button>
      </div>
      {state.error && <p className="error">{state.error}</p>}
      {found && found.rows.length === 0 && <p className="muted">Nothing happened in {found.month}.</p>}
      {found && found.rows.length > 0 && (
        <>
          <p className="small-print">
            {found.rows.length} transactions in {found.month}, closed streams included.
          </p>
          <button className="primary" onClick={() => download(`kickback-${found.month}.csv`, "text/csv", csv(found.rows, TOKEN.name, TOKEN.decimals))}>
            <DownloadSimple /> Download CSV ledger
          </button>
          {found.slips.map((slip) => (
            <div className="row form" key={slip.worker}>
              <code>{short(slip.worker, 8, 6)}</code>
              <span>
                received {money(slip.received)} {TOKEN.name}
              </span>
              <button
                className="ghost"
                onClick={() =>
                  download(
                    `payslip-${found.month}-${slip.worker.slice(0, 8)}.pdf`,
                    "application/pdf",
                    pdf(payslipText(slip, TOKEN.name, network, TOKEN.decimals)),
                  )
                }
              >
                Payslip (PDF)
              </button>
            </div>
          ))}
        </>
      )}
    </section>
  );
}
