import { useEffect, useState } from "react";

import { contracts, deployment, indexer, network, via } from "./chain.js";
import { Employer } from "./Employer.js";
import { TreasuryScreen } from "./TreasuryScreen.js";
import { Worker } from "./Worker.js";
import { short, units } from "./format.js";
import { type Connected, useWallet } from "./useWallet.js";

const FAUCET = "https://docs.cardano.org/cardano-testnets/tools/faucet";

export function App() {
  const { installed, connected, error, busy, connect, disconnect } = useWallet();
  const [view, setView] = useState<"worker" | "employer" | "treasury">("worker");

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
            <button className={view === "treasury" ? "tab on" : "tab"} onClick={() => setView("treasury")}>
              DAO / grants
            </button>
          </nav>
          {view === "treasury" ? (
            <TreasuryScreen connected={connected} />
          ) : view === "employer" ? (
            <Employer connected={connected} />
          ) : (
            <Worker connected={connected} />
          )}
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
