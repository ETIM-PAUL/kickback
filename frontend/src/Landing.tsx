// What a visitor sees before connecting a wallet.
import {
  ArrowRight,
  Bank,
  Briefcase,
  HandCoins,
  LockSimple,
  Stairs,
  User,
} from "@phosphor-icons/react";
import { useEffect, useState } from "react";

import { network } from "./chain.js";
import { Timeline } from "./ui.js";

type Wallet = { id: string; name: string; icon: string };
type Connect = { installed: Wallet[]; busy: boolean; connect: (id: string, name: string) => void };

function Wallets({ installed, busy, connect }: Connect) {
  if (installed.length === 0) {
    return (
      <div className="connect">
        <a className="button primary" href="https://www.lace.io" target="_blank" rel="noreferrer">
          Get Lace wallet <ArrowRight weight="bold" />
        </a>
        <a className="button" href="https://eternl.io" target="_blank" rel="noreferrer">
          Get Eternl wallet
        </a>
        <p className="muted small-print">
          No Cardano wallet found in this browser. Install one, set it to {network}, then reload.
        </p>
      </div>
    );
  }
  return (
    <div className="connect">
      {installed.map((w, i) => (
        <button key={w.id} className={i === 0 ? "primary" : ""} disabled={busy} onClick={() => connect(w.id, w.name)}>
          <img src={w.icon} alt="" />
          Connect {w.name}
        </button>
      ))}
      <p className="muted small-print">Set your wallet to the {network} testnet first.</p>
    </div>
  );
}

const PERIOD = 30;
const SALARY = 600;
const CLAIMED = 200;
/** Where the example stands when the page opens, in days. */
const START = 17.4;

/** The worker's pay card, running at the real rate on made-up figures. */
function Demo() {
  const [every, setEvery] = useState(3);
  const [day, setDay] = useState(START);

  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const opened = Date.now();
    const timer = setInterval(() => setDay(START + (Date.now() - opened) / 86_400_000), 1000);
    return () => clearInterval(timer);
  }, []);

  const unlockedDays = Math.floor(day / every) * every;
  const ready = Math.max(0, (SALARY * unlockedDays) / PERIOD - CLAIMED);

  return (
    <div className="demo">
      <div className="demo-head">
        <span>Example pay stream</span>
        <span className="live">Day {Math.floor(day)} of {PERIOD}</span>
      </div>
      <p className="demo-figure">
        {((SALARY * day) / PERIOD).toFixed(6)}
        <small>of {SALARY} mUSDCx earned</small>
      </p>
      <Timeline earned={(day / PERIOD) * 100} unlocked={(unlockedDays / PERIOD) * 100} steps={Math.ceil(PERIOD / every)} />
      <div className="demo-legend">
        <span className="key solid">Unlocked</span>
        <span className="key pale">Earned, next step</span>
      </div>
      <div className="segmented" role="group" aria-label="Unlock every">
        {[1, 3, 7, 14].map((days) => (
          <button key={days} className={days === every ? "on" : ""} aria-pressed={days === every} onClick={() => setEvery(days)}>
            {days === 1 ? "Daily" : `${days} days`}
          </button>
        ))}
      </div>
      <div className="demo-claim">
        <span>Ready to claim</span>
        <strong>{ready.toFixed(0)} mUSDCx</strong>
      </div>
    </div>
  );
}

const STEPS = [
  {
    icon: <LockSimple weight="duotone" />,
    title: "The employer locks the month",
    text: "Pay for the whole period goes into a contract before the work starts. One transaction covers up to 20 people.",
  },
  {
    icon: <Stairs weight="duotone" />,
    title: "Pay unlocks in steps",
    text: "The worker picks daily, 3, 7 or 14-day unlocks in the first 3 days, and watches earnings build.",
  },
  {
    icon: <HandCoins weight="duotone" />,
    title: "The worker claims",
    text: "Whatever has unlocked goes to the worker's wallet. No payday to wait for, no invoice to chase.",
  },
];

const ROLES = [
  {
    icon: <Briefcase weight="duotone" />,
    title: "Employers",
    items: ["Batch payroll, or one sentence that drafts it", "Top up without moving the end date", "Cancel: the worker keeps what they earned"],
  },
  {
    icon: <User weight="duotone" />,
    title: "Workers",
    items: ["Live earnings and countdown", "Advance on earned pay, 2% fee", "CSV ledger and PDF payslips"],
  },
  {
    icon: <Bank weight="duotone" />,
    title: "DAOs and funders",
    items: ["Treasury that needs several signatures", "Members check what a transaction does", "Grants that stream like salaries"],
  },
];

export function Landing(p: Connect & { error: string | null }) {
  return (
    <>
      <section className="hero">
        <div className="hero-text">
          <p className="kicker">Salary streaming on Cardano</p>
          <h1>
            You earn every day. <em>Why get paid once a month?</em>
          </h1>
          <p className="lead">
            Your employer locks the pay up front. It unlocks while you work, and you withdraw it when you want it.
          </p>
          <Wallets {...p} />
          {p.error && <p className="error">{p.error}</p>}
        </div>
        <Demo />
      </section>

      <section className="band">
        <h2>How a pay stream works</h2>
        <ol className="steps">
          {STEPS.map((s) => (
            <li key={s.title}>
              <span className="step-icon" aria-hidden="true">
                {s.icon}
              </span>
              <h3>{s.title}</h3>
              <p>{s.text}</p>
            </li>
          ))}
        </ol>
      </section>

      <section className="band">
        <h2>Who uses Kickback</h2>
        <div className="roles">
          {ROLES.map((r) => (
            <article key={r.title}>
              <h3>
                <span aria-hidden="true">{r.icon}</span>
                {r.title}
              </h3>
              <ul>
                {r.items.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </article>
          ))}
        </div>
      </section>

      <section className="closing">
        <h2>Try it with test money</h2>
        <p>
          Kickback runs on the {network} testnet with a mock USDCx. The contracts have not had an external audit.
        </p>
        <Wallets {...p} />
      </section>
    </>
  );
}
