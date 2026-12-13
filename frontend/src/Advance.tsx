// Borrowing against pay already earned toward the next unlock.
import { stream, type StreamRecord } from "kickback-off-chain";
import { useEffect, useState } from "react";

import { pool, provider } from "./chain.js";
import { advanceQuote, claimFrom, countdown, nextClaimAt } from "./claims.js";
import { parseAmount } from "./payroll.js";
import { money, type Run, TOKEN } from "./shared.js";
import { reason } from "./tx.js";

/** The pool UTxO that can lend the most. A loan is drawn from one UTxO. */
async function richest() {
  const unit = pool.payPolicy + pool.payName;
  const held = (u: { output: { amount: { unit: string; quantity: string }[] } }) =>
    BigInt(u.output.amount.find((a) => a.unit === unit)?.quantity ?? 0);
  const utxos = (await provider.fetchAddressUTxOs(stream.poolAddress(pool, 0))).filter(
    (u) => !u.output.plutusData && !u.output.dataHash && !u.output.scriptRef,
  );
  const best = utxos.sort((a, b) => (held(a) > held(b) ? -1 : 1))[0];
  return { utxo: best, pooled: best ? held(best) : 0n };
}

export function Advance({ record, run, busy, now }: { record: StreamRecord; run: Run; busy: boolean; now: number }) {
  const [pooled, setPooled] = useState<bigint | null>(null);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const d = record.datum;

  useEffect(() => {
    let live = true;
    richest()
      .then((found) => live && setPooled(found.pooled))
      .catch((e) => live && setError(reason(e)));
    return () => {
      live = false;
    };
  }, [record.utxo.input.txHash]);

  if (pooled === null) {
    return <p className={error ? "error" : "muted small-print"}>{error ?? "Reading the advance pool…"}</p>;
  }
  const quote = advanceQuote(record, now, pooled);
  const amount = parseAmount(text, TOKEN.decimals);
  const fee = amount === null ? 0n : stream.advanceFee(amount);
  const next = nextClaimAt(d, now);

  const take = async () => {
    if (amount === null) return setError("Enter an amount above zero.");
    if (amount > quote.cap) return setError(`The most you can take now is ${money(quote.cap)}.`);
    setError(null);
    await run("Taking an advance", async () => {
      const { utxo, pooled } = await richest();
      // The cap is worked out again: an unlock may have landed since the quote.
      const built = Date.now();
      const { cap, why } = advanceQuote(record, built, pooled);
      if (!utxo || amount > cap) throw new Error(why ?? `The most you can take now is ${money(cap)}.`);
      return stream.takeAdvanceParts({
        utxo: record.utxo,
        amount,
        from: claimFrom(built),
        poolUtxo: utxo,
        pool,
      });
    });
  };

  if (quote.cap === 0n) return <p className="muted small-print">{quote.why}</p>;
  return (
    <div className="drawer">
      <div className="row">
        <input
          aria-label="Advance amount"
          placeholder={`Amount in ${TOKEN.name}`}
          value={text}
          inputMode="decimal"
          onChange={(e) => setText(e.target.value)}
        />
        <button className="ghost" onClick={() => setText(money(quote.cap))}>
          Max {money(quote.cap)}
        </button>
        <button className="primary" disabled={busy || amount === null || amount > quote.cap} onClick={() => void take()}>
          Take advance
        </button>
      </div>
      {amount !== null && amount <= quote.cap && (
        <dl className="quote">
          <dt>You receive now</dt>
          <dd>{money(amount)}</dd>
          <dt>Fee (2%)</dt>
          <dd>{money(fee)}</dd>
          <dt>Comes out of your next claim</dt>
          <dd>{money(amount + fee)}</dd>
        </dl>
      )}
      <p className="muted small-print">
        The limit is what you have earned toward the next unlock, less the fee
        {next !== null && next > now && <> (unlocks in {countdown(next - now)})</>}.
      </p>
      {error && <p className="error">{error}</p>}
    </div>
  );
}
