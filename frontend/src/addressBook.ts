// A stream stores only a worker's key hash. Paying them on cancel needs the full
// address their wallet shows, so the addresses typed here are kept in this
// browser. Every one is checked against the stream before use.
import { workerKeyHash } from "./payroll.js";

const KEY = "kickback.addresses";

const read = (): Record<string, string> => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, string>;
  } catch {
    return {};
  }
};

export function remember(addresses: string[]): void {
  const book = read();
  for (const address of addresses) book[workerKeyHash(address)] = address;
  localStorage.setItem(KEY, JSON.stringify(book));
}

export const addressFor = (keyHash: string): string | undefined => read()[keyHash];
