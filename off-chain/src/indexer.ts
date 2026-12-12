// Finding streams and reading their history, without running an indexer of our
// own. Two public APIs are spoken: Koios, and Blockfrost (which a Yaci DevKit
// devnet also serves). Plain `fetch` only, so a frontend can import this.
//
//   const index = createIndexer({ kind: "koios", url: "https://preprod.koios.rest/api/v1" });
//   const mine = await index.streams({ worker: keyHash });
//   const events = await index.history(mine[0].name);
import { deserializeAddress, type UTxO } from "@meshsdk/core";

import {
  parseDatumCbor,
  parsePosition,
  type Position,
  streamPolicyId,
  type StreamDatum,
} from "./stream.js";

export type Api = {
  kind: "koios" | "blockfrost";
  /** The API root, with or without a trailing slash. */
  url: string;
  /** For example `{ project_id: key }` for Blockfrost. */
  headers?: Record<string, string>;
};

/** An output of a transaction, as read from an indexer. */
export type Out = {
  txHash: string;
  index: number;
  address: string;
  amount: { unit: string; quantity: string }[];
  /** Inline datum, CBOR hex. */
  datum?: string;
};

/** A transaction that touched an asset. */
export type ChainTx = {
  hash: string;
  /** POSIX ms of its block. */
  time: number;
  height: number;
  inputs: Out[];
  outputs: Out[];
};

export type StreamRecord = {
  /** The stream token's name, hex: the stream's identity. */
  name: string;
  utxo: UTxO;
  datum: StreamDatum;
  /** Pay token held by the stream right now. */
  held: bigint;
};

export type PositionRecord = { name: string; utxo: UTxO; position: Position };

export type StreamFilter = {
  worker?: string;
  /** The employer's key or script hash. */
  employer?: string;
  pool?: string;
};

export type EventKind =
  | "open"
  | "interval"
  | "claim"
  | "top-up"
  | "advance"
  | "repay"
  | "yield-in"
  | "yield-out"
  | "cancel"
  | "closed";

export type StreamEvent = {
  kind: EventKind;
  txHash: string;
  /** POSIX ms. */
  time: number;
  /** Pay token involved, where there is one. */
  amount?: bigint;
};

/** What one transaction of a stream moved, in pay token. */
export type Entry = {
  kind: EventKind;
  txHash: string;
  /** POSIX ms. */
  time: number;
  /** Net change of the worker's holdings; positive is money received. */
  worker: bigint;
  /** Net change of the employer's holdings; negative is money paid in. */
  employer: bigint;
  /** Advance fee settled by this transaction, out of the worker's pay. */
  fee: bigint;
};

/** A stream's whole record, whether or not it is still open. */
export type StreamAccount = { name: string; datum: StreamDatum; entries: Entry[] };

export type Indexer = {
  /** Every live UTxO holding a token of `policy`, by token name. */
  holders(policy: string): Promise<{ name: string; utxo: UTxO }[]>;
  /** The transactions that touched `unit`, oldest first. */
  txsOf(unit: string): Promise<ChainTx[]>;
  streams(filter?: StreamFilter): Promise<StreamRecord[]>;
  stream(name: string): Promise<StreamRecord | null>;
  history(name: string): Promise<StreamEvent[]>;
  /** The name of every stream token of `policy` ever minted, burned ones too. */
  names(policy: string): Promise<string[]>;
  /** The records of every stream matching `filter`, closed ones included. */
  accounts(filter?: StreamFilter): Promise<StreamAccount[]>;
  /** Vault positions, for the vault whose script hash (and policy) is `vault`. */
  positions(vault: string): Promise<PositionRecord[]>;
};

// --- http --------------------------------------------------------------------

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function request<T>(api: Api, path: string, init?: RequestInit): Promise<T> {
  const url = `${api.url.replace(/\/+$/, "")}/${path}`;
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, {
      ...init,
      headers: { "content-type": "application/json", ...api.headers, ...init?.headers },
    });
    if (res.status === 429 && attempt < 5) {
      await wait(500 * 2 ** attempt);
      continue;
    }
    // Blockfrost's way of saying "none", and Yaci Store's of "no such route".
    if (res.status === 404) return undefined as T;
    if (!res.ok) throw new Error(`${api.kind} ${path}: HTTP ${res.status}`);
    return (await res.json()) as T;
  }
}

/** A GET; `undefined` when the server answers 404. */
const maybe = <T>(api: Api, path: string) => request<T | undefined>(api, path);
const get = async <T>(api: Api, path: string): Promise<T> => (await maybe<T>(api, path)) ?? ([] as T);
const post = <T>(api: Api, path: string, body: unknown) =>
  request<T>(api, path, { method: "POST", body: JSON.stringify(body) });

/** `fn` over `items`, `size` at a time, keeping the order. */
async function mapPool<A, B>(items: A[], size: number, fn: (a: A) => Promise<B>): Promise<B[]> {
  const out: B[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]!);
      }
    }),
  );
  return out;
}

const split = (unit: string) => ({ policy: unit.slice(0, 56), name: unit.slice(56) });

const toUtxo = (o: Out): UTxO => ({
  input: { txHash: o.txHash, outputIndex: o.index },
  output: { address: o.address, amount: o.amount, plutusData: o.datum },
});

// --- Koios -------------------------------------------------------------------

type KoiosOut = {
  value: string;
  tx_hash: string;
  tx_index: number;
  asset_list: { policy_id: string; asset_name: string; quantity: string }[];
  inline_datum: { bytes: string } | null;
  payment_addr?: { bech32: string };
  address?: string;
};

const fromKoios = (o: KoiosOut): Out => ({
  txHash: o.tx_hash,
  index: o.tx_index,
  address: o.payment_addr?.bech32 ?? o.address ?? "",
  amount: [
    { unit: "lovelace", quantity: o.value },
    ...(o.asset_list ?? []).map((a) => ({
      unit: a.policy_id + a.asset_name,
      quantity: String(a.quantity),
    })),
  ],
  datum: o.inline_datum?.bytes,
});

function koios(api: Api): Pick<Indexer, "holders" | "txsOf" | "names"> {
  return {
    async names(policy) {
      const rows = await get<{ asset_name: string }[]>(api, `policy_asset_list?_asset_policy=${policy}`);
      return rows.map((r) => r.asset_name);
    },

    async holders(policy) {
      const rows = await get<{ asset_name: string; quantity: string }[]>(
        api,
        `policy_asset_addresses?_asset_policy=${policy}`,
      );
      const names = [...new Set(rows.filter((r) => BigInt(r.quantity) > 0n).map((r) => r.asset_name))];
      const found: { name: string; utxo: UTxO }[] = [];
      for (let i = 0; i < names.length; i += 40) {
        const batch = names.slice(i, i + 40);
        const utxos = await post<KoiosOut[]>(api, "asset_utxos", {
          _asset_list: batch.map((name) => [policy, name]),
          _extended: true,
        });
        for (const u of utxos) {
          const out = fromKoios(u);
          const held = out.amount.find((a) => a.unit.startsWith(policy));
          if (held) found.push({ name: held.unit.slice(56), utxo: toUtxo(out) });
        }
      }
      return found;
    },

    async txsOf(unit) {
      const { policy, name } = split(unit);
      const list = await get<{ tx_hash: string; block_height: number }[]>(
        api,
        `asset_txs?_asset_policy=${policy}&_asset_name=${name}&_history=true`,
      );
      const hashes = list.map((t) => t.tx_hash);
      const txs: ChainTx[] = [];
      for (let i = 0; i < hashes.length; i += 20) {
        const info = await post<any[]>(api, "tx_info", {
          _tx_hashes: hashes.slice(i, i + 20),
          _inputs: true,
          _assets: true,
          // Without both of these Koios leaves inline datums empty.
          _scripts: true,
          _bytecode: true,
        });
        for (const t of info) {
          txs.push({
            hash: t.tx_hash,
            time: Number(t.tx_timestamp) * 1000,
            height: t.block_height,
            inputs: t.inputs.map(fromKoios),
            outputs: t.outputs.map(fromKoios),
          });
        }
      }
      return txs.sort((a, b) => a.height - b.height || a.time - b.time);
    },
  };
}

// --- Blockfrost (and Yaci Store) ---------------------------------------------

type BfOut = {
  address: string;
  amount: { unit: string; quantity: string }[];
  tx_hash?: string;
  output_index: number;
  inline_datum?: string | null;
  collateral?: boolean;
  reference?: boolean;
};

function blockfrost(api: Api): Pick<Indexer, "holders" | "txsOf" | "names"> {
  /** Tokens of `policy` that still exist. */
  async function liveUnits(policy: string): Promise<string[]> {
    const listed: { asset: string; quantity: string }[] = [];
    for (let page = 1; ; page++) {
      const rows = await maybe<typeof listed>(api, `assets/policy/${policy}?count=100&page=${page}`);
      // Yaci Store has no such route; its mint and burn history says the same.
      if (rows === undefined) return unitsFromHistory(policy);
      listed.push(...rows);
      if (rows.length < 100) break;
    }
    return listed.filter((r) => BigInt(r.quantity) > 0n).map((r) => r.asset);
  }

  /** Every unit of `policy` ever minted, with what is left of it. */
  async function minted(policy: string): Promise<Map<string, bigint>> {
    const listed: { asset: string; quantity: string }[] = [];
    for (let page = 1; ; page++) {
      const rows = await maybe<typeof listed>(api, `assets/policy/${policy}?count=100&page=${page}`);
      if (rows === undefined) return history(policy);
      listed.push(...rows);
      if (rows.length < 100) break;
    }
    return new Map(listed.map((r) => [r.asset, BigInt(r.quantity)]));
  }

  async function unitsFromHistory(policy: string): Promise<string[]> {
    return [...(await history(policy))].filter(([, n]) => n > 0n).map(([unit]) => unit);
  }

  async function history(policy: string): Promise<Map<string, bigint>> {
    const net = new Map<string, bigint>();
    for (let page = 1; ; page++) {
      const rows = await get<{ unit: string; quantity: number | string; mint_type: string }[]>(
        api,
        `assets/policy/${policy}/history?count=100&page=${page}`,
      );
      for (const r of rows) {
        const amount = BigInt(r.quantity);
        const signed = r.mint_type === "BURN" ? -(amount < 0n ? -amount : amount) : amount;
        net.set(r.unit, (net.get(r.unit) ?? 0n) + signed);
      }
      if (rows.length < 100) break;
    }
    return net;
  }

  const out = (txHash: string, o: BfOut): Out => ({
    txHash: o.tx_hash ?? txHash,
    index: o.output_index,
    address: o.address,
    amount: o.amount,
    datum: o.inline_datum ?? undefined,
  });
  return {
    async names(policy) {
      return [...(await minted(policy)).keys()].map((unit) => unit.slice(56));
    },

    async holders(policy) {
      const assets = await liveUnits(policy);
      const found = await mapPool(assets, 4, async (unit) => {
        const holders = await get<{ address: string; quantity: string }[]>(
          api,
          `assets/${unit}/addresses`,
        );
        const where: { name: string; utxo: UTxO }[] = [];
        for (const h of holders) {
          const utxos = await get<BfOut[]>(api, `addresses/${h.address}/utxos/${unit}`);
          for (const u of utxos) {
            where.push({
              name: unit.slice(56),
              utxo: toUtxo(out(u.tx_hash ?? "", { ...u, address: h.address })),
            });
          }
        }
        return where;
      });
      return found.flat();
    },

    async txsOf(unit) {
      const refs: { tx_hash: string; block_height: number; block_time: number }[] = [];
      for (let page = 1; ; page++) {
        const rows = await get<typeof refs>(
          api,
          `assets/${unit}/transactions?order=asc&count=100&page=${page}`,
        );
        refs.push(...rows);
        if (rows.length < 100) break;
      }
      return mapPool(refs, 4, async (r) => {
        const utxos = await get<{ inputs: BfOut[]; outputs: BfOut[] }>(
          api,
          `txs/${r.tx_hash}/utxos`,
        );
        return {
          hash: r.tx_hash,
          time: r.block_time * 1000,
          height: r.block_height,
          inputs: utxos.inputs.filter((i) => !i.collateral && !i.reference).map((i) => out(i.tx_hash ?? "", i)),
          outputs: utxos.outputs.filter((o) => !o.collateral).map((o) => out(r.tx_hash, o)),
        };
      });
    },
  };
}

// --- history -----------------------------------------------------------------

const heldBy = (o: Out, unit: string) => o.amount.some((a) => a.unit === unit);

/** What a transaction did, from the stream's datum before and after it. */
export function classify(
  before: StreamDatum | null,
  after: StreamDatum | null,
  time: number,
): StreamEvent["kind"] | null {
  if (!before) return "open";
  if (!after) return time < before.endTime ? "cancel" : "closed";
  const owed = before.advance ? before.advance.amount + before.advance.fee : 0n;
  if (after.topUp > before.topUp) return "top-up";
  if (!before.advance && after.advance) return "advance";
  if (after.yieldPrincipal > before.yieldPrincipal) return "yield-in";
  if (after.yieldPrincipal < before.yieldPrincipal) return "yield-out";
  if (after.claimed > before.claimed) {
    // Settling an advance and nothing more is a repayment.
    return before.advance && after.claimed - before.claimed === owed ? "repay" : "claim";
  }
  if (after.intervalDays !== before.intervalDays) return "interval";
  return null;
}

const amountOf = (
  kind: EventKind,
  before: StreamDatum | null,
  after: StreamDatum | null,
): bigint | undefined => {
  if (kind === "open") return after?.salary;
  if (!before) return undefined;
  if (kind === "top-up") return after!.topUp - before.topUp;
  if (kind === "advance") return after!.advance!.amount;
  if (kind === "claim" || kind === "repay") return after!.claimed - before.claimed;
  if (kind === "yield-in") return after!.yieldPrincipal;
  if (kind === "yield-out") return before.yieldPrincipal;
  return undefined;
};

/** The events in a stream's transactions, oldest first. */
export function eventsOf(txs: ChainTx[], unit: string): StreamEvent[] {
  const events: StreamEvent[] = [];
  for (const tx of txs) {
    const input = tx.inputs.find((o) => heldBy(o, unit));
    const output = tx.outputs.find((o) => heldBy(o, unit));
    const before = input?.datum ? parseDatumCbor(input.datum) : null;
    const after = output?.datum ? parseDatumCbor(output.datum) : null;
    if (!before && !after) continue;
    const kind = classify(before, after, tx.time);
    if (kind) {
      events.push({ kind, txHash: tx.hash, time: tx.time, amount: amountOf(kind, before, after) });
    }
  }
  return events;
}

const paymentHash = (address: string): string => {
  const parts = deserializeAddress(address);
  return parts.pubKeyHash || parts.scriptHash;
};

/** A stream's record from its transactions; null if it never held a datum. */
export function accountOf(txs: ChainTx[], unit: string, name: string): StreamAccount | null {
  let first: StreamDatum | null = null;
  const entries: Entry[] = [];
  for (const tx of txs) {
    const input = tx.inputs.find((o) => heldBy(o, unit));
    const output = tx.outputs.find((o) => heldBy(o, unit));
    const before = input?.datum ? parseDatumCbor(input.datum) : null;
    const after = output?.datum ? parseDatumCbor(output.datum) : null;
    const datum = before ?? after;
    if (!datum) continue;
    first ??= datum;
    const kind = classify(before, after, tx.time);
    if (!kind) continue;

    const pay = datum.payPolicy + datum.payName;
    const held = (outs: Out[], hash: string) =>
      outs
        .filter((o) => paymentHash(o.address) === hash)
        .reduce((sum, o) => sum + BigInt(o.amount.find((a) => a.unit === pay)?.quantity ?? 0), 0n);
    const moved = (hash: string) => held(tx.outputs, hash) - held(tx.inputs, hash);
    entries.push({
      kind,
      txHash: tx.hash,
      time: tx.time,
      worker: moved(datum.worker),
      employer: moved(datum.employer.hash),
      fee: before?.advance && !after?.advance ? before.advance.fee : 0n,
    });
  }
  return first ? { name, datum: first, entries } : null;
}

// --- the indexer -------------------------------------------------------------

export function createIndexer(api: Api): Indexer {
  const backend = api.kind === "koios" ? koios(api) : blockfrost(api);
  const policy = () => streamPolicyId();
  const record = (h: { name: string; utxo: UTxO }): StreamRecord => {
    const datum = parseDatumCbor(h.utxo.output.plutusData!);
    const unit = datum.payPolicy + datum.payName;
    const held = h.utxo.output.amount.find((a) => a.unit === unit)?.quantity ?? "0";
    return { name: h.name, utxo: h.utxo, datum, held: BigInt(held) };
  };

  return {
    ...backend,

    async streams(filter = {}) {
      const all = (await backend.holders(policy())).filter((h) => h.utxo.output.plutusData);
      return all
        .map(record)
        .filter(
          (r) =>
            (!filter.worker || r.datum.worker === filter.worker) &&
            (!filter.employer || r.datum.employer.hash === filter.employer) &&
            (!filter.pool || r.datum.pool === filter.pool),
        )
        .sort((a, b) => b.datum.startTime - a.datum.startTime);
    },

    async stream(name) {
      return (await this.streams()).find((r) => r.name === name) ?? null;
    },

    async history(name) {
      const unit = policy() + name;
      return eventsOf(await backend.txsOf(unit), unit);
    },

    async accounts(filter = {}) {
      const id = policy();
      const found = await mapPool(await backend.names(id), 4, async (name) =>
        accountOf(await backend.txsOf(id + name), id + name, name),
      );
      return found.filter(
        (a): a is StreamAccount =>
          !!a &&
          (!filter.worker || a.datum.worker === filter.worker) &&
          (!filter.employer || a.datum.employer.hash === filter.employer) &&
          (!filter.pool || a.datum.pool === filter.pool),
      );
    },

    async positions(vault) {
      return (await backend.holders(vault))
        .filter((h) => h.utxo.output.plutusData)
        .map((h) => ({ name: h.name, utxo: h.utxo, position: parsePosition(h.utxo) }));
    },
  };
}
