import { deserializeAddress, pubKeyAddress, scriptAddress, serializeAddressObj } from "@meshsdk/core";
import { stream, type StreamRecord } from "kickback-off-chain";
import { useCallback, useState } from "react";

import { Advance } from "./Advance.js";
import { indexer, pool, vault } from "./chain.js";
import { DAY, earnedPercent } from "./payroll.js";
import { Export } from "./Export.js";
import { History, money, type Run, Tile, TOKEN, useRun, useStreams } from "./shared.js";
import type { Connected } from "./useWallet.js";
import { Parked, YieldOptIn } from "./Yield.js";
import {
  claimFrom,
  claimNow,
  countdown,
  type Interval,
  INTERVALS,
  intervalWindow,
  nextClaimAt,
} from "./claims.js";

/**
 * Where a closing claim returns the deposit: the employer's key, with the
 * staking key the stream was opened under so their wallet shows the funds.
 */
function employerAddress({ datum, utxo }: StreamRecord): string {
  if (datum.employer.kind === "script") {
    return serializeAddressObj(scriptAddress(datum.employer.hash), 0);
  }
  const stake = deserializeAddress(utxo.output.address).stakeCredentialHash;
  return serializeAddressObj(pubKeyAddress(datum.employer.hash, stake || undefined), 0);
}

export function Worker({ connected }: { connected: Connected }) {
  const find = useCallback(() => indexer.streams({ worker: connected.keyHash }), [connected.keyHash]);
  const { records, loadError, load, now } = useStreams(find);
  const { run, busy, banner } = useRun(connected, load);

  const totals = (records ?? []).reduce(
    (sum, r) => {
      const claim = claimNow(r, now);
      return {
        earned: sum.earned + stream.accrued(r.datum, now) - r.datum.claimed,
        ready: sum.ready + (claim.blocked ? 0n : claim.amount - claim.repays),
        claimed: sum.claimed + r.datum.claimed,
      };
    },
    { earned: 0n, ready: 0n, claimed: 0n },
  );

  return (
    <>
      {banner}
      {!!records?.length && (
        <section className="panel tiles">
          <Tile name="Earned, not yet claimed" value={money(totals.earned > 0n ? totals.earned : 0n)} />
          <Tile name="Ready to claim" value={money(totals.ready)} />
          <Tile name="Claimed" value={money(totals.claimed)} />
        </section>
      )}
      <section className="panel">
        <div className="row">
          <h2>Your pay</h2>
          <button className="ghost" onClick={() => void load()}>
            Refresh
          </button>
        </div>
        {loadError && <p className="error">Could not read the chain: {loadError}</p>}
        {records === null && !loadError && <p className="muted">Reading streams…</p>}
        {records?.length === 0 && (
          <p className="muted">
            No streams are paying this wallet. Send your employer the address above.
          </p>
        )}
        {records?.map((r) => (
          <PayCard key={r.name} record={r} connected={connected} run={run} busy={busy} now={now} />
        ))}
        {!!records?.length && !connected.balance.get("lovelace") && (
          <p className="error">Claiming needs a little test ada for the fee.</p>
        )}
      </section>
      <Export filter={{ worker: connected.keyHash }} />
    </>
  );
}

function PayCard(p: { record: StreamRecord; connected: Connected; run: Run; busy: boolean; now: number }) {
  const { record, connected, run, busy, now } = p;
  const d = record.datum;
  const [showHistory, setShowHistory] = useState(false);
  const [showAdvance, setShowAdvance] = useState(false);
  const [showYield, setShowYield] = useState(false);
  const claim = claimNow(record, now);
  const next = nextClaimAt(d, now);
  const choice = intervalWindow(d, now);
  const percent = earnedPercent(record, now);
  const ownPool = d.pool === stream.poolScriptHash(pool);
  const receives = claim.amount - claim.repays;
  const canEarn = d.intervalDays >= 7 && d.yieldPrincipal === 0n && d.vault === stream.vaultScriptHash(vault);

  const send = () =>
    void run("Claiming your pay", async () => {
      // Worked out again at the moment of building.
      const built = Date.now();
      return stream.claimParts({
        utxo: record.utxo,
        amount: claimNow(record, built).amount,
        from: claimFrom(built),
        employerAddress: employerAddress(record),
        poolAddress: d.advance ? stream.poolAddress(pool, 0) : undefined,
      });
    });

  const choose = (days: Interval) =>
    void run(`Switching to ${label(days)} unlocks`, async () => {
      const window = intervalWindow(d, Date.now());
      if (!window.open) throw new Error(window.why);
      return stream.setIntervalParts({ utxo: record.utxo, intervalDays: days, until: window.until });
    });

  return (
    <article className="stream">
      <div className="ticker">
        <strong>{money(stream.accrued(d, now))}</strong>
        <span className="muted">
          {" "}
          of {money(stream.total(d))} {TOKEN.name} earned
        </span>
      </div>
      <div className="bar" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
        <span style={{ width: `${percent}%` }} />
      </div>
      <div className="row muted small-print">
        <span>{money(d.claimed)} claimed</span>
        <span>unlocks {label(d.intervalDays)}</span>
        <span>ends {new Date(d.endTime).toLocaleString()}</span>
        {d.dayLength !== DAY && <span className="badge">demo speed: 1 day = 1 minute</span>}
        {d.topUp > 0n && <span className="badge">+{money(d.topUp)} added</span>}
      </div>

      <div className="row claim">
        <button className="primary" disabled={busy || !!claim.blocked || (claim.repays > 0n && !ownPool)} onClick={send}>
          {claim.blocked
            ? "Nothing to claim yet"
            : receives === 0n
              ? "Repay the advance"
              : `Claim ${money(receives)} ${TOKEN.name}`}
        </button>
        <span>
          {next === null
            ? "Everything has unlocked."
            : now >= next
              ? "Unlocking…"
              : <>Next unlock in <strong>{countdown(next - now)}</strong></>}
        </span>
      </div>
      {claim.blocked === "advance" && (
        <p className="muted small-print">The next unlocked amount repays your advance first.</p>
      )}
      {d.advance && (
        <p className="small-print repayment">
          {claim.blocked ? "Your next claim" : "This claim"} repays {money(d.advance.amount)} advance +{" "}
          {money(d.advance.fee)} fee
          {!claim.blocked && (
            <>
              : {money(claim.amount)} unlocked − {money(claim.repays)} = <strong>{money(receives)} to you</strong>
            </>
          )}
          .
        </p>
      )}
      {d.yieldPrincipal > 0n && (
        <Parked record={record} connected={connected} workerAddress={connected.address} run={run} busy={busy} now={now} />
      )}
      {claim.closes && !claim.blocked && (
        <p className="muted small-print">This is the last claim: it closes the stream.</p>
      )}

      <div className="row">
        <span className="small-print">Unlock every</span>
        {INTERVALS.map((days) => (
          <button
            key={days}
            className={days === d.intervalDays ? "choice on" : "choice"}
            aria-pressed={days === d.intervalDays}
            disabled={busy || !choice.open || days === d.intervalDays || (days < 7 && d.yieldPrincipal > 0n)}
            onClick={() => choose(days)}
          >
            {days === 1 ? "day" : `${days} days`}
          </button>
        ))}
        <span className="muted small-print">
          {choice.open
            ? `Can be changed for another ${countdown(stream.intervalDeadline(d) - now)}.`
            : choice.why}
        </span>
      </div>

      <div className="row">
        {!d.advance && ownPool && (
          <button className="ghost" aria-expanded={showAdvance} onClick={() => setShowAdvance(!showAdvance)}>
            Get an advance
          </button>
        )}
        {canEarn && (
          <button className="ghost" aria-expanded={showYield} onClick={() => setShowYield(!showYield)}>
            Earn yield
          </button>
        )}
        <button className="ghost" onClick={() => setShowHistory(!showHistory)}>
          History
        </button>
      </div>
      {showAdvance && !d.advance && <Advance record={record} run={run} busy={busy} now={now} />}
      {showYield && canEarn && <YieldOptIn record={record} run={run} busy={busy} now={now} />}
      {showHistory && <History key={record.utxo.input.txHash} name={record.name} />}
    </article>
  );
}

const label = (days: number) => (days === 1 ? "daily" : `${days}-day`);
