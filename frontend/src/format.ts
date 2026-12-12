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
