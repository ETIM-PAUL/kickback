// "Pay my 5 designers 600 each this month": a sentence becomes a draft in the
// payment form, which the employer checks and signs like any other.
import { Sparkle, X } from "@phosphor-icons/react";
import { useEffect, useState } from "react";

import { short } from "./format.js";
import { TOKEN } from "./shared.js";
import { PanelHead } from "./ui.js";
import { draftRows, loadTeam, newPerson, type Person, saveTeam } from "./team.js";
import { reason } from "./tx.js";

export type Batch = { rows: { address: string; amount: string }[]; days: number };

export function Assistant({ onDraft }: { onDraft: (batch: Batch) => void }) {
  const [team, setTeam] = useState<Person[]>(loadTeam);
  const [person, setPerson] = useState({ name: "", role: "", address: "" });
  const [text, setText] = useState("");
  const [configured, setConfigured] = useState<boolean | null>(null);
  // A hosted copy has no server of its own, so there is nothing to switch on.
  const [hosted, setHosted] = useState(false);
  const [state, setState] = useState<{ busy?: boolean; error?: string; notes?: string }>({});

  useEffect(() => {
    fetch("/api/assistant")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error("no server"))))
      .then((r: { configured: boolean }) => setConfigured(r.configured))
      .catch(() => setHosted(true));
  }, []);

  const update = (next: Person[]) => {
    setTeam(next);
    saveTeam(next);
  };

  const add = () => {
    try {
      update([...team, newPerson(person.name, person.role, person.address, crypto.randomUUID().slice(0, 8))]);
      setPerson({ name: "", role: "", address: "" });
      setState({});
    } catch (e) {
      setState({ error: reason(e) });
    }
  };

  const draft = async () => {
    setState({ busy: true });
    try {
      const response = await fetch("/api/assistant", {
        method: "POST",
        headers: { "content-type": "application/json" },
        // Names and roles only.
        body: JSON.stringify({ text, team: team.map(({ id, name, role }) => ({ id, name, role })) }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? "The assistant is not available.");
      const rows = draftRows(body.payments, team);
      if (rows.length) onDraft({ rows, days: body.days });
      setState({
        notes: rows.length
          ? `Drafted ${rows.length} payment(s) below. Check them, then sign. ${body.notes}`
          : `Nothing was drafted. ${body.notes}`,
      });
    } catch (e) {
      setState({ error: reason(e) });
    }
  };

  return (
    <section className="panel">
      <PanelHead icon={<Sparkle />} title="Payroll by text" />
      <div className="stack">
        <input
          aria-label="Payroll request"
          placeholder={`Pay my designers 600 ${TOKEN.name} each this month`}
          value={text}
          maxLength={1000}
          onChange={(e) => setText(e.target.value)}
        />
        <button
          className="primary"
          disabled={!configured || state.busy || !text.trim() || team.length === 0}
          onClick={() => void draft()}
        >
          {state.busy ? "Drafting…" : "Draft the batch"}
        </button>
      </div>
      {hosted && (
        <p className="muted small-print">Payroll by text works when you run the app yourself.</p>
      )}
      {configured === false && (
        <p className="muted small-print">
          To switch the assistant on, run <code>ant auth login</code>, or set <code>ANTHROPIC_API_KEY</code> in{" "}
          <code>frontend/.env.local</code>. Then restart the app.
        </p>
      )}
      <p className="muted small-print">
        Your sentence and your team's names and roles are sent to Claude. Addresses stay in this browser, and
        nothing is signed for you.
      </p>
      {state.notes && <p role="status">{state.notes}</p>}
      {state.error && <p className="error">{state.error}</p>}
      <details>
        <summary>Your team ({team.length})</summary>
        {team.map((p) => (
          <div className="person" key={p.id}>
            <div>
              <strong>{p.name}</strong>
              <span className="muted">{p.role}</span>
              <code className="muted">{short(p.address, 14, 6)}</code>
            </div>
            <button className="ghost icon" aria-label={`Remove ${p.name}`} onClick={() => update(team.filter((x) => x.id !== p.id))}>
              <X />
            </button>
          </div>
        ))}
        <div className="stack form">
          <input aria-label="Name" placeholder="Name" value={person.name} onChange={(e) => setPerson({ ...person, name: e.target.value })} />
          <input aria-label="Role" placeholder="Role, e.g. designer" value={person.role} onChange={(e) => setPerson({ ...person, role: e.target.value })} />
          <input aria-label="Team address" placeholder="Wallet address (addr_test1…)" value={person.address} onChange={(e) => setPerson({ ...person, address: e.target.value })} />
          <button className="ghost" onClick={add}>
            Add to team
          </button>
        </div>
      </details>
    </section>
  );
}
