// The employer's team, kept in this browser. The assistant sees names and roles;
// addresses stay here and are filled into the draft afterwards.
import { workerKeyHash } from "./payroll.js";

export type Person = { id: string; name: string; role: string; address: string };

const KEY = "kickback.team";

export function loadTeam(): Person[] {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "[]") as Person[];
  } catch {
    return [];
  }
}

export const saveTeam = (team: Person[]): void => localStorage.setItem(KEY, JSON.stringify(team));

export function newPerson(name: string, role: string, address: string, id: string): Person {
  if (!name.trim()) throw new Error("Enter a name.");
  workerKeyHash(address);
  return { id, name: name.trim().slice(0, 60), role: role.trim().slice(0, 60), address: address.trim() };
}

/** Form rows for a draft: each id looked up in the team. */
export function draftRows(
  payments: { id: string; amount: string }[],
  team: Person[],
): { address: string; amount: string }[] {
  return payments.flatMap((p) => {
    const person = team.find((x) => x.id === p.id);
    return person ? [{ address: person.address, amount: p.amount }] : [];
  });
}
