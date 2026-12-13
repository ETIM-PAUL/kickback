// Presentation pieces: no chain access, no state beyond what they show.
import { Check, Copy } from "@phosphor-icons/react";
import { type ReactNode, useEffect, useState } from "react";

/** Three rising steps: pay unlocking a step at a time. */
export const Logo = () => (
  <svg className="logo" viewBox="0 0 24 24" aria-hidden="true">
    <rect x="2" y="14" width="6" height="8" rx="1.5" />
    <rect x="9" y="8" width="6" height="14" rx="1.5" />
    <rect x="16" y="2" width="6" height="20" rx="1.5" />
  </svg>
);

export const Brand = () => (
  <span className="brand">
    <Logo />
    Kickback
  </span>
);

export function CopyButton({ text, children, label }: { text: string; children: ReactNode; label: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <button
      type="button"
      className="copy"
      title={text}
      aria-label={label}
      onClick={() => void navigator.clipboard.writeText(text).then(() => setCopied(true))}
    >
      <span>{children}</span>
      {copied ? <Check weight="bold" /> : <Copy />}
      <span className="sr-only" role="status">
        {copied ? "Copied" : ""}
      </span>
    </button>
  );
}

/**
 * The pay period, cut at each unlock. Solid is unlocked, the pale run past it
 * is earned and waiting for the next step.
 */
export function Timeline({ unlocked, earned, steps }: { unlocked: number; earned: number; steps: number }) {
  // Past about 60 cuts the gaps would eat the bar.
  const cuts = steps > 1 && steps <= 62 ? steps : 1;
  return (
    <div
      className="timeline"
      role="progressbar"
      aria-label="Pay earned"
      aria-valuenow={Math.round(earned)}
      aria-valuemin={0}
      aria-valuemax={100}
      style={{ "--steps": cuts } as React.CSSProperties}
    >
      <span className="earned" style={{ width: `${earned}%` }} />
      <span className="unlocked" style={{ width: `${unlocked}%` }} />
    </div>
  );
}

export const PanelHead = (p: { icon: ReactNode; title: ReactNode; children?: ReactNode }) => (
  <div className="panel-head">
    <span className="panel-icon" aria-hidden="true">
      {p.icon}
    </span>
    <h2>{p.title}</h2>
    {p.children}
  </div>
);

export const Empty = ({ icon, children }: { icon: ReactNode; children: ReactNode }) => (
  <div className="empty">
    <span aria-hidden="true">{icon}</span>
    <p>{children}</p>
  </div>
);

export const Loading = ({ children }: { children: ReactNode }) => (
  <div className="skeleton" role="status">
    <span className="sr-only">{children}</span>
    <i />
    <i />
    <i />
  </div>
);
