import { Bank, Briefcase, CaretDown, Drop, SignOut, User } from "@phosphor-icons/react";
import { useState } from "react";

import { contracts, deployment, network, via } from "./chain.js";
import { Employer } from "./Employer.js";
import { Landing } from "./Landing.js";
import { TreasuryScreen } from "./TreasuryScreen.js";
import { Worker } from "./Worker.js";
import { short, units } from "./format.js";
import { Brand, CopyButton } from "./ui.js";
import { type Connected, useWallet } from "./useWallet.js";

const FAUCET = "https://docs.cardano.org/cardano-testnets/tools/faucet";

const VIEWS = [
  { id: "worker", label: "My pay", icon: User, title: "My pay", sub: "What you have earned, and what you can take now." },
  { id: "employer", label: "Payroll", icon: Briefcase, title: "Payroll", sub: "Lock pay up front and watch it stream." },
  { id: "treasury", label: "DAO / grants", icon: Bank, title: "DAO and grants", sub: "Streams paid from a shared, multi-signature treasury." },
] as const;

export function App() {
  const { installed, connected, error, busy, connect, disconnect } = useWallet();
  const [view, setView] = useState<(typeof VIEWS)[number]["id"]>("worker");
  const current = VIEWS.find((v) => v.id === view)!;

  return (
    <>
      <a className="skip" href="#main">
        Skip to content
      </a>
      <header className="topbar">
        <div className="wrap">
          <Brand />
          <span className="network">{network}</span>
          {connected && <Account connected={connected} disconnect={disconnect} />}
        </div>
      </header>

      <main id="main" className="wrap">
        {!connected ? (
          <Landing installed={installed} busy={busy} connect={connect} error={error} />
        ) : (
          <>
            <div className="app-head">
              <div>
                <h1>{current.title}</h1>
                <p className="muted">{current.sub}</p>
              </div>
              <nav className="segmented" aria-label="Screens">
                {VIEWS.map(({ id, label, icon: Icon }) => (
                  <button key={id} className={view === id ? "on" : ""} aria-current={view === id ? "page" : undefined} onClick={() => setView(id)}>
                    <Icon weight={view === id ? "fill" : "regular"} />
                    {label}
                  </button>
                ))}
              </nav>
            </div>
            <div className="view" key={view}>
              {view === "treasury" ? (
                <TreasuryScreen connected={connected} />
              ) : view === "employer" ? (
                <Employer connected={connected} />
              ) : (
                <Worker connected={connected} />
              )}
            </div>
          </>
        )}

        <Contracts />
      </main>
    </>
  );
}

function Account({ connected, disconnect }: { connected: Connected; disconnect: () => void }) {
  const ada = connected.balance.get("lovelace") ?? 0n;
  const token = connected.balance.get(deployment.token.unit) ?? 0n;
  return (
    <div className="account">
      <dl>
        <div>
          <dt>Test ada</dt>
          <dd>{units(ada)}</dd>
        </div>
        <div>
          <dt>{deployment.token.name} (mock)</dt>
          <dd>{units(token, deployment.token.decimals)}</dd>
        </div>
      </dl>
      {ada === 0n && (
        <a className="button" href={FAUCET} target="_blank" rel="noreferrer">
          <Drop /> Get test ada
        </a>
      )}
      <CopyButton text={connected.address} label="Copy your address">
        {short(connected.address, 10, 6)}
      </CopyButton>
      <button className="ghost" onClick={disconnect} aria-label={`Disconnect ${connected.name}`} title={`Disconnect ${connected.name}`}>
        <SignOut />
      </button>
    </div>
  );
}

function Contracts() {
  const rows = contracts();
  const stale = rows.some((r) => r.built !== r.deployed);
  return (
    <footer>
      <details className="contracts">
        <summary>
          <CaretDown className="caret" aria-hidden="true" />
          Contracts {stale && <span className="warn">· the {network} deployment is out of date</span>}
        </summary>
        <ul>
          {rows.map((r) => (
            <li key={r.name}>
              <span>{r.name}</span>
              <code title={r.built}>{short(r.built)}</code>
              <span className={r.built === r.deployed ? "ok" : "warn"}>
                {r.built === r.deployed ? "deployed" : "not deployed"}
              </span>
            </li>
          ))}
        </ul>
        <p className="muted">Reading the chain through {via}.</p>
      </details>
    </footer>
  );
}
