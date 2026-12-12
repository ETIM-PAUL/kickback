// Transaction parts for the stream validator (rules: ../../spec/kickback.md).
// Each function returns parts for a Mesh TxBuilder:
//
//   const built = await builder.build(claimParts({ ... }), { payer: wallet });
//
// No Node-only dependencies, so a frontend can import this.
import {
  applyCborEncoding,
  applyParamsToScript,
  type Data,
  deserializeDatum,
  guard,
  mConStr0,
  mConStr1,
  mint,
  output,
  type PartEntry,
  resolveScriptHash,
  serializeData,
  serializePlutusScript,
  spend,
  type UTxO,
  validity,
} from "@meshsdk/core";
import { blake2b } from "@meshsdk/core-cst";

import { bundledBlueprint } from "./blueprint.generated.js";
import {
  type Approval,
  approvalParts,
  treasuryAddress,
  treasuryHash,
  treasurySpendParts,
} from "./treasury.js";

/** Ada locked with a stream and returned to the employer when it closes. */
export const DEFAULT_DEPOSIT = 3_000_000n;

/**
 * Streams per `openParts` transaction. The minting rule checks each stream
 * against the others, so its cost grows with the square of the batch: 25
 * streams use 83% of a transaction's memory budget and 50 exceed it. Split
 * larger payrolls.
 */
export const MAX_BATCH = 20;

export type Credential = { kind: "key" | "script"; hash: string };

export type Advance = { amount: bigint; fee: bigint; dueTime: number };

export type StreamDatum = {
  employer: Credential;
  /** Worker's payment key hash. */
  worker: string;
  payPolicy: string;
  /** Pay token asset name, hex. */
  payName: string;
  salary: bigint;
  topUp: bigint;
  /** POSIX milliseconds, like every time here. */
  startTime: number;
  endTime: number;
  dayLength: number;
  intervalDays: number;
  claimed: bigint;
  advance: Advance | null;
  yieldOptIn: boolean;
  yieldPrincipal: bigint;
  pool: string;
  vault: string;
};

export type NewStream = Pick<
  StreamDatum,
  "worker" | "payPolicy" | "payName" | "salary" | "startTime" | "endTime" | "dayLength"
> & { employer: Credential; pool?: string; vault?: string };

// --- schedule (mirrors on-chain/lib/kickback/schedule.ak) --------------------

export const total = (d: StreamDatum): bigint => d.salary + d.topUp;

export function accrued(d: StreamDatum, now: number): bigint {
  if (now <= d.startTime) return 0n;
  if (now >= d.endTime) return total(d);
  return (total(d) * BigInt(now - d.startTime)) / BigInt(d.endTime - d.startTime);
}

export function unlocked(d: StreamDatum, now: number): bigint {
  const step = d.intervalDays * d.dayLength;
  if (now >= d.endTime) return total(d);
  if (now < d.startTime + step) return 0n;
  return accrued(d, d.startTime + Math.floor((now - d.startTime) / step) * step);
}

/** When an advance taken at `now` falls due (mirrors `next_unlock`). */
export function nextUnlock(d: StreamDatum, now: number): number {
  const step = d.intervalDays * d.dayLength;
  const next = d.startTime + (Math.floor((now - d.startTime) / step) + 1) * step;
  return Math.min(next, d.endTime);
}

/** The pool's minimum fee: 2%, rounded up. */
export const advanceFee = (amount: bigint): bigint => (amount + 49n) / 50n;

/** The largest advance `d` allows at `now`: loan plus fee fits what has accrued
 * but not unlocked. Zero while an advance is open or after the period. */
export function maxAdvance(d: StreamDatum, now: number): bigint {
  if (d.advance || now >= d.endTime) return 0n;
  const open = unlocked(d, now);
  const room = accrued(d, now) - (d.claimed > open ? d.claimed : open);
  if (room <= 0n) return 0n;
  let amount = (room * 50n) / 51n;
  while (amount + 1n + advanceFee(amount + 1n) <= room) amount += 1n;
  return amount;
}

const owed = (d: StreamDatum): bigint =>
  d.advance ? d.advance.amount + d.advance.fee : 0n;

// --- script ------------------------------------------------------------------

export function streamScript() {
  const validator = bundledBlueprint?.validators.find(
    (v) => v.title === "stream.stream.spend",
  );
  if (!validator) {
    throw new Error("No stream validator bundled: run `just build` first.");
  }
  return { code: applyCborEncoding(validator.compiledCode), version: "V3" as const };
}

export function streamPolicyId(): string {
  return resolveScriptHash(streamScript().code, "V3");
}

export type Pool = {
  /** Key hash that may withdraw. */
  operator: string;
  payPolicy: string;
  payName: string;
};

export function poolScript(p: Pool) {
  const validator = bundledBlueprint?.validators.find(
    (v) => v.title === "advance_pool.advance_pool.spend",
  );
  if (!validator) {
    throw new Error("No pool validator bundled: run `just build` first.");
  }
  const code = applyParamsToScript(validator.compiledCode, [
    streamPolicyId(),
    p.operator,
    p.payPolicy,
    p.payName,
  ]);
  return { code, version: "V3" as const };
}

/** What a stream stores in `pool`. */
export const poolScriptHash = (p: Pool): string =>
  resolveScriptHash(poolScript(p).code, "V3");

export function poolAddress(p: Pool, networkId: number): string {
  return serializePlutusScript(poolScript(p), undefined, networkId).address;
}

/** The stream address, delegating to the employer's stake credential when given. */
export function streamAddress(
  networkId: number,
  stakeHash?: string,
  stakeIsScript = false,
): string {
  return serializePlutusScript(streamScript(), stakeHash, networkId, stakeIsScript)
    .address;
}

const outRefData = (txHash: string, index: number): Data => mConStr0([txHash, index]);

/** Stream token name for the output at `index`, as the validator derives it. */
export function streamTokenName(
  seed: { txHash: string; outputIndex: number },
  index: number,
): string {
  const cbor = serializeData(outRefData(seed.txHash, seed.outputIndex));
  const suffix = index.toString(16).padStart(4, "0");
  // blake2b-256 of the seed reference as Plutus data, then the output index.
  return blake2b.hash((cbor + suffix) as Parameters<typeof blake2b.hash>[0], 32);
}

// --- datum -------------------------------------------------------------------

const credentialData = (c: Credential): Data =>
  c.kind === "key" ? mConStr0([c.hash]) : mConStr1([c.hash]);

export function datumData(d: StreamDatum): Data {
  return mConStr0([
    credentialData(d.employer),
    d.worker,
    d.payPolicy,
    d.payName,
    d.salary,
    d.topUp,
    d.startTime,
    d.endTime,
    d.dayLength,
    d.intervalDays,
    d.claimed,
    d.advance
      ? mConStr0([mConStr0([d.advance.amount, d.advance.fee, d.advance.dueTime])])
      : mConStr1([]),
    d.yieldOptIn ? mConStr1([]) : mConStr0([]),
    d.yieldPrincipal,
    d.pool,
    d.vault,
  ]);
}

export function parseDatum(utxo: UTxO): StreamDatum {
  const cbor = utxo.output.plutusData;
  if (!cbor) throw new Error("The stream UTxO has no inline datum.");
  return parseDatumCbor(cbor);
}

/** A stream datum from its CBOR, hex. */
export function parseDatumCbor(cbor: string): StreamDatum {
  const f = deserializeDatum<any>(cbor).fields;
  const int = (x: any) => BigInt(x.int);
  const advance = Number(f[11].constructor) === 0 ? f[11].fields[0].fields : null;
  return {
    employer: {
      kind: Number(f[0].constructor) === 0 ? "key" : "script",
      hash: f[0].fields[0].bytes,
    },
    worker: f[1].bytes,
    payPolicy: f[2].bytes,
    payName: f[3].bytes,
    salary: int(f[4]),
    topUp: int(f[5]),
    startTime: Number(f[6].int),
    endTime: Number(f[7].int),
    dayLength: Number(f[8].int),
    intervalDays: Number(f[9].int),
    claimed: int(f[10]),
    advance: advance
      ? { amount: int(advance[0]), fee: int(advance[1]), dueTime: Number(advance[2].int) }
      : null,
    yieldOptIn: Number(f[12].constructor) === 1,
    yieldPrincipal: int(f[13]),
    pool: f[14].bytes,
    vault: f[15].bytes,
  };
}

// --- helpers -----------------------------------------------------------------

const quantity = (utxo: UTxO, unit: string): bigint =>
  BigInt(utxo.output.amount.find((a) => a.unit === unit)?.quantity ?? 0);

/** The name of the stream token held by a UTxO. */
export function heldTokenName(utxo: UTxO): string {
  const policy = streamPolicyId();
  const asset = utxo.output.amount.find((a) => a.unit.startsWith(policy));
  if (!asset) throw new Error("This UTxO holds no stream token.");
  return asset.unit.slice(policy.length);
}

function spendStream(utxo: UTxO, redeemer: Data): PartEntry {
  return spend.plutus({ utxo, script: streamScript(), redeemer: { data: redeemer } });
}

function burn(utxo: UTxO): PartEntry {
  return mint.plutus({
    script: streamScript(),
    redeemer: { data: mConStr1([]) },
    assets: { [heldTokenName(utxo)]: -1n },
  });
}

/** The output that returns to the script, holding `pay` of the pay token. */
function continuation(utxo: UTxO, next: StreamDatum, pay: bigint): PartEntry {
  const value: Record<string, bigint> = {
    lovelace: quantity(utxo, "lovelace"),
    [streamPolicyId() + heldTokenName(utxo)]: 1n,
  };
  if (pay > 0n) value[next.payPolicy + next.payName] = pay;
  return output({
    address: utxo.output.address,
    value,
    datum: { type: "inline", data: datumData(next) },
  });
}

/** Check that `approval` is the stream's employer, and return it. */
function treasuryOf<A extends Approval>(d: StreamDatum, approval: A | undefined): A {
  if (!approval || treasuryHash(approval.treasury) !== d.employer.hash) {
    throw new Error("This stream's employer is a treasury: pass its approval.");
  }
  return approval;
}

function repayment(d: StreamDatum, poolAddress: string | undefined): PartEntry {
  if (owed(d) === 0n) return false;
  if (!poolAddress) throw new Error("An advance is open: pass the pool address.");
  return output({
    address: poolAddress,
    value: { [d.payPolicy + d.payName]: owed(d) },
  });
}

// --- transactions ------------------------------------------------------------

/**
 * Open one stream per entry, in one transaction. `seed` is a UTxO of the payer,
 * or one of the treasury's `funds`, spent to make the token names unique. The
 * streams must be the first outputs, so build these parts before adding any
 * other output.
 */
export function openParts(p: {
  seed: UTxO;
  streams: NewStream[];
  networkId: number;
  stakeKeyHash?: string;
  deposit?: bigint;
  /** For streams a treasury pays: its approval and the UTxOs that fund them. */
  treasury?: Approval & { funds: UTxO[] };
}): PartEntry[] {
  if (p.streams.length > MAX_BATCH) {
    throw new Error(`Open at most ${MAX_BATCH} streams per transaction.`);
  }
  const policy = streamPolicyId();
  const names = p.streams.map((_, i) => streamTokenName(p.seed.input, i));
  const employers = new Set(
    p.streams.filter((s) => s.employer.kind === "key").map((s) => s.employer.hash),
  );
  const deposit = p.deposit ?? DEFAULT_DEPOSIT;
  const shared = p.treasury && treasuryHash(p.treasury.treasury);
  if (p.streams.some((s) => s.employer.kind === "script" && s.employer.hash !== shared)) {
    throw new Error("A treasury stream needs that treasury's approval and funds.");
  }
  const address = shared
    ? streamAddress(p.networkId, shared, true)
    : streamAddress(p.networkId, p.stakeKeyHash);
  const seedIsShared = p.treasury?.funds.some(
    (u) =>
      u.input.txHash === p.seed.input.txHash &&
      u.input.outputIndex === p.seed.input.outputIndex,
  );
  // What the treasury puts into the streams.
  const pays: Record<string, bigint> = {};
  for (const s of p.streams) {
    if (s.employer.kind !== "script") continue;
    const unit = s.payPolicy + s.payName;
    pays[unit] = (pays[unit] ?? 0n) + s.salary;
    pays.lovelace = (pays.lovelace ?? 0n) + deposit;
  }
  const outputs = p.streams.map((s, i) =>
    output({
      address,
      value: {
        lovelace: deposit,
        [s.payPolicy + s.payName]: s.salary,
        [policy + names[i]]: 1n,
      },
      datum: {
        type: "inline",
        data: datumData({
          ...s,
          topUp: 0n,
          intervalDays: 1,
          claimed: 0n,
          advance: null,
          yieldOptIn: false,
          yieldPrincipal: 0n,
          pool: s.pool ?? "",
          vault: s.vault ?? "",
        }),
      },
    }),
  );
  return [
    ...outputs,
    p.treasury
      ? [
          treasurySpendParts({ ...p.treasury, pays, networkId: p.networkId }),
          approvalParts(p.treasury),
        ]
      : false,
    !seedIsShared && spend.pubKey({ utxo: p.seed }),
    mint.plutus({
      script: streamScript(),
      redeemer: {
        data: mConStr0([outRefData(p.seed.input.txHash, p.seed.input.outputIndex)]),
      },
      assets: Object.fromEntries(names.map((n) => [n, 1n])),
    }),
    [...employers].map((keyHash) => guard.pubKey({ keyHash })),
  ];
}

/** The latest time a `SetInterval` transaction may be valid until. */
export const intervalDeadline = (d: StreamDatum): number =>
  d.startTime + 3 * d.dayLength - 1000;

export function setIntervalParts(p: {
  utxo: UTxO;
  intervalDays: 1 | 3 | 7 | 14;
  /** POSIX ms, before `intervalDeadline` of the datum. */
  until: number;
}): PartEntry[] {
  const d = parseDatum(p.utxo);
  const next = {
    ...d,
    intervalDays: p.intervalDays,
    yieldOptIn: d.yieldOptIn && p.intervalDays >= 7,
  };
  return [
    spendStream(p.utxo, mConStr0([p.intervalDays])),
    continuation(p.utxo, next, quantity(p.utxo, d.payPolicy + d.payName)),
    guard.pubKey({ keyHash: d.worker }),
    validity({ until: p.until }),
  ];
}

export function claimParts(p: {
  utxo: UTxO;
  amount: bigint;
  /** POSIX ms the transaction is valid from; unlocked pay is read at it. */
  from: number;
  /** Where the deposit goes if this claim closes the stream. */
  employerAddress: string;
  poolAddress?: string;
}): PartEntry[] {
  const d = parseDatum(p.utxo);
  const claimed = d.claimed + p.amount;
  const final = claimed === total(d);
  const held = quantity(p.utxo, d.payPolicy + d.payName);
  return [
    spendStream(p.utxo, mConStr1([p.amount])),
    final
      ? [
          burn(p.utxo),
          output({
            address: p.employerAddress,
            value: { lovelace: quantity(p.utxo, "lovelace") },
          }),
        ]
      : continuation(p.utxo, { ...d, claimed, advance: null }, held - p.amount),
    repayment(d, p.poolAddress),
    guard.pubKey({ keyHash: d.worker }),
    validity({ from: p.from }),
  ];
}

/** Add `amount` of pay to a running stream. The end date does not change. */
export function topUpParts(p: {
  utxo: UTxO;
  amount: bigint;
  /** POSIX ms the transaction is valid until, before the stream's end. */
  until: number;
  /** For a treasury stream: its approval and the UTxOs that fund the top-up. */
  treasury?: Approval & { funds: UTxO[] };
}): PartEntry[] {
  const d = parseDatum(p.utxo);
  const unit = d.payPolicy + d.payName;
  const held = quantity(p.utxo, unit);
  let authorize: PartEntry;
  if (d.employer.kind === "key") {
    authorize = guard.pubKey({ keyHash: d.employer.hash });
  } else {
    const approval = treasuryOf(d, p.treasury);
    authorize = [
      treasurySpendParts({ ...approval, pays: { [unit]: p.amount } }),
      approvalParts(approval),
    ];
  }
  return [
    spendStream(p.utxo, { alternative: 2, fields: [p.amount] }),
    continuation(p.utxo, { ...d, topUp: d.topUp + p.amount }, held + p.amount),
    authorize,
    validity({ until: p.until }),
  ];
}

// A lower bound inside a slot is moved to the slot's edge, which would change
// how much has accrued. Slots start on whole seconds.
const wholeSecond = (time: number): number => Math.floor(time / 1000) * 1000;

/**
 * Borrow `amount` from the stream's pool, at most `maxAdvance(datum, from)`. The
 * borrowed pay arrives as the payer's change.
 */
export function takeAdvanceParts(p: {
  utxo: UTxO;
  amount: bigint;
  /** POSIX ms the transaction is valid from; accrued pay is read at it. */
  from: number;
  /** A pool UTxO holding at least `amount`. */
  poolUtxo: UTxO;
  pool: Pool;
}): PartEntry[] {
  const d = parseDatum(p.utxo);
  const from = wholeSecond(p.from);
  const fee = advanceFee(p.amount);
  const unit = d.payPolicy + d.payName;
  const left = quantity(p.poolUtxo, unit) - p.amount;
  if (left < 0n) throw new Error("This pool UTxO holds less than the advance.");

  const rest: Record<string, bigint> = {};
  for (const a of p.poolUtxo.output.amount) {
    const kept = a.unit === unit ? left : BigInt(a.quantity);
    if (kept > 0n) rest[a.unit] = kept;
  }
  return [
    spendStream(p.utxo, { alternative: 4, fields: [p.amount, fee] }),
    continuation(
      p.utxo,
      { ...d, advance: { amount: p.amount, fee, dueTime: nextUnlock(d, from) } },
      quantity(p.utxo, unit),
    ),
    spend.plutus({
      utxo: p.poolUtxo,
      script: poolScript(p.pool),
      redeemer: { data: mConStr0([]) },
    }),
    output({ address: p.poolUtxo.output.address, value: rest }),
    guard.pubKey({ keyHash: d.worker }),
    validity({ from }),
  ];
}

/** Settle an advance that is due. Anyone may send this. */
export function repayParts(p: {
  utxo: UTxO;
  /** POSIX ms the transaction is valid from, at or after the due time. */
  from: number;
  poolAddress: string;
}): PartEntry[] {
  const d = parseDatum(p.utxo);
  if (!d.advance) throw new Error("This stream has no open advance.");
  const held = quantity(p.utxo, d.payPolicy + d.payName);
  return [
    spendStream(p.utxo, { alternative: 5, fields: [] }),
    continuation(
      p.utxo,
      { ...d, claimed: d.claimed + owed(d), advance: null },
      held - owed(d),
    ),
    repayment(d, p.poolAddress),
    validity({ from: wholeSecond(p.from) }),
  ];
}

/** Add `amount` of pay token to the pool. Anyone may. */
export function depositParts(p: {
  pool: Pool;
  amount: bigint;
  networkId: number;
}): PartEntry[] {
  return [
    output({
      address: poolAddress(p.pool, p.networkId),
      value: { [p.pool.payPolicy + p.pool.payName]: p.amount },
    }),
  ];
}

/** The operator takes a whole pool UTxO back, as the payer's change. */
export function withdrawParts(p: { pool: Pool; poolUtxo: UTxO }): PartEntry[] {
  return [
    spend.plutus({
      utxo: p.poolUtxo,
      script: poolScript(p.pool),
      redeemer: { data: mConStr1([]) },
    }),
    guard.pubKey({ keyHash: p.pool.operator }),
  ];
}

/** What `cancelParts` must pay the worker if valid until `until`. */
export function cancelPayout(d: StreamDatum, until: number): bigint {
  const due = accrued(d, until) - d.claimed - owed(d);
  return due > 0n ? due : 0n;
}

export function cancelParts(p: {
  utxo: UTxO;
  /** POSIX ms the transaction is valid until; accrued pay is read at it. */
  until: number;
  workerAddress: string;
  poolAddress?: string;
  /** For a treasury stream. The rest of the stream goes back to the treasury. */
  treasury?: Approval;
}): PartEntry[] {
  const d = parseDatum(p.utxo);
  const due = cancelPayout(d, p.until);
  const unit = d.payPolicy + d.payName;
  let authorize: PartEntry;
  if (d.employer.kind === "key") {
    // The payer is the employer, so the rest arrives as change.
    authorize = guard.pubKey({ keyHash: d.employer.hash });
  } else {
    const approval = treasuryOf(d, p.treasury);
    const rest = quantity(p.utxo, unit) - due - owed(d);
    const value: Record<string, bigint> = { lovelace: quantity(p.utxo, "lovelace") };
    if (rest > 0n) value[unit] = rest;
    authorize = [
      output({
        address: treasuryAddress(approval.treasury, approval.networkId),
        value,
      }),
      approvalParts(approval),
    ];
  }
  return [
    spendStream(p.utxo, { alternative: 3, fields: [] }),
    burn(p.utxo),
    due > 0n &&
      output({
        address: p.workerAddress,
        value: { lovelace: 1_500_000n, [d.payPolicy + d.payName]: due },
      }),
    repayment(d, p.poolAddress),
    authorize,
    validity({ until: p.until }),
  ];
}

// --- yield vault (mock) ------------------------------------------------------

/** Days a position waits between asking to unstake and being released. */
export const COOLDOWN_DAYS = 7;
/** Ada the worker locks with a position, returned on release. */
const POSITION_ADA = 3_000_000n;

export type Vault = {
  /** Key hash of the fee key, which receives a tenth of the yield. */
  feeKey: string;
};

export type Position = {
  streamName: string;
  worker: string;
  employer: Credential;
  principal: bigint;
  cooldown: number;
  /** When unstaking completes; null until it is requested. */
  readyAt: number | null;
};

export function vaultScript(v: Vault) {
  const validator = bundledBlueprint?.validators.find(
    (x) => x.title === "yield_vault.yield_vault.spend",
  );
  if (!validator) {
    throw new Error("No vault validator bundled: run `just build` first.");
  }
  const code = applyParamsToScript(validator.compiledCode, [streamPolicyId(), v.feeKey]);
  return { code, version: "V3" as const };
}

/** What a stream stores in `vault`, and the policy of its position tokens. */
export const vaultScriptHash = (v: Vault): string =>
  resolveScriptHash(vaultScript(v).code, "V3");

export function vaultAddress(v: Vault, networkId: number): string {
  return serializePlutusScript(vaultScript(v), undefined, networkId).address;
}

export function positionData(p: Position): Data {
  return mConStr0([
    p.streamName,
    p.worker,
    credentialData(p.employer),
    p.principal,
    p.cooldown,
    p.readyAt === null ? mConStr1([]) : mConStr0([p.readyAt]),
  ]);
}

export function parsePosition(utxo: UTxO): Position {
  const cbor = utxo.output.plutusData;
  if (!cbor) throw new Error("The position UTxO has no inline datum.");
  const f = deserializeDatum<any>(cbor).fields;
  return {
    streamName: f[0].bytes,
    worker: f[1].bytes,
    employer: {
      kind: Number(f[2].constructor) === 0 ? "key" : "script",
      hash: f[2].fields[0].bytes,
    },
    principal: BigInt(f[3].int),
    cooldown: Number(f[4].int),
    readyAt: Number(f[5].constructor) === 0 ? Number(f[5].fields[0].int) : null,
  };
}

/** The largest `amount` that `optInYieldParts` accepts if valid until `until`. */
export function maxYield(d: StreamDatum, held: bigint, until: number): bigint {
  const needed = accrued(d, until + COOLDOWN_DAYS * d.dayLength) - d.claimed;
  const free = held - (needed > 0n ? needed : 0n);
  return free > 0n ? free : 0n;
}

/** The share of yield a release pays the worker and the fee key. */
export function yieldSplit(earned: bigint): { worker: bigint; fee: bigint } {
  const fee = earned / 10n;
  return { worker: earned - fee, fee };
}

const checkVault = (d: StreamDatum, vault: Vault): string => {
  const hash = vaultScriptHash(vault);
  if (d.vault !== hash) throw new Error("This stream was opened for another vault.");
  return hash;
};

/**
 * Move `amount` of the stream's pay into the vault. The worker's wallet adds the
 * ada for the position, returned when it is released.
 */
export function optInYieldParts(p: {
  utxo: UTxO;
  amount: bigint;
  /** POSIX ms the transaction is valid until; the cooldown is counted from it. */
  until: number;
  vault: Vault;
  networkId: number;
}): PartEntry[] {
  const d = parseDatum(p.utxo);
  const vault = checkVault(d, p.vault);
  const unit = d.payPolicy + d.payName;
  const name = heldTokenName(p.utxo);
  const held = quantity(p.utxo, unit);
  const position: Position = {
    streamName: name,
    worker: d.worker,
    employer: d.employer,
    principal: p.amount,
    cooldown: COOLDOWN_DAYS * d.dayLength,
    readyAt: null,
  };
  return [
    spendStream(p.utxo, { alternative: 6, fields: [p.amount] }),
    continuation(
      p.utxo,
      { ...d, yieldOptIn: true, yieldPrincipal: p.amount },
      held - p.amount,
    ),
    mint.plutus({
      script: vaultScript(p.vault),
      redeemer: { data: mConStr0([]) },
      assets: { [name]: 1n },
    }),
    output({
      address: vaultAddress(p.vault, p.networkId),
      value: { lovelace: POSITION_ADA, [unit]: p.amount, [vault + name]: 1n },
      datum: { type: "inline", data: positionData(position) },
    }),
    guard.pubKey({ keyHash: d.worker }),
    validity({ until: p.until }),
  ];
}

/**
 * Start the cooldown. `signer` is the worker's key hash, or the employer's if it
 * is a key. `addPay` tops the position up: how the mock vault pays yield.
 */
export function requestUnstakeParts(p: {
  positionUtxo: UTxO;
  vault: Vault;
  signer: string;
  until: number;
  /** Pay token (policy + name, hex) and amount added to the position. */
  addPay?: { unit: string; amount: bigint };
}): PartEntry[] {
  const position = parsePosition(p.positionUtxo);
  const until = wholeSecond(p.until);
  const value: Record<string, bigint> = {};
  for (const a of p.positionUtxo.output.amount) value[a.unit] = BigInt(a.quantity);
  if (p.addPay) value[p.addPay.unit] = (value[p.addPay.unit] ?? 0n) + p.addPay.amount;
  return [
    spend.plutus({
      utxo: p.positionUtxo,
      script: vaultScript(p.vault),
      redeemer: { data: mConStr0([]) },
    }),
    output({
      address: p.positionUtxo.output.address,
      value,
      datum: {
        type: "inline",
        data: positionData({ ...position, readyAt: until + position.cooldown }),
      },
    }),
    guard.pubKey({ keyHash: p.signer }),
    // The cooldown counts from the upper bound, so the vault caps how far it may
    // lie from the lower one (one hour). Start five minutes back.
    validity({ from: until - 300_000, until }),
  ];
}

/**
 * Bring a released position home: the principal returns to the stream, the
 * worker gets the ada and nine tenths of the yield, the fee key the rest.
 */
export function returnYieldParts(p: {
  utxo: UTxO;
  positionUtxo: UTxO;
  vault: Vault;
  /** POSIX ms the transaction is valid from, at or after the position's `readyAt`. */
  from: number;
  /** The worker's key hash, or the employer's if it is a key. */
  signer: string;
  workerAddress: string;
  feeAddress: string;
}): PartEntry[] {
  const d = parseDatum(p.utxo);
  checkVault(d, p.vault);
  const position = parsePosition(p.positionUtxo);
  const unit = d.payPolicy + d.payName;
  const inVault = quantity(p.positionUtxo, unit);
  const { worker, fee } = yieldSplit(inVault - position.principal);
  const workerValue: Record<string, bigint> = {
    lovelace: quantity(p.positionUtxo, "lovelace"),
  };
  if (worker > 0n) workerValue[unit] = worker;
  return [
    spendStream(p.utxo, { alternative: 7, fields: [] }),
    continuation(
      p.utxo,
      { ...d, yieldPrincipal: 0n },
      quantity(p.utxo, unit) + position.principal,
    ),
    spend.plutus({
      utxo: p.positionUtxo,
      script: vaultScript(p.vault),
      redeemer: { data: mConStr1([]) },
    }),
    mint.plutus({
      script: vaultScript(p.vault),
      redeemer: { data: mConStr1([]) },
      assets: { [position.streamName]: -1n },
    }),
    output({ address: p.workerAddress, value: workerValue }),
    fee > 0n && output({ address: p.feeAddress, value: { [unit]: fee } }),
    guard.pubKey({ keyHash: p.signer }),
    validity({ from: wholeSecond(p.from) }),
  ];
}
