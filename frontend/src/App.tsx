import { useEffect, useState } from "react";

import { contracts, deployment, indexer, network, via } from "./chain.js";
import { short, units } from "./format.js";
import { type Connected, useWallet } from "./useWallet.js";

const FAUCET = "https://docs.cardano.org/cardano-testnets/tools/faucet";

export function App() {
  const { installed, connected, error, busy, connect, disconnect } = useWallet();
  const [view, setView] = useState<"worker" | "employer">("worker");

  return (
    <main>
      <header>
        <span className="brand">KICKBACK</span>
        <span className="badge">{network}</span>
        {connected && (
          <button className="ghost" onClick={disconnect}>
            Disconnect {connected.name}
          </button>
        )}
      </header>

      {!connected ? (
        <section className="hero">
          <h1>
            You earn every day.
            <br />
            <em>Why get paid once a month?</em>
          </h1>
          <p>Connect a wallet set to the {network} testnet.</p>
          <div className="row">
            {installed.map((w) => (
              <button key={w.id} disabled={busy} onClick={() => connect(w.id, w.name)}>
                <img src={w.icon} alt="" />
                {w.name}
              </button>
            ))}
          </div>
          {installed.length === 0 && (
            <p className="muted">
              No Cardano wallet found in this browser. Install one with CIP-30 support, such as
              Lace or Eternl.
            </p>
          )}
          {error && <p className="error">{error}</p>}
        </section>
      ) : (
        <>
          <Account connected={connected} />
          <nav>
            <button className={view === "worker" ? "tab on" : "tab"} onClick={() => setView("worker")}>
              My pay
            </button>
            <button className={view === "employer" ? "tab on" : "tab"} onClick={() => setView("employer")}>
              Payroll
            </button>
          </nav>
          <Streams keyHash={connected.keyHash} view={view} />
        </>
      )}

      <Contracts />
    </main>
  );
}

function Account({ connected }: { connected: Connected }) {
  const ada = connected.balance.get("lovelace") ?? 0n;
  const token = connected.balance.get(deployment.token.unit) ?? 0n;
  return (
    <section className="panel account">
      <div>
        <label>Address</label>
        <button className="link" title={connected.address} onClick={() => navigator.clipboard.writeText(connected.address)}>
          {short(connected.address, 16, 8)} · copy
        </button>
      </div>
      <div>
        <label>Test ada</label>
        <strong>{units(ada)}</strong>
      </div>
      <div>
        <label>{deployment.token.name} (mock)</label>
        <strong>{units(token, deployment.token.decimals)}</strong>
      </div>
      {ada === 0n && (
        <a href={FAUCET} target="_blank" rel="noreferrer">
          Get test ada
        </a>
      )}
    </section>
  );
}

/** A first read of the chain. The full screens come with the employer and worker apps. */
function Streams({ keyHash, view }: { keyHash: string; view: "worker" | "employer" }) {
  const [state, setState] = useState<{ count?: number; error?: string }>({});

  useEffect(() => {
    let live = true;
    setState({});
    indexer
      .streams(view === "worker" ? { worker: keyHash } : { employer: keyHash })
      .then((found) => live && setState({ count: found.length }))
      .catch((e: Error) => live && setState({ error: e.message }));
    return () => {
      live = false;
    };
  }, [keyHash, view]);

  return (
    <section className="panel">
      {state.error ? (
        <p className="error">
          Could not read the chain through {via}: {state.error}
        </p>
      ) : state.count === undefined ? (
        <p className="muted">Reading streams…</p>
      ) : (
        <p>
          <strong>{state.count}</strong> {state.count === 1 ? "stream" : "streams"}{" "}
          {view === "worker" ? "paying you" : "you pay"}.
        </p>
      )}
    </section>
  );
}

function Contracts() {
  const rows = contracts();
  const stale = rows.some((r) => r.built !== r.deployed);
  return (
    <details className="panel contracts">
      <summary>
        Contracts {stale && <span className="warn">· the {network} deployment is out of date</span>}
      </summary>
      {rows.map((r) => (
        <div key={r.name}>
          <label>{r.name}</label>
          <code title={r.built}>{short(r.built)}</code>
          <span className={r.built === r.deployed ? "ok" : "warn"}>
            {r.built === r.deployed ? "deployed" : "not deployed"}
          </span>
        </div>
      ))}
      <p className="muted">Reading the chain through {via}.</p>
    </details>
  );
}
