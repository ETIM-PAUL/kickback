import { ArrowsClockwise, ClockCounterClockwise, Drop, PaperPlaneTilt, Plus, Stack, Waves, X } from "@phosphor-icons/react";
import { deserializeAddress } from "@meshsdk/core";
import { stream, type StreamRecord } from "kickback-off-chain";
import { useCallback, useEffect, useState } from "react";

import { addressFor, remember } from "./addressBook.js";
import { Assistant, type Batch } from "./Assistant.js";
import { indexer, pool, provider, vault } from "./chain.js";
import { faucetAddress, faucetParts } from "./faucet.js";
import { short, units } from "./format.js";
import { Export } from "./Export.js";
import { History, money, type Run, Tile, TOKEN, useRun, useStreams } from "./shared.js";
import {
  checkRows,
  DAY,
  DEMO_DAY,
  earnedPercent,
  unlockedPercent,
  parseAmount,
  parseBatch,
  type Row,
  summarize,
  workerKeyHash,
} from "./payroll.js";
import { reason } from "./tx.js";
import type { Connected } from "./useWallet.js";
import { Empty, Loading, PanelHead, Timeline } from "./ui.js";
import { Parked } from "./Yield.js";

/** How long a top-up stays valid. */
const VALID_FOR = 10 * 60_000;
/** A cancel pays what is earned at its expiry, so it expires soon after signing. */
const CANCEL_WINDOW = 3 * 60_000;

export function Employer({ connected }: { connected: Connected }) {
  const find = useCallback(() => indexer.streams({ employer: connected.keyHash }), [connected.keyHash]);
  const { records, loadError, load, now } = useStreams(find);
  const { run, busy, banner } = useRun(connected, load);
  const summary = records && summarize(records, now);
  const [batch, setBatch] = useState<Batch | null>(null);

  return (
    <>
      {banner}
      {summary && (
        <dl className="stats">
          <Tile name="Streams" value={String(summary.streams)} />
          <Tile name={`Locked, ${TOKEN.name}`} value={money(summary.locked)} highlight />
          <Tile name="Claimed" value={money(summary.claimed)} />
          <Tile name="Ready to claim" value={money(summary.claimable)} />
          <Tile name="Advanced" value={money(summary.advanced)} />
        </dl>
      )}

      <div className="columns">
        <div>
          <NewStreams connected={connected} run={run} busy={busy} batch={batch} />
          <section className="panel">
            <PanelHead icon={<Waves />} title="Your streams">
              <button className="ghost icon" aria-label="Refresh streams" title="Refresh" onClick={() => void load()}>
                <ArrowsClockwise />
              </button>
            </PanelHead>
            {loadError && <p className="error">Could not read the chain: {loadError}</p>}
            {records === null && !loadError && <Loading>Reading streams…</Loading>}
            {records?.length === 0 && (
              <Empty icon={<Stack weight="duotone" />}>No streams yet. Lock pay above and the first one appears here.</Empty>
            )}
            {records?.map((r) => (
              <StreamCard key={r.name} record={r} connected={connected} run={run} busy={busy} now={now} />
            ))}
          </section>
        </div>
        <div>
          <section className="panel">
            <PanelHead icon={<Drop />} title={`Need ${TOKEN.name}?`} />
            <p className="muted small-print">
              Take 1,000 mock {TOKEN.name} from the preprod faucet. You need a little test ada for the fee.
            </p>
            <button
              className="ghost"
              disabled={busy}
              onClick={() =>
                void run(`Getting mock ${TOKEN.name}`, async () =>
                  faucetParts(await provider.fetchAddressUTxOs(faucetAddress(0)), TOKEN.unit, 0),
                )
              }
            >
              Get 1,000 {TOKEN.name}
            </button>
          </section>
          <Assistant onDraft={setBatch} />
          <Export filter={{ employer: connected.keyHash }} />
        </div>
      </div>
    </>
  );
}

function NewStreams(p: { connected: Connected; run: Run; busy: boolean; batch: Batch | null }) {
  const { connected, run, busy, batch } = p;
  const [rows, setRows] = useState<Row[]>([{ address: "", amount: "" }]);
  const [days, setDays] = useState("30");
  const [demo, setDemo] = useState(false);
  const [paste, setPaste] = useState("");
  const [error, setError] = useState<string | null>(null);

  // A draft from the assistant fills the form; nothing is sent until it is signed.
  useEffect(() => {
    if (!batch) return;
    setRows(batch.rows);
    setDays(String(batch.days));
    setError(null);
  }, [batch]);

  const edit = (i: number, field: keyof Row, value: string) =>
    setRows(rows.map((r, j) => (j === i ? { ...r, [field]: value } : r)));

  const importPaste = () => {
    try {
      const found = parseBatch(paste);
      if (found.length) setRows(found);
      setPaste("");
      setError(null);
    } catch (e) {
      setError(reason(e));
    }
  };

  const create = async () => {
    setError(null);
    let checked;
    const length = Number(days);
    try {
      checked = checkRows(rows, TOKEN.decimals);
      if (!Number.isInteger(length) || length < 1 || length > 366) {
        throw new Error("The period is a whole number of days, 1 to 366.");
      }
      const sum = checked.reduce((a, r) => a + r.amount, 0n);
      const held = connected.balance.get(TOKEN.unit) ?? 0n;
      if (sum > held) throw new Error(`This needs ${money(sum)} ${TOKEN.name}; the wallet held ${money(held)} when it connected.`);
    } catch (e) {
      setError(reason(e));
      return;
    }
    const dayLength = demo ? DEMO_DAY : DAY;
    const label = checked.length === 1 ? "Creating a stream" : `Creating ${checked.length} streams`;
    const ok = await run(label, async () => {
      const utxos = await connected.wallet.getUtxos();
      // Spending this UTxO makes the new stream tokens' names unique.
      const seed = utxos[0];
      if (!seed) throw new Error("This wallet has no funds. Get test ada first.");
      const startTime = Math.floor(Date.now() / 1000) * 1000;
      return stream.openParts({
        seed,
        networkId: 0,
        stakeKeyHash: deserializeAddress(connected.address).stakeCredentialHash || undefined,
        streams: checked.map((r) => ({
          employer: { kind: "key", hash: connected.keyHash },
          worker: r.keyHash,
          payPolicy: TOKEN.policyId,
          payName: TOKEN.unit.slice(56),
          salary: r.amount,
          startTime,
          endTime: startTime + length * dayLength,
          dayLength,
          pool: stream.poolScriptHash(pool),
          vault: stream.vaultScriptHash(vault),
        })),
      });
    });
    if (ok) {
      remember(checked.map((r) => r.address));
      setRows([{ address: "", amount: "" }]);
    }
  };

  return (
    <section className="panel">
      <PanelHead icon={<PaperPlaneTilt />} title="Pay someone" />
      {rows.map((r, i) => (
        <div className="payee" key={i}>
          <input
            aria-label={`Worker ${i + 1} address`}
            placeholder="Worker's address (addr_test1…)"
            value={r.address}
            onChange={(e) => edit(i, "address", e.target.value)}
          />
          <input
            aria-label={`Worker ${i + 1} salary`}
            placeholder={`Salary in ${TOKEN.name}`}
            value={r.amount}
            inputMode="decimal"
            onChange={(e) => edit(i, "amount", e.target.value)}
          />
          {rows.length > 1 && (
            <button className="ghost icon" aria-label={`Remove worker ${i + 1}`} onClick={() => setRows(rows.filter((_, j) => j !== i))}>
              <X />
            </button>
          )}
        </div>
      ))}
      <div className="row form">
        <button className="ghost" disabled={rows.length >= stream.MAX_BATCH} onClick={() => setRows([...rows, { address: "", amount: "" }])}>
          <Plus /> Add a worker
        </button>
        <label className="inline">
          Period
          <input aria-label="Period in days" className="small" value={days} inputMode="numeric" onChange={(e) => setDays(e.target.value)} />
          days
        </label>
        <label className="inline" title="Each 'day' lasts one minute, to see unlocks without waiting">
          <input type="checkbox" checked={demo} onChange={(e) => setDemo(e.target.checked)} />
          Demo speed: 1 day = 1 minute
        </label>
      </div>
      <details>
        <summary>Paste a list</summary>
        <textarea aria-label="Batch list" rows={3} placeholder="address, amount (one worker per line)" value={paste} onChange={(e) => setPaste(e.target.value)} />
        <button className="ghost" onClick={importPaste}>
          Use this list
        </button>
      </details>
      {error && <p className="error">{error}</p>}
      <button className="primary submit" disabled={busy} onClick={() => void create()}>
        {rows.length > 1 ? `Lock pay for ${rows.length} workers` : "Lock pay and start the stream"}
      </button>
      <p className="muted small-print">
        Each stream also holds {units(stream.DEFAULT_DEPOSIT)} ada, returned to you when it closes.
      </p>
    </section>
  );
}

function StreamCard(p: { record: StreamRecord; connected: Connected; run: Run; busy: boolean; now: number }) {
  const { record, connected, run, busy, now } = p;
  const d = record.datum;
  const [open, setOpen] = useState<"top-up" | "cancel" | "history" | null>(null);
  const [amount, setAmount] = useState("");
  const [worker, setWorker] = useState(addressFor(d.worker) ?? "");
  const [error, setError] = useState<string | null>(null);

  const ended = now >= d.endTime;
  const parked = d.yieldPrincipal > 0n;
  const percent = earnedPercent(record, now);
  const ownPool = d.pool === stream.poolScriptHash(pool);

  const show = (panel: "top-up" | "cancel" | "history") => {
    setError(null);
    setOpen(open === panel ? null : panel);
  };

  const topUp = async () => {
    const value = parseAmount(amount, TOKEN.decimals);
    if (value === null) return setError("Enter an amount above zero.");
    setError(null);
    const ok = await run("Adding to a stream", async () =>
      stream.topUpParts({
        utxo: record.utxo,
        amount: value,
        until: Math.min(Date.now() + VALID_FOR, d.endTime - 1000),
      }),
    );
    if (ok) setOpen((now) => (now === "top-up" ? null : now));
  };

  const cancel = async () => {
    try {
      if (workerKeyHash(worker) !== d.worker) throw new Error("That address is not this stream's worker.");
    } catch (e) {
      return setError(reason(e));
    }
    setError(null);
    remember([worker.trim()]);
    await run("Cancelling a stream", async () =>
      stream.cancelParts({
        utxo: record.utxo,
        until: Date.now() + CANCEL_WINDOW,
        workerAddress: worker.trim(),
        poolAddress: d.advance ? stream.poolAddress(pool, 0) : undefined,
      }),
    );
  };

  return (
    <article className="stream">
      <div className="stream-title">
        <strong>
          {money(stream.total(d))} {TOKEN.name}
        </strong>
        <code title={d.worker}>{addressFor(d.worker) ? short(addressFor(d.worker)!, 14, 6) : `key ${short(d.worker, 8, 6)}`}</code>
      </div>
      <div className="badges">
        {d.topUp > 0n && <span className="badge">+{money(d.topUp)} added</span>}
        <span className="badge">every {d.intervalDays === 1 ? "day" : `${d.intervalDays} days`}</span>
        {d.dayLength !== DAY && <span className="badge">demo speed</span>}
        {d.advance && <span className="badge warn">advance {money(d.advance.amount)}</span>}
        {parked && <span className="badge warn">{money(d.yieldPrincipal)} in vault</span>}
        {ended && <span className="badge">period over</span>}
      </div>
      <Timeline
        earned={percent}
        unlocked={unlockedPercent(record, now)}
        steps={Math.ceil((d.endTime - d.startTime) / (d.intervalDays * d.dayLength))}
      />
      <div className="meta">
        <span>{percent}% earned</span>
        <span>{money(d.claimed)} claimed</span>
        <span>ends {new Date(d.endTime).toLocaleString()}</span>
      </div>
      <div className="actions">
        <button className="ghost" disabled={busy || ended} onClick={() => show("top-up")}>
          Top up
        </button>
        <button className="ghost" disabled={busy || parked || (!!d.advance && !ownPool)} onClick={() => show("cancel")}>
          Cancel stream
        </button>
        <button className="ghost" onClick={() => show("history")}>
          <ClockCounterClockwise /> History
        </button>
      </div>
      {parked && (
        <Parked record={record} connected={connected} workerAddress={addressFor(d.worker)} run={run} busy={busy} now={now} />
      )}
      {open === "top-up" && (
        <div className="row form">
          <input aria-label="Amount to add" placeholder={`Add ${TOKEN.name}`} value={amount} inputMode="decimal" onChange={(e) => setAmount(e.target.value)} />
          <button className="primary" disabled={busy} onClick={() => void topUp()}>
            Add to this period
          </button>
          <span className="muted small-print">The end date stays; each unlock grows.</span>
        </div>
      )}
      {open === "cancel" && (
        <div className="form">
          <p>
            The worker gets everything earned by the time the transaction expires (in 3 minutes):{" "}
            <strong>{money(stream.cancelPayout(d, now + CANCEL_WINDOW))}</strong> {TOKEN.name}
            {d.advance && " after repaying the advance"}. The rest returns to you.
          </p>
          <div className="row">
            <input aria-label="Worker's address" className="grow" placeholder="Worker's address" value={worker} onChange={(e) => setWorker(e.target.value)} />
            <button className="danger" disabled={busy} onClick={() => void cancel()}>
              Cancel and pay out
            </button>
          </div>
        </div>
      )}
      {open === "history" && <History name={record.name} />}
      {error && <p className="error">{error}</p>}
    </article>
  );
}
