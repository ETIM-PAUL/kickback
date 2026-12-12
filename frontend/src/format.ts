/** `amount` smallest units as a decimal figure, without rounding. */
export function units(amount: bigint, decimals = 6): string {
  const scale = 10n ** BigInt(decimals);
  const sign = amount < 0n ? "-" : "";
  const abs = amount < 0n ? -amount : amount;
  const whole = (abs / scale).toLocaleString("en-US");
  const part = (abs % scale).toString().padStart(decimals, "0").replace(/0+$/, "");
  return `${sign}${whole}${part ? `.${part}` : ""}`;
}

export const short = (text: string, head = 12, tail = 6): string =>
  text.length <= head + tail + 1 ? text : `${text.slice(0, head)}…${text.slice(-tail)}`;

/** Wallets and nodes report failures as strings, objects or errors. */
export function reason(e: unknown): string {
  if (typeof e === "string") return e;
  const x = e as { message?: string; info?: string };
  const text = x?.info ?? x?.message ?? JSON.stringify(e);
  // The chain service or the way to it failing, which arrives as a dump of the response.
  if (/"status":\s*(429|50[0-9])\b/.test(text)) {
    return "Could not reach the chain service. Wait a moment and try again.";
  }
  return text.length > 300 ? `${text.slice(0, 300)}…` : text;
}
