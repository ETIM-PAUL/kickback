// The mock yield vault: opting in behind a risk screen, and bringing pay back.
import { stream, type StreamRecord } from "kickback-off-chain";
import { useEffect, useState } from "react";

import { deployment, indexer, vault } from "./chain.js";
import { countdown, YIELD_WINDOW, yieldQuote } from "./claims.js";
import { parseAmount } from "./payroll.js";
import { money, type Run, TOKEN } from "./shared.js";
import { reason } from "./tx.js";
import type { Connected } from "./useWallet.js";

/** Unstake requests are valid from five minutes before their expiry: this starts them a minute ago. */
const UNSTAKE_WINDOW = 4 * 60_000;
/** The chain's clock trails ours by up to this much. */
const SETTLE = 60_000;

const RISKS = [
  "sUSDrf is a junior tranche: it absorbs losses first.",
  "The yield can fall to zero.",
  "I can lose part or all of the pay I put in.",
  "Getting it back takes 7 days.",
  "Any rate I have seen is not a promise.",
];

export function YieldOptIn({ record, run, busy, now }: { record: StreamRecord; run: Run; busy: boolean; now: number }) {
  const [ticked, setTicked] = useState<boolean[]>(RISKS.map(() => false));
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const quote = yieldQuote(record, now);
  const amount = parseAmount(text, TOKEN.decimals);
  const accepted = ticked.every(Boolean);

  const optIn = async () => {
    if (amount === null) return setError("Enter an amount above zero.");
    if (amount > quote.max) return setError(`The most you can put in now is ${money(quote.max)}.`);
    setError(null);
    await run("Putting pay in the yield vault", async () => {
      // The limit falls as pay is earned: work it out again.
      const built = Date.now();
      const { max, why } = yieldQuote(record, built);
      if (amount > max) throw new Error(why ?? `The most you can put in now is ${money(max)}.`);
      return stream.optInYieldParts({
        utxo: record.utxo,
        amount,
        until: built + YIELD_WINDOW,
        vault,
        networkId: 0,
      });
    });
  };

  if (quote.max === 0n) return <p className="muted small-print">{quote.why}</p>;
  return (
    <div className="drawer risk">
      <p>
        <strong>Read and tick each point.</strong> This preprod vault is a <strong>mock</strong> that
        stands in for RealFi's sUSDrf. It pays no real yield.
      </p>
      {RISKS.map((risk, i) => (
        <label className="inline tick" key={risk}>
          <input
            type="checkbox"
            checked={ticked[i]}
            onChange={(e) => setTicked(ticked.map((t, j) => (j === i ? e.target.checked : t)))}
          />
          {risk}
        </label>
      ))}
      <div className="row">
        <input
          aria-label="Amount for yield"
          placeholder={`Amount in ${TOKEN.name}`}
          value={text}
          inputMode="decimal"
          onChange={(e) => setText(e.target.value)}
        />
        <button className="ghost" onClick={() => setText(money(quote.max))}>
          Max {money(quote.max)}
        </button>
        <button className="primary" disabled={busy || !accepted || amount === null || amount > quote.max} onClick={() => void optIn()}>
          I accept: put it in
        </button>
      </div>
      <p className="muted small-print">
        Only pay that is not due in the next 7 days can go in, so claims stay on time. You keep 90% of
        any yield and Kickback 10%. You also lock 3 test ada, returned with the pay.
      </p>
      {error && <p className="error">{error}</p>}
    </div>
  );
}

/**
 * Pay parked in the vault, for either side of the stream. The stream cannot be
 * cancelled until it is back.
 */
export function Parked(p: {
  record: StreamRecord;
  connected: Connected;
  /** Where a release pays the worker. */
  workerAddress: string | undefined;
  run: Run;
  busy: boolean;
  now: number;
}) {
  const { record, connected, run, busy, now } = p;
  const d = record.datum;
  const official = d.vault === stream.vaultScriptHash(vault);
  const [found, setFound] = useState<{ readyAt: number | null; earned: bigint } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const position = async () => {
    const at = (await indexer.positions(d.vault)).find((x) => x.name === record.name);
    if (!at) throw new Error("The vault position was not found yet. Try again shortly.");
    return at;
  };
  const read = async () => {
    try {
      const at = await position();
      const unit = d.payPolicy + d.payName;
      const held = BigInt(at.utxo.output.amount.find((a) => a.unit === unit)?.quantity ?? 0);
      setFound({ readyAt: at.position.readyAt, earned: held - at.position.principal });
      setError(null);
    } catch (e) {
      setError(reason(e));
    }
  };

  useEffect(() => {
    if (official) void read();
    // Read again with each refresh until the position shows.
  }, [record.utxo.input.txHash, found ? 0 : now - (now % 30_000)]);

  if (!official) return <p className="error">This stream names a vault this app does not know.</p>;
  if (!found) return <p className="muted small-print">{error ?? "Reading the vault position…"}</p>;
  const { readyAt, earned } = found;

  const request = async () => {
    const ok = await run("Asking the vault to unstake", async () =>
      stream.requestUnstakeParts({
        positionUtxo: (await position()).utxo,
        vault,
        signer: connected.keyHash,
        until: Date.now() + UNSTAKE_WINDOW,
      }),
    );
    if (ok) await read();
  };

  const bringBack = (readyAt: number) =>
    run("Bringing parked pay back", async () => {
      if (!p.workerAddress) {
        throw new Error("This browser does not know the worker's address; the worker can bring the pay back.");
      }
      return stream.returnYieldParts({
        utxo: record.utxo,
        positionUtxo: (await position()).utxo,
        vault,
        // A minute back for the chain's clock, but never before the cooldown ends.
        from: Math.max(Date.now() - SETTLE, Math.ceil(readyAt / 1000) * 1000),
        signer: connected.keyHash,
        workerAddress: p.workerAddress,
        feeAddress: deployment.deployer.address,
      });
    });

  return (
    <div className="row parked">
      <span className="small-print">
        <strong>{money(d.yieldPrincipal)}</strong> {TOKEN.name} is in the yield vault (mock)
        {earned > 0n && `, with ${money(earned)} yield`}.
      </span>
      {readyAt === null ? (
        <button className="ghost" disabled={busy} onClick={() => void request()}>
          Start the 7-day cooldown
        </button>
      ) : (
        <>
          <span className="muted small-print">
            {now < readyAt + SETTLE ? `Ready in ${countdown(readyAt + SETTLE - now)}.` : "Ready."}
          </span>
          <button className="ghost" disabled={busy || now < readyAt + SETTLE} onClick={() => void bringBack(readyAt)}>
            Bring it back
          </button>
        </>
      )}
    </div>
  );
}
