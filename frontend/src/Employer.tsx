import { deserializeAddress } from "@meshsdk/core";
import { type StreamEvent, stream, type StreamRecord } from "kickback-off-chain";
import { useCallback, useEffect, useState } from "react";

import { addressFor, remember } from "./addressBook.js";
import { deployment, indexer, pool, vault } from "./chain.js";
import { short, units } from "./format.js";
import {
  checkRows,
  DAY,
  DEMO_DAY,
  earnedPercent,
  parseAmount,
  parseBatch,
  type Row,
  summarize,
  workerKeyHash,
} from "./payroll.js";
import { explorer, type Progress, reason, send } from "./tx.js";
import type { Connected } from "./useWallet.js";

const TOKEN = deployment.token;
const money = (amount: bigint) => units(amount, TOKEN.decimals);
/** How long a top-up stays valid. */
const VALID_FOR = 10 * 60_000;
/** A cancel pays what is earned at its expiry, so it expires soon after signing. */
const CANCEL_WINDOW = 3 * 60_000;
/** Unstake requests are valid from five minutes before their expiry: this starts them a minute ago. */
const UNSTAKE_WINDOW = 4 * 60_000;

type Run = (label: string, parts: () => Promise<Parameters<typeof send>[1]>) => Promise<boolean>;

export function Employer({ connected }: { connected: Connected }) {
  const [records, setRecords] = useState<StreamRecord[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [status, setStatus] = useState<{ label: string; progress?: Progress; error?: string; done?: string } | null>(null);
  const [now, setNow] = useState(Date.now());
  const busy = !!status && !status.error && !status.done;

  const load = useCallback(async () => {
    try {
      setRecords(await indexer.streams({ employer: connected.keyHash }));
      setLoadError(null);
    } catch (e) {
      setLoadError(reason(e));
    }
  }, [connected.keyHash]);

  useEffect(() => {
    void load();
    const clock = setInterval(() => setNow(Date.now()), 1000);
    const poll = setInterval(() => void load(), 30_000);
    return () => {
      clearInterval(clock);
      clearInterval(poll);
    };
  }, [load]);

  const run: Run = async (label, parts) => {
    setStatus({ label });
    try {
      const txHash = await send(connected.wallet, await parts(), (progress) =>
        setStatus({ label, progress }),
      );
      setStatus({ label, done: txHash });
      await load();
      return true;
    } catch (e) {
      setStatus({ label, error: reason(e) });
      return false;
    }
  };

  const summary = records && summarize(records, now);

  return (
    <>
      {status && <Status status={status} />}
      {summary && (
        <section className="panel tiles">
          <Tile name="Streams" value={String(summary.streams)} />
          <Tile name="Locked" value={money(summary.locked)} />
          <Tile name="Claimed" value={money(summary.claimed)} />
          <Tile name="Ready to claim" value={money(summary.claimable)} />
          <Tile name="Advanced" value={money(summary.advanced)} />
        </section>
      )}

      <NewStreams connected={connected} run={run} busy={busy} />

      <section className="panel">
        <div className="row">
          <h2>Your streams</h2>
          <button className="ghost" onClick={() => void load()}>
            Refresh
          </button>
        </div>
        {loadError && <p className="error">Could not read the chain: {loadError}</p>}
        {records === null && !loadError && <p className="muted">Reading streams…</p>}
        {records?.length === 0 && <p className="muted">No streams yet. Create one above.</p>}
        {records?.map((r) => (
          <StreamCard key={r.name} record={r} connected={connected} run={run} busy={busy} now={now} />
        ))}
      </section>
    </>
  );
}

const Tile = ({ name, value }: { name: string; value: string }) => (
  <div>
    <label>{name}</label>
    <strong>{value}</strong>
  </div>
);

function Status({ status }: { status: { label: string; progress?: Progress; error?: string; done?: string } }) {
  const hash = status.done ?? status.progress?.txHash;
  const what = status.error
    ? status.error
    : status.done
      ? "Confirmed."
      : status.progress?.step === "signing"
        ? "Sign in your wallet…"
        : status.progress?.step === "waiting"
          ? "Sent. Waiting for a block…"
          : "Building the transaction…";
  return (
    <section className={`panel status ${status.error ? "bad" : status.done ? "good" : ""}`} role="status">
      <strong>{status.label}</strong>
      <span>{what}</span>
      {hash && (
        <a href={explorer(hash)} target="_blank" rel="noreferrer">
          {short(hash, 8, 6)}
        </a>
      )}
    </section>
  );
}

function NewStreams({ connected, run, busy }: { connected: Connected; run: Run; busy: boolean }) {
  const [rows, setRows] = useState<Row[]>([{ address: "", amount: "" }]);
  const [days, setDays] = useState("30");
  const [demo, setDemo] = useState(false);
  const [paste, setPaste] = useState("");
  const [error, setError] = useState<string | null>(null);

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
      <h2>Pay someone</h2>
      {rows.map((r, i) => (
        <div className="row form" key={i}>
          <input
            aria-label={`Worker ${i + 1} address`}
            placeholder="Worker's address (addr_test1…)"
            value={r.address}
            onChange={(e) => edit(i, "address", e.target.value)}
            className="grow"
          />
          <input
            aria-label={`Worker ${i + 1} salary`}
            placeholder={`Salary in ${TOKEN.name}`}
            value={r.amount}
            inputMode="decimal"
            onChange={(e) => edit(i, "amount", e.target.value)}
          />
          {rows.length > 1 && (
            <button className="ghost" aria-label={`Remove worker ${i + 1}`} onClick={() => setRows(rows.filter((_, j) => j !== i))}>
              ✕
            </button>
          )}
        </div>
      ))}
      <div className="row form">
        <button className="ghost" disabled={rows.length >= stream.MAX_BATCH} onClick={() => setRows([...rows, { address: "", amount: "" }])}>
          + Add a worker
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
      <button className="primary" disabled={busy} onClick={() => void create()}>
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
  const [events, setEvents] = useState<StreamEvent[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const ended = now >= d.endTime;
  const parked = d.yieldPrincipal > 0n;
  const percent = earnedPercent(record, now);
  const ownPool = d.pool === stream.poolScriptHash(pool);

  const show = async (panel: "top-up" | "cancel" | "history") => {
    setError(null);
    setOpen(open === panel ? null : panel);
    if (panel === "history" && open !== "history") {
      setEvents(null);
      try {
        setEvents(await indexer.history(record.name));
      } catch (e) {
        setError(reason(e));
      }
    }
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
      <div className="row">
        <code title={d.worker}>{addressFor(d.worker) ? short(addressFor(d.worker)!, 14, 6) : `key ${short(d.worker, 8, 6)}`}</code>
        <strong>
          {money(stream.total(d))} {TOKEN.name}
        </strong>
        {d.topUp > 0n && <span className="badge">+{money(d.topUp)} added</span>}
        <span className="badge">every {d.intervalDays === 1 ? "day" : `${d.intervalDays} days`}</span>
        {d.dayLength !== DAY && <span className="badge">demo speed</span>}
        {d.advance && <span className="badge warn">advance {money(d.advance.amount)}</span>}
        {parked && <span className="badge warn">{money(d.yieldPrincipal)} in vault</span>}
        {ended && <span className="badge">period over</span>}
      </div>
      <div className="bar" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
        <span style={{ width: `${percent}%` }} />
      </div>
      <div className="row muted small-print">
        <span>{percent}% earned</span>
        <span>{money(d.claimed)} claimed</span>
        <span>ends {new Date(d.endTime).toLocaleString()}</span>
      </div>
      <div className="row">
        <button className="ghost" disabled={busy || ended} onClick={() => void show("top-up")}>
          Top up
        </button>
        <button className="ghost" disabled={busy || parked || (!!d.advance && !ownPool)} onClick={() => void show("cancel")}>
          Cancel stream
        </button>
        <button className="ghost" onClick={() => void show("history")}>
          History
        </button>
      </div>
      {parked && <Parked record={record} connected={connected} run={run} busy={busy} now={now} />}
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
      {open === "history" && (
        <ul className="history">
          {events === null && !error && <li className="muted">Reading history…</li>}
          {events?.map((e) => (
            <li key={e.txHash}>
              <span>{e.kind}</span>
              <span>{e.amount !== undefined && money(e.amount)}</span>
              <span className="muted">{new Date(e.time).toLocaleString()}</span>
              <a href={explorer(e.txHash)} target="_blank" rel="noreferrer">
                {short(e.txHash, 8, 4)}
              </a>
            </li>
          ))}
        </ul>
      )}
      {error && <p className="error">{error}</p>}
    </article>
  );
}

/** The chain's clock trails ours by up to this much. */
const SETTLE = 60_000;

/** Pay the worker parked in the vault. The stream cannot be cancelled until it is back. */
function Parked(p: { record: StreamRecord; connected: Connected; run: Run; busy: boolean; now: number }) {
  const { record, connected, run, busy, now } = p;
  const d = record.datum;
  const official = d.vault === stream.vaultScriptHash(vault);
  const position = async () => {
    const found = (await indexer.positions(d.vault)).find((x) => x.name === record.name);
    if (!found) throw new Error("The vault position was not found yet. Try again shortly.");
    return found;
  };
  const [readyAt, setReadyAt] = useState<number | null | undefined>(undefined);

  useEffect(() => {
    if (official) {
      position()
        .then((x) => setReadyAt(x.position.readyAt))
        .catch(() => setReadyAt(undefined));
    }
    // The stream UTxO changes whenever its position does.
  }, [record.utxo.input.txHash]);

  if (!official) return <p className="error">This stream names a vault this app does not know.</p>;
  if (readyAt === undefined) return <p className="muted small-print">Reading the vault position…</p>;

  if (readyAt === null) {
    return (
      <div className="row">
        <span className="muted small-print">To cancel, first bring the parked pay back (7-day cooldown).</span>
        <button
          className="ghost"
          disabled={busy}
          onClick={async () => {
            const ok = await run("Asking the vault to unstake", async () =>
              stream.requestUnstakeParts({
                positionUtxo: (await position()).utxo,
                vault,
                signer: connected.keyHash,
                until: Date.now() + UNSTAKE_WINDOW,
              }),
            );
            if (ok) {
              // A position not yet visible is read again on the next refresh.
              setReadyAt(await position().then((x) => x.position.readyAt).catch(() => undefined));
            }
          }}
        >
          Start the cooldown
        </button>
      </div>
    );
  }
  return (
    <div className="row">
      <span className="muted small-print">Cooldown ends {new Date(readyAt).toLocaleString()}.</span>
      <button
        className="ghost"
        disabled={busy || now < readyAt + SETTLE}
        onClick={() =>
          void run("Bringing parked pay back", async () => {
            const workerAddress = addressFor(d.worker);
            if (!workerAddress) throw new Error("This browser does not know the worker's address; the worker can bring the pay back.");
            return stream.returnYieldParts({
              utxo: record.utxo,
              positionUtxo: (await position()).utxo,
              vault,
              // A minute back for the chain's clock, but never before the cooldown ends.
              from: Math.max(Date.now() - 60_000, Math.ceil(readyAt / 1000) * 1000),
              signer: connected.keyHash,
              workerAddress,
              feeAddress: deployment.deployer.address,
            });
          })
        }
      >
        Bring it back
      </button>
    </div>
  );
}
