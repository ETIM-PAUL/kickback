// DAO and grant mode: an m-of-n treasury is the employer. One member builds a
// transaction and signs; the others paste it, check what it does and sign; the
// last signature lets anyone of them send it.
import { ArrowsClockwise, Bank, ClockCounterClockwise, HandHeart, PenNib, Signature, Stack, UsersThree } from "@phosphor-icons/react";
import { deserializeAddress, type PartEntry, serializeRewardAddress, TxBuilder, output } from "@meshsdk/core";
import { stream, type StreamRecord, treasury as dao } from "kickback-off-chain";
import { useCallback, useEffect, useState } from "react";

import { indexer, network, pool, provider, vault } from "./chain.js";
import { decodeProposal, encodeProposal, parseMembers, type Proposal, type Review, review, type Treasury } from "./dao.js";
import { short, units } from "./format.js";
import { DAY, DEMO_DAY, earnedPercent, parseAmount, unlockedPercent, workerKeyHash } from "./payroll.js";
import { CopyButton, Empty, Loading, PanelHead, Timeline } from "./ui.js";
import { Export } from "./Export.js";
import { History, money, TOKEN, useRun, useStreams } from "./shared.js";
import { explorer, reason } from "./tx.js";
import type { Connected } from "./useWallet.js";

const SAVED = "kickback.treasury";
/** Time for members to collect signatures before a top-up or cancel expires. */
const TOP_UP_WINDOW = 30 * 60_000;
const CANCEL_WINDOW = 10 * 60_000;
const ada = (lovelace: bigint) => units(lovelace, 6);

const saved = (): Treasury | null => {
  try {
    return JSON.parse(localStorage.getItem(SAVED) ?? "null") as Treasury | null;
  } catch {
    return null;
  }
};

const approval = (treasury: Treasury, signers: string[]): dao.Approval => ({
  treasury,
  signers,
  networkId: 0,
});

/** Parts to a transaction the chosen members can sign. */
type Propose = (title: string, parts: (signers: string[]) => Promise<PartEntry[]>) => Promise<void>;

export function TreasuryScreen({ connected }: { connected: Connected }) {
  const [treasury, setTreasury] = useState<Treasury | null>(saved);
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [building, setBuilding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [signers, setSigners] = useState<string[]>([]);

  const keep = (t: Treasury | null) => {
    setTreasury(t);
    setSigners([]);
    if (t) localStorage.setItem(SAVED, JSON.stringify(t));
    else localStorage.removeItem(SAVED);
  };

  const isMember = !!treasury?.members.includes(connected.keyHash);
  // The proposer always signs; they choose who else will.
  const chosen = [connected.keyHash, ...signers.filter((s) => s !== connected.keyHash)];

  const propose: Propose = async (title, parts) => {
    if (!treasury) return;
    setError(null);
    if (chosen.length !== treasury.required) {
      return setError(`Tick ${treasury.required - 1} other member(s) who will sign.`);
    }
    setBuilding(true);
    try {
      const builder = new TxBuilder({ network: network as "preprod", provider });
      const built = await builder.build(await parts(chosen), { payer: connected.wallet });
      const signed = await connected.wallet.signTx(built.tx, true);
      setProposal({ treasury, title, tx: signed });
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (e) {
      setError(reason(e));
    } finally {
      setBuilding(false);
    }
  };

  return (
    <>
      <Pending connected={connected} proposal={proposal} setProposal={setProposal} treasury={treasury} adopt={keep} />
      {!treasury ? (
        <Setup connected={connected} create={keep} />
      ) : (
        <div className="columns">
          <div>
          {!isMember && <p className="error">This wallet is not a member, so it cannot start a transaction.</p>}
          {error && <p className="error">{error}</p>}
          {isMember && <Grant treasury={treasury} propose={propose} busy={building} />}
          <Grants treasury={treasury} propose={propose} busy={building} canSign={isMember} />
          </div>
          <div>
          <Account treasury={treasury} connected={connected} propose={propose} busy={building} forget={() => keep(null)} />
          {isMember && treasury.required > 1 && (
            <section className="panel">
              <PanelHead icon={<UsersThree />} title="Who will sign with you?" />
              <p className="muted small-print">Tick {treasury.required - 1} of the other members.</p>
              {treasury.members
                .filter((m) => m !== connected.keyHash)
                .map((m) => (
                  <label className="inline tick" key={m}>
                    <input
                      type="checkbox"
                      checked={signers.includes(m)}
                      onChange={(e) => setSigners(e.target.checked ? [...signers, m] : signers.filter((s) => s !== m))}
                    />
                    <code>{short(m, 10, 8)}</code>
                  </label>
                ))}
            </section>
          )}
          <Export filter={{ employer: dao.treasuryHash(treasury) }} />
          </div>
        </div>
      )}
    </>
  );
}

function Setup({ connected, create }: { connected: Connected; create: (t: Treasury) => void }) {
  const [text, setText] = useState(connected.address);
  const [required, setRequired] = useState("2");
  const [error, setError] = useState<string | null>(null);
  return (
    <section className="panel">
      <PanelHead icon={<Bank />} title="Set up a treasury" />
      <p className="muted small-print">
        For a DAO or funder: pay streams out of a shared account that needs several members to sign. Every
        member enters the same addresses, or pastes a proposal from another member.
      </p>
      <textarea aria-label="Member addresses" rows={4} value={text} onChange={(e) => setText(e.target.value)} placeholder="One member address per line" />
      <div className="row form">
        <label className="inline">
          Signatures needed
          <input aria-label="Signatures needed" className="small" inputMode="numeric" value={required} onChange={(e) => setRequired(e.target.value)} />
        </label>
        <button
          className="primary"
          onClick={() => {
            try {
              create(parseMembers(text, Number(required)));
              setError(null);
            } catch (e) {
              setError(reason(e));
            }
          }}
        >
          Use this treasury
        </button>
      </div>
      {error && <p className="error">{error}</p>}
    </section>
  );
}

/** The transaction being signed: what it does, who has signed, and sending it. */
function Pending(p: {
  connected: Connected;
  proposal: Proposal | null;
  setProposal: (x: Proposal | null) => void;
  treasury: Treasury | null;
  adopt: (t: Treasury) => void;
}) {
  const { connected, proposal, setProposal } = p;
  const [paste, setPaste] = useState("");
  const [seen, setSeen] = useState<Review | null>(null);
  const [state, setState] = useState<{ error?: string; note?: string; txHash?: string }>({});
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    setSeen(null);
    if (!proposal) return;
    (async () => {
      const home = dao.treasuryAddress(proposal.treasury, 0);
      const found = await review(proposal.tx, {
        treasuryAddress: home,
        treasuryUtxos: await provider.fetchAddressUTxOs(home),
        myKeyHash: connected.keyHash,
        myUtxos: await connected.wallet.getUtxos(),
        token: TOKEN.unit,
        streamScript: stream.streamPolicyId(),
      });
      if (live) setSeen(found);
    })().catch((e) => live && setState({ error: reason(e) }));
    return () => {
      live = false;
    };
  }, [proposal, connected]);

  if (!proposal) {
    return (
      <details className="panel proposal-open">
        <summary>Sign a proposal from another member</summary>
        <textarea aria-label="Proposal" rows={3} value={paste} onChange={(e) => setPaste(e.target.value)} placeholder="Paste the proposal here" />
        <button
          className="ghost"
          onClick={() => {
            try {
              const found = decodeProposal(paste);
              setProposal(found);
              setPaste("");
              setState({});
            } catch (e) {
              setState({ error: reason(e) });
            }
          }}
        >
          Open it
        </button>
        {state.error && <p className="error">{state.error}</p>}
      </details>
    );
  }

  const missing = seen ? seen.required.filter((k) => !seen.signed.includes(k)) : [];
  const canSign = missing.includes(connected.keyHash) && proposal.treasury.members.includes(connected.keyHash);
  const sameTreasury = !!p.treasury && dao.treasuryHash(p.treasury) === dao.treasuryHash(proposal.treasury);

  const sign = async () => {
    setBusy(true);
    try {
      setProposal({ ...proposal, tx: await connected.wallet.signTx(proposal.tx, true) });
      setState({});
    } catch (e) {
      setState({ error: reason(e) });
    } finally {
      setBusy(false);
    }
  };

  const send = async () => {
    setBusy(true);
    try {
      const txHash = await provider.submitTx(proposal.tx);
      setState({ note: "Sent. Waiting for a block…", txHash });
      await new Promise<void>((done) => provider.onTxConfirmed(txHash, () => done()));
      setState({ note: "Confirmed.", txHash });
    } catch (e) {
      setState({ error: reason(e) });
    } finally {
      setBusy(false);
    }
  };

  const line = (label: string, a: { lovelace: bigint; token: bigint }) => (
    <>
      <dt>{label}</dt>
      <dd>
        {money(a.token)} {TOKEN.name}, {ada(a.lovelace)} ada
      </dd>
    </>
  );
  // What leaves a side is negative when it gains instead: say so, without the signs.
  const flow = (out: string, back: string, a: { lovelace: bigint; token: bigint }) =>
    a.token <= 0n && a.lovelace <= 0n && (a.token < 0n || a.lovelace < 0n)
      ? line(back, { token: -a.token, lovelace: -a.lovelace })
      : line(out, a);

  return (
    <section className={`panel proposal ${state.error ? "bad" : ""}`}>
      <PanelHead icon={<Signature />} title="Check before signing">
        <button className="ghost" onClick={() => (setProposal(null), setState({}))}>
          Close
        </button>
      </PanelHead>
      {proposal.title && <p className="muted small-print">The proposer calls it: “{proposal.title}”. What it really does:</p>}
      {!sameTreasury && seen && (
        <p className="error">
          This is for a {proposal.treasury.required}-of-{proposal.treasury.members.length} treasury this browser
          does not have open.{" "}
          <button className="ghost" onClick={() => p.adopt(proposal.treasury)}>
            Open that treasury
          </button>
        </p>
      )}
      {!seen ? (
        <p className="muted">{state.error ?? "Reading the transaction…"}</p>
      ) : (
        <>
          <dl className="quote">
            {flow("Leaves the treasury", "Comes back to the treasury", seen.fromTreasury)}
            {flow("Leaves your wallet", "Arrives in your wallet", seen.fromYou)}
            {seen.pays.map((o, i) => (
              <span className="pays" key={i}>
                {line(o.isStream ? "Into a grant stream" : `To ${short(o.to, 14, 6)}`, o)}
              </span>
            ))}
            <dt>Network fee</dt>
            <dd>{ada(seen.fee)} ada</dd>
            <dt>Expires</dt>
            <dd>{seen.expires ? new Date(seen.expires).toLocaleTimeString() : "no"}</dd>
          </dl>
          {seen.extras.length > 0 && <p className="error">Also: {seen.extras.join(", ")}.</p>}
          <p>
            <strong>
              {seen.required.length - missing.length} of {seen.required.length}
            </strong>{" "}
            signatures.{" "}
            {missing.length > 0 && <span className="muted">Waiting for {missing.map((k) => short(k, 8, 6)).join(", ")}.</span>}
          </p>
          <div className="row">
            {canSign && (
              <button className="primary" disabled={busy} onClick={() => void sign()}>
                Sign
              </button>
            )}
            {missing.length === 0 && !state.txHash && (
              <button className="primary" disabled={busy} onClick={() => void send()}>
                Send it
              </button>
            )}
            {missing.length > 0 && (
              <button
                className="ghost"
                onClick={() =>
                  void navigator.clipboard
                    .writeText(encodeProposal(proposal))
                    .then(() => setState({ note: "Copied. Send it to the next signer." }))
                }
              >
                Copy the proposal
              </button>
            )}
          </div>
          {missing.length > 0 && (
            <textarea aria-label="Proposal to pass on" rows={3} readOnly value={encodeProposal(proposal)} />
          )}
        </>
      )}
      {state.note && <p>{state.note}</p>}
      {state.error && <p className="error">{state.error}</p>}
      {state.txHash && (
        <a href={explorer(state.txHash)} target="_blank" rel="noreferrer">
          {short(state.txHash, 8, 6)}
        </a>
      )}
    </section>
  );
}

/** The treasury's balance, funding it, and registering it once. */
function Account(p: { treasury: Treasury; connected: Connected; propose: Propose; busy: boolean; forget: () => void }) {
  const { treasury, connected, propose, busy } = p;
  const home = dao.treasuryAddress(treasury, 0);
  const [balance, setBalance] = useState<{ lovelace: bigint; token: bigint } | null>(null);
  const [registered, setRegistered] = useState<boolean | null>(null);
  const [amount, setAmount] = useState("");
  const [adaAmount, setAdaAmount] = useState("10");
  const [error, setError] = useState<string | null>(null);

  const read = useCallback(async () => {
    const utxos = await provider.fetchAddressUTxOs(home);
    const of = (unit: string) =>
      utxos.reduce((s, u) => s + BigInt(u.output.amount.find((a) => a.unit === unit)?.quantity ?? 0), 0n);
    setBalance({ lovelace: of("lovelace"), token: of(TOKEN.unit) });
    try {
      const account = await provider.fetchAccountInfo(serializeRewardAddress(dao.treasuryHash(treasury), true, 0));
      setRegistered(!!account.active);
    } catch {
      setRegistered(false);
    }
  }, [home]);

  useEffect(() => {
    void read().catch((e) => setError(reason(e)));
    const poll = setInterval(() => void read().catch(() => {}), 30_000);
    return () => clearInterval(poll);
  }, [read]);

  const { run, busy: funding, banner } = useRun(connected, read);

  const fund = async () => {
    const token = parseAmount(amount, TOKEN.decimals);
    const lovelace = parseAmount(adaAmount, 6);
    if (lovelace === null || lovelace < 2_000_000n) return setError("Send at least 2 ada with it.");
    setError(null);
    const value: Record<string, bigint> = { lovelace };
    if (token !== null) value[TOKEN.unit] = token;
    await run("Funding the treasury", async () => [output({ address: home, value })]);
  };

  return (
    <>
      {banner}
      <section className="panel">
        <PanelHead icon={<Bank />} title={`${treasury.required}-of-${treasury.members.length} treasury`}>
          <button className="ghost" onClick={p.forget}>
            Change
          </button>
        </PanelHead>
        {balance ? (
          <p className="balance">
            {money(balance.token)} {TOKEN.name}
            <small>{ada(balance.lovelace)} ada</small>
          </p>
        ) : (
          <Loading>Reading the balance…</Loading>
        )}
        <CopyButton text={home} label="Copy the treasury address">
          {short(home, 14, 8)}
        </CopyButton>
        <div className="row form">
          <input aria-label="Fund amount" placeholder={`${TOKEN.name} to add`} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
          <label className="inline">
            with
            <input aria-label="Fund ada" className="small" inputMode="decimal" value={adaAmount} onChange={(e) => setAdaAmount(e.target.value)} />
            ada
          </label>
          <button className="ghost" disabled={funding} onClick={() => void fund()}>
            Fund from my wallet
          </button>
        </div>
        {registered === false && treasury.members.includes(connected.keyHash) && (
          <p className="small-print">
            Once, before the first top-up or cancel:{" "}
            <button
              className="ghost"
              disabled={busy}
              onClick={() =>
                void propose("Register the treasury", async (signers) =>
                  dao.registerTreasuryParts(approval(treasury, signers)),
                )
              }
            >
              Register the treasury
            </button>{" "}
            <span className="muted">(2 test ada deposit, paid by you)</span>
          </p>
        )}
        {error && <p className="error">{error}</p>}
      </section>
    </>
  );
}

function Grant({ treasury, propose, busy }: { treasury: Treasury; propose: Propose; busy: boolean }) {
  const [worker, setWorker] = useState("");
  const [amount, setAmount] = useState("");
  const [days, setDays] = useState("30");
  const [demo, setDemo] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const start = async () => {
    let keyHash: string;
    const salary = parseAmount(amount, TOKEN.decimals);
    const length = Number(days);
    try {
      keyHash = workerKeyHash(worker);
      if (salary === null) throw new Error("Enter an amount above zero.");
      if (!Number.isInteger(length) || length < 1 || length > 366) throw new Error("The period is 1 to 366 days.");
    } catch (e) {
      return setError(reason(e));
    }
    setError(null);
    await propose(`Grant of ${money(salary)} ${TOKEN.name} over ${length} days`, async (signers) => {
      const funds = await provider.fetchAddressUTxOs(dao.treasuryAddress(treasury, 0));
      if (!funds[0]) throw new Error("Fund the treasury first.");
      const dayLength = demo ? DEMO_DAY : DAY;
      const startTime = Math.floor(Date.now() / 1000) * 1000;
      return stream.openParts({
        seed: funds[0],
        networkId: 0,
        streams: [
          {
            employer: { kind: "script", hash: dao.treasuryHash(treasury) },
            worker: keyHash,
            payPolicy: TOKEN.policyId,
            payName: TOKEN.unit.slice(56),
            salary,
            startTime,
            endTime: startTime + length * dayLength,
            dayLength,
            pool: stream.poolScriptHash(pool),
            vault: stream.vaultScriptHash(vault),
          },
        ],
        treasury: { ...approval(treasury, signers), funds },
      });
    });
  };

  return (
    <section className="panel">
      <PanelHead icon={<HandHeart />} title="Start a grant" />
      <div className="row form">
        <input aria-label="Grantee address" className="grow" placeholder="Grantee's address (addr_test1…)" value={worker} onChange={(e) => setWorker(e.target.value)} />
        <input aria-label="Grant amount" placeholder={`Amount in ${TOKEN.name}`} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
      </div>
      <div className="row form">
        <label className="inline">
          Over
          <input aria-label="Grant days" className="small" inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value)} />
          days
        </label>
        <label className="inline">
          <input type="checkbox" checked={demo} onChange={(e) => setDemo(e.target.checked)} />
          Demo speed: 1 day = 1 minute
        </label>
        <button className="primary" disabled={busy} onClick={() => void start()}>
          Propose the grant
        </button>
      </div>
      {error && <p className="error">{error}</p>}
    </section>
  );
}

function Grants({ treasury, propose, busy, canSign }: { treasury: Treasury; propose: Propose; busy: boolean; canSign: boolean }) {
  const hash = dao.treasuryHash(treasury);
  const find = useCallback(() => indexer.streams({ employer: hash }), [hash]);
  const { records, loadError, load, now } = useStreams(find);
  return (
    <section className="panel">
      <PanelHead icon={<Stack />} title="Grants">
        <button className="ghost icon" aria-label="Refresh grants" title="Refresh" onClick={() => void load()}>
          <ArrowsClockwise />
        </button>
      </PanelHead>
      {loadError && <p className="error">Could not read the chain: {loadError}</p>}
      {records === null && !loadError && <Loading>Reading streams…</Loading>}
      {records?.length === 0 && <Empty icon={<PenNib weight="duotone" />}>No grants from this treasury yet.</Empty>}
      {records?.map((r) => (
        <GrantCard key={r.name} record={r} treasury={treasury} propose={propose} busy={busy || !canSign} now={now} />
      ))}
    </section>
  );
}

function GrantCard(p: { record: StreamRecord; treasury: Treasury; propose: Propose; busy: boolean; now: number }) {
  const { record, treasury, propose, busy, now } = p;
  const d = record.datum;
  const [amount, setAmount] = useState("");
  const [worker, setWorker] = useState("");
  const [open, setOpen] = useState<"top-up" | "cancel" | "history" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const percent = earnedPercent(record, now);
  const home = dao.treasuryAddress(treasury, 0);
  const show = (x: "top-up" | "cancel" | "history") => {
    setError(null);
    setOpen(open === x ? null : x);
  };

  const topUp = async () => {
    const value = parseAmount(amount, TOKEN.decimals);
    if (value === null) return setError("Enter an amount above zero.");
    await propose(`Add ${money(value)} ${TOKEN.name} to a grant`, async (signers) =>
      stream.topUpParts({
        utxo: record.utxo,
        amount: value,
        until: Math.min(Date.now() + TOP_UP_WINDOW, d.endTime - 1000),
        treasury: { ...approval(treasury, signers), funds: await provider.fetchAddressUTxOs(home) },
      }),
    );
  };

  const cancel = async () => {
    try {
      if (workerKeyHash(worker) !== d.worker) throw new Error("That address is not this grant's worker.");
    } catch (e) {
      return setError(reason(e));
    }
    await propose("Stop a grant", async (signers) =>
      stream.cancelParts({
        utxo: record.utxo,
        until: Date.now() + CANCEL_WINDOW,
        workerAddress: worker.trim(),
        poolAddress: d.advance ? stream.poolAddress(pool, 0) : undefined,
        treasury: approval(treasury, signers),
      }),
    );
  };

  return (
    <article className="stream">
      <div className="stream-title">
        <strong>
          {money(stream.total(d))} {TOKEN.name}
        </strong>
        <code title={d.worker}>key {short(d.worker, 8, 6)}</code>
      </div>
      <Timeline
        earned={percent}
        unlocked={unlockedPercent(record, now)}
        steps={Math.ceil((d.endTime - d.startTime) / (d.intervalDays * d.dayLength))}
      />
      <div className="meta">
        <span>{percent}% earned</span>
        <span>{money(d.claimed)} claimed</span>
      </div>
      <div className="actions">
        <button className="ghost" disabled={busy || now >= d.endTime} onClick={() => show("top-up")}>
          Top up
        </button>
        <button className="ghost" disabled={busy || d.yieldPrincipal > 0n} onClick={() => show("cancel")}>
          Stop grant
        </button>
        <button className="ghost" onClick={() => show("history")}>
          <ClockCounterClockwise /> History
        </button>
      </div>
      {open === "top-up" && (
        <div className="row form">
          <input aria-label="Amount to add to grant" placeholder={`Add ${TOKEN.name}`} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
          <button className="primary" disabled={busy} onClick={() => void topUp()}>
            Propose the top-up
          </button>
        </div>
      )}
      {open === "cancel" && (
        <div className="row form">
          <input aria-label="Grantee's address" className="grow" placeholder="Grantee's address" value={worker} onChange={(e) => setWorker(e.target.value)} />
          <button className="danger" disabled={busy} onClick={() => void cancel()}>
            Propose stopping it
          </button>
          <span className="muted small-print">
            The grantee keeps what is earned by the time it expires, 10 minutes after you propose it.
          </span>
        </div>
      )}
      {open === "history" && <History name={record.name} />}
      {error && <p className="error">{error}</p>}
    </article>
  );
}
