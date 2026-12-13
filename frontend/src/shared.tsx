// Pieces both screens use: reading streams, sending a transaction, history.
import { CheckCircle, CircleNotch, WarningCircle } from "@phosphor-icons/react";
import { type StreamEvent, type StreamRecord } from "kickback-off-chain";
import { useCallback, useEffect, useState } from "react";

import { deployment, indexer } from "./chain.js";
import { short, units } from "./format.js";
import { explorer, type Progress, reason, send } from "./tx.js";
import type { Connected } from "./useWallet.js";

export const TOKEN = deployment.token;
export const money = (amount: bigint) => units(amount, TOKEN.decimals);

/** The streams `find` returns, read again every half minute, and a clock. */
export function useStreams(find: () => Promise<StreamRecord[]>) {
  const [records, setRecords] = useState<StreamRecord[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());

  const load = useCallback(async () => {
    try {
      setRecords(await find());
      setLoadError(null);
    } catch (e) {
      setLoadError(reason(e));
    }
  }, [find]);

  useEffect(() => {
    void load();
    const clock = setInterval(() => setNow(Date.now()), 1000);
    const poll = setInterval(() => void load(), 30_000);
    return () => {
      clearInterval(clock);
      clearInterval(poll);
    };
  }, [load]);

  return { records, loadError, load, now };
}

type Status = { label: string; progress?: Progress; error?: string; done?: string };

export type Run = (label: string, parts: () => Promise<Parameters<typeof send>[1]>) => Promise<boolean>;

/** One transaction at a time: built, signed, sent, confirmed, then `after`. */
export function useRun(connected: Connected, after: () => Promise<void>) {
  const [status, setStatus] = useState<Status | null>(null);
  const busy = !!status && !status.error && !status.done;

  const run: Run = async (label, parts) => {
    setStatus({ label });
    try {
      const txHash = await send(connected.wallet, await parts(), (progress) =>
        setStatus({ label, progress }),
      );
      setStatus({ label, done: txHash });
      await after();
      return true;
    } catch (e) {
      setStatus({ label, error: reason(e) });
      return false;
    }
  };

  return { run, busy, banner: status && <Banner status={status} /> };
}

function Banner({ status }: { status: Status }) {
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
    <section className={`panel status toast ${status.error ? "bad" : status.done ? "good" : ""}`} role="status">
      {status.error ? (
        <WarningCircle weight="fill" />
      ) : status.done ? (
        <CheckCircle weight="fill" />
      ) : (
        <CircleNotch weight="bold" className="spin" />
      )}
      <div>
        <strong>{status.label}</strong>
        <span>{what}</span>
        {hash && (
          <a href={explorer(hash)} target="_blank" rel="noreferrer">
            View {short(hash, 8, 6)}
          </a>
        )}
      </div>
    </section>
  );
}

export const Tile = ({ name, value, highlight }: { name: string; value: string; highlight?: boolean }) => (
  <div className={highlight ? "highlight" : ""}>
    <dt>{name}</dt>
    <dd>{value}</dd>
  </div>
);

/** What has happened to one stream, read when first shown. */
export function History({ name }: { name: string }) {
  const [events, setEvents] = useState<StreamEvent[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    indexer
      .history(name)
      .then((found) => live && setEvents(found))
      .catch((e) => live && setError(reason(e)));
    return () => {
      live = false;
    };
  }, [name]);

  if (error) return <p className="error">{error}</p>;
  return (
    <ul className="history">
      {events === null && <li className="muted">Reading history…</li>}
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
  );
}
