import { pubKeyAddress, serializeAddressObj, serializeData } from "@meshsdk/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { accountOf, classify, createIndexer, eventsOf } from "./indexer.js";
import {
  datumData,
  streamPolicyId,
  type StreamDatum,
} from "./stream.js";

const day = 86_400_000;
const base: StreamDatum = {
  employer: { kind: "key", hash: "11".repeat(28) },
  worker: "22".repeat(28),
  payPolicy: "55".repeat(28),
  payName: "55534443",
  salary: 3_100_000_000n,
  topUp: 0n,
  startTime: 0,
  endTime: 31 * day,
  dayLength: day,
  intervalDays: 1,
  claimed: 0n,
  advance: null,
  yieldOptIn: false,
  yieldPrincipal: 0n,
  pool: "44".repeat(28),
  vault: "66".repeat(28),
};
const cbor = (d: StreamDatum) => serializeData(datumData(d));

describe("classify", () => {
  const owing = { ...base, advance: { amount: 100n, fee: 2n, dueTime: day } };
  it("names what each change was", () => {
    expect(classify(null, base, 0)).toBe("open");
    expect(classify(base, { ...base, intervalDays: 7 }, 1)).toBe("interval");
    expect(classify(base, { ...base, claimed: 5n }, 1)).toBe("claim");
    expect(classify(base, { ...base, topUp: 5n }, 1)).toBe("top-up");
    expect(classify(base, { ...base, advance: owing.advance }, 1)).toBe("advance");
    expect(classify(base, { ...base, yieldPrincipal: 9n }, 1)).toBe("yield-in");
    expect(classify({ ...base, yieldPrincipal: 9n }, base, 1)).toBe("yield-out");
  });

  it("tells a repayment from a claim that also repays", () => {
    expect(classify(owing, { ...owing, advance: null, claimed: 102n }, 1)).toBe("repay");
    expect(classify(owing, { ...owing, advance: null, claimed: 1_000n }, 1)).toBe("claim");
  });

  it("tells a cancelled stream from one that ran out", () => {
    expect(classify(base, null, 10 * day)).toBe("cancel");
    expect(classify(base, null, 31 * day)).toBe("closed");
  });

  it("sees nothing in a transaction that changed no field", () => {
    expect(classify(base, { ...base }, 1)).toBeNull();
  });
});

describe("eventsOf", () => {
  const unit = streamPolicyId() + "aa";
  const out = (d: StreamDatum | null, hash: string) => ({
    txHash: hash,
    index: 0,
    address: "addr_test1",
    amount: [{ unit: "lovelace", quantity: "3000000" }, { unit, quantity: "1" }],
    datum: d ? cbor(d) : undefined,
  });

  it("reads a stream's life from its transactions", () => {
    const txs = [
      { hash: "t1", time: 1, height: 1, inputs: [], outputs: [out(base, "t1")] },
      {
        hash: "t2",
        time: 2,
        height: 2,
        inputs: [out(base, "t1")],
        outputs: [out({ ...base, topUp: 310n }, "t2")],
      },
      {
        hash: "t3",
        time: 3 * day,
        height: 3,
        inputs: [out({ ...base, topUp: 310n }, "t2")],
        outputs: [out({ ...base, topUp: 310n, claimed: 100n }, "t3")],
      },
      {
        hash: "t4",
        time: 4 * day,
        height: 4,
        inputs: [out({ ...base, topUp: 310n, claimed: 100n }, "t3")],
        outputs: [],
      },
    ];
    expect(eventsOf(txs, unit).map((e) => [e.kind, e.amount])).toEqual([
      ["open", 3_100_000_000n],
      ["top-up", 310n],
      ["claim", 100n],
      ["cancel", undefined],
    ]);
  });
});

describe("Koios backend", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("lists live streams and filters them by worker and employer", async () => {
    const policy = streamPolicyId();
    const mine = { ...base, worker: "aa".repeat(28) };
    const rows = (name: string, datum: StreamDatum) => ({
      tx_hash: "ab".repeat(32),
      tx_index: 0,
      address: "addr_test1stream",
      value: "3000000",
      asset_list: [
        { policy_id: policy, asset_name: name, quantity: "1" },
        { policy_id: datum.payPolicy, asset_name: datum.payName, quantity: "3100000000" },
      ],
      inline_datum: { bytes: cbor(datum) },
    });
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: { body?: string }) => {
      calls.push(url + (init?.body ?? ""));
      const json = (x: unknown) => ({ ok: true, status: 200, json: async () => x });
      if (url.includes("policy_asset_addresses")) {
        return json([
          { asset_name: "01", payment_address: "a", quantity: "1" },
          { asset_name: "02", payment_address: "a", quantity: "1" },
          { asset_name: "03", payment_address: "a", quantity: "0" },
        ]);
      }
      return json([rows("01", base), rows("02", mine)]);
    });
    const index = createIndexer({ kind: "koios", url: "https://koios.test/api/v1/" });

    expect(await index.streams()).toHaveLength(2);
    const found = await index.streams({ worker: mine.worker });
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ name: "02", held: 3_100_000_000n });
    expect(await index.streams({ employer: "99".repeat(28) })).toHaveLength(0);
    expect((await index.stream("01"))?.datum.worker).toBe(base.worker);
    // A burned token (quantity 0) is never asked about.
    expect(calls.some((c) => c.includes(`"${policy}","03"`))).toBe(false);
    expect(calls.some((c) => c.includes(`"${policy}","01"`))).toBe(true);
    expect(calls[0]).toContain("https://koios.test/api/v1/policy_asset_addresses");
  });
});

describe("koios history", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("asks for datum bytes, which Koios otherwise leaves empty", async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (url.includes("tx_info")) {
        bodies.push(JSON.parse(String(init?.body)));
        return new Response("[]");
      }
      return new Response(JSON.stringify([{ tx_hash: "aa", block_height: 1 }]));
    });
    await createIndexer({ kind: "koios", url: "https://koios.test/api/v1" }).txsOf("00".repeat(28));

    expect(bodies[0]).toMatchObject({ _scripts: true, _bytecode: true, _inputs: true });
  });
});

describe("accounts", () => {
  const unit = "aa".repeat(28) + "01";
  const pay = base.payPolicy + base.payName;
  const out = (hash: string, amount: bigint, extra: { unit: string; quantity: string }[] = [], datum?: string) => ({
    txHash: "t",
    index: 0,
    address: serializeAddressObj(pubKeyAddress(hash), 0),
    amount: [{ unit: pay, quantity: String(amount) }, ...extra],
    datum,
  });
  const stream = (d: StreamDatum, held: bigint) =>
    out("77".repeat(28), held, [{ unit, quantity: "1" }], cbor(d));
  const employer = base.employer.hash;
  const worker = base.worker;

  it("counts what each side really paid and received", () => {
    const owing = { ...base, advance: { amount: 100n, fee: 2n, dueTime: day } };
    const account = accountOf(
      [
        // The employer pays 3100 in and gets their change back.
        { hash: "a", time: 1, height: 1, inputs: [out(employer, 5_000n)], outputs: [stream(base, 3_100n), out(employer, 1_900n)] },
        { hash: "b", time: 2, height: 2, inputs: [stream(base, 3_100n)], outputs: [stream(owing, 3_100n), out(worker, 100n)] },
        // 300 unlocked: 102 goes back to the pool, the worker gets the rest.
        { hash: "c", time: 3, height: 3, inputs: [stream(owing, 3_100n), out(worker, 100n)], outputs: [stream({ ...base, claimed: 300n }, 2_800n), out(worker, 298n)] },
      ],
      unit,
      "01",
    )!;
    expect(account.entries.map((e) => [e.kind, e.worker, e.employer, e.fee])).toEqual([
      ["open", 0n, -3_100n, 0n],
      ["advance", 100n, 0n, 0n],
      ["claim", 198n, 0n, 2n],
    ]);
  });
});
