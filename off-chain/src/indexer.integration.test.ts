import { existsSync } from "node:fs";

import {
  type BuiltTx,
  deserializeAddress,
  ForgeScript,
  MeshWallet,
  mint,
  output,
  type PartEntry,
  resolveScriptHash,
  stringToHex,
  TxBuilder,
  YaciProvider,
} from "@meshsdk/core";
import { config as loadDotenv } from "dotenv";
import { describe, expect, it } from "vitest";

import { hasBundledBlueprint } from "./contract.js";
import { createIndexer } from "./indexer.js";
import { resolveNetwork, waitForTx, waitUntil } from "./node.js";
import { chainTime } from "./settings.js";
import * as stream from "./stream.js";

// List streams by worker and employer and read one's history back from a local
// devnet, through the Blockfrost-style API that Yaci Store serves.

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();

const DAY = 20_000;
const SALARY = 3_100_000_000n;
const BONUS = 310_000_000n;

(canRun ? describe : describe.skip)("Indexer on a Yaci devnet", () => {
  it("lists streams by worker and employer and reads a history", async () => {
    const provider = new YaciProvider(indexerUrl, adminUrl);
    const newWallet = async () => {
      const brewed = MeshWallet.brew();
      const wallet = new MeshWallet({
        networkId: 0,
        fetcher: provider,
        submitter: provider,
        key: {
          type: "mnemonic",
          words: Array.isArray(brewed) ? brewed : String(brewed).split(" "),
        },
      });
      await wallet.init();
      const address = await wallet.getChangeAddress();
      await provider.addressTopup(address, "100");
      await provider.addressTopup(address, "10");
      const { pubKeyHash, stakeCredentialHash } = deserializeAddress(address);
      return { wallet, address, keyHash: pubKeyHash, stakeHash: stakeCredentialHash };
    };
    const employer = await newWallet();
    const ada = await newWallet();
    const tunde = await newWallet();

    const network = await resolveNetwork(
      {
        network: "preview",
        networkId: 0,
        provider: { kind: "yaci", url: indexerUrl, adminUrl },
        mnemonic: [],
      },
      provider,
    );
    const builder = new TxBuilder({ network, provider });
    const send = async (parts: PartEntry[], wallet: MeshWallet): Promise<string> => {
      const built: BuiltTx = await builder.build(parts, { payer: wallet });
      await built.sign();
      await built.submit();
      await waitForTx(provider, built.txHash);
      return built.txHash;
    };

    const payScript = ForgeScript.withOneSignature(employer.address);
    const payPolicy = resolveScriptHash(payScript);
    const payName = stringToHex("USDCx");
    const unit = payPolicy + payName;
    await send(
      [
        mint.native({ script: payScript, assets: { [payName]: 1_000_000_000_000n } }),
        output({ address: employer.address, value: { [unit]: 1_000_000_000_000n } }),
      ],
      employer.wallet,
    );

    // --- two streams from one employer, in one batch -------------------------
    const seed = (await provider.fetchAddressUTxOs(employer.address)).find(
      (u) => u.output.amount.length === 1,
    )!;
    const startTime = await chainTime(provider);
    const base = {
      employer: { kind: "key" as const, hash: employer.keyHash },
      payPolicy,
      payName,
      salary: SALARY,
      startTime,
      endTime: startTime + 31 * DAY,
      dayLength: DAY,
    };
    const openHash = await send(
      stream.openParts({
        seed,
        streams: [
          { ...base, worker: ada.keyHash },
          { ...base, worker: tunde.keyHash },
        ],
        networkId: 0,
        stakeKeyHash: employer.stakeHash,
      }),
      employer.wallet,
    );

    const index = createIndexer({ kind: "blockfrost", url: indexerUrl });

    // --- list ----------------------------------------------------------------
    const everyone = await index.streams({ employer: employer.keyHash });
    expect(everyone).toHaveLength(2);
    const hers = await index.streams({ worker: ada.keyHash });
    expect(hers).toHaveLength(1);
    expect(hers[0]!.held).toBe(SALARY);
    expect(hers[0]!.datum.employer.hash).toBe(employer.keyHash);
    expect(await index.streams({ worker: employer.keyHash })).toHaveLength(0);
    const name = hers[0]!.name;
    expect((await index.stream(name))?.datum.worker).toBe(ada.keyHash);
    expect(await index.stream("00".repeat(32))).toBeNull();

    // --- act on Ada's stream, then read the history --------------------------
    const first = (await provider.fetchUTxOs(openHash)).find(
      (u) => stream.heldTokenName(u) === name,
    )!;
    const next = async (hash: string) =>
      (await provider.fetchUTxOs(hash)).find((u) => u.output.address === first.output.address)!;
    const picked = await next(
      await send(
        stream.setIntervalParts({
          utxo: first,
          intervalDays: 3,
          until: stream.intervalDeadline(stream.parseDatum(first)),
        }),
        ada.wallet,
      ),
    );
    const topped = await next(
      await send(
        stream.topUpParts({
          utxo: picked,
          amount: BONUS,
          until: (await chainTime(provider)) + 30_000,
        }),
        employer.wallet,
      ),
    );
    await waitUntil(provider, startTime + 3 * DAY + 2000);
    const from = await chainTime(provider);
    const claimable = stream.unlocked(stream.parseDatum(topped), from);
    expect(claimable).toBeGreaterThan(0n);
    await send(
      stream.claimParts({
        utxo: topped,
        amount: claimable,
        from,
        employerAddress: employer.address,
      }),
      ada.wallet,
    );

    const events = await index.history(name);
    expect(events.map((e) => e.kind)).toEqual(["open", "interval", "top-up", "claim"]);
    expect(events[0]!.amount).toBe(SALARY);
    expect(events[2]!.amount).toBe(BONUS);
    expect(events[3]!.amount).toBe(claimable);
    expect(events[0]!.txHash).toBe(openHash);
    expect(events[3]!.time).toBeGreaterThan(events[0]!.time);

    // The live view reflects the claim; Tunde's stream is untouched.
    expect((await index.stream(name))!.datum.claimed).toBe(claimable);
    expect((await index.streams({ worker: tunde.keyHash }))[0]!.datum.claimed).toBe(0n);
    expect((await index.history((await index.streams({ worker: tunde.keyHash }))[0]!.name)).map((e) => e.kind)).toEqual(["open"]);
  }, 600_000);
});
