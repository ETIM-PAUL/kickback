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
import { resolveNetwork, waitForTx, waitUntil } from "./node.js";
import { chainTime } from "./settings.js";
import * as stream from "./stream.js";

// Park pay in the mock yield vault, wait out the cooldown and bring it home,
// on a local devnet. Gated like stream.integration.test.ts.

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();

// A "day" of 20 s: the interval window is 60 s and the cooldown 140 s.
const DAY = 20_000;
const SALARY = 3_100_000_000n;
const PARKED = 1_000_000_000n;
const YIELD = 100_000n;

(canRun ? describe : describe.skip)("Yield vault on a Yaci devnet", () => {
  it("parks pay, waits out the cooldown and returns it with the yield split", async () => {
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
    const worker = await newWallet();
    const kickback = await newWallet();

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
    const balance = async (address: string, unit: string): Promise<bigint> =>
      (await provider.fetchAddressUTxOs(address)).reduce(
        (sum, u) =>
          sum + BigInt(u.output.amount.find((a) => a.unit === unit)?.quantity ?? 0),
        0n,
      );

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

    // --- open a stream that names the vault ----------------------------------
    const vault: stream.Vault = { feeKey: kickback.keyHash };
    const seed = (await provider.fetchAddressUTxOs(employer.address)).find(
      (u) => u.output.amount.length === 1,
    )!;
    const startTime = await chainTime(provider);
    const openHash = await send(
      stream.openParts({
        seed,
        streams: [
          {
            employer: { kind: "key", hash: employer.keyHash },
            worker: worker.keyHash,
            payPolicy,
            payName,
            salary: SALARY,
            startTime,
            endTime: startTime + 31 * DAY,
            dayLength: DAY,
            vault: stream.vaultScriptHash(vault),
          },
        ],
        networkId: 0,
        stakeKeyHash: employer.stakeHash,
      }),
      employer.wallet,
    );
    const fresh = (await provider.fetchUTxOs(openHash)).find(
      (u) => u.input.outputIndex === 0,
    )!;
    const streamAt = fresh.output.address;
    const latestStream = async (hash: string) =>
      (await provider.fetchUTxOs(hash)).find((u) => u.output.address === streamAt)!;

    // --- yield needs a week-long interval ------------------------------------
    await expect(
      builder.build(
        stream.optInYieldParts({
          utxo: fresh,
          amount: PARKED,
          until: (await chainTime(provider)) + 30_000,
          vault,
          networkId: 0,
        }),
        { payer: worker.wallet },
      ),
    ).rejects.toThrow();

    const picked = await latestStream(
      await send(
        stream.setIntervalParts({
          utxo: fresh,
          intervalDays: 7,
          until: stream.intervalDeadline(stream.parseDatum(fresh)),
        }),
        worker.wallet,
      ),
    );

    // --- opt in --------------------------------------------------------------
    const until = (await chainTime(provider)) + 30_000;
    const d = stream.parseDatum(picked);
    const most = stream.maxYield(d, SALARY, until);
    expect(most).toBeGreaterThan(PARKED);
    // One unit past what the next week needs is refused.
    await expect(
      builder.build(
        stream.optInYieldParts({
          utxo: picked,
          amount: most + 1n,
          until,
          vault,
          networkId: 0,
        }),
        { payer: worker.wallet },
      ),
    ).rejects.toThrow();

    const optHash = await send(
      stream.optInYieldParts({ utxo: picked, amount: PARKED, until, vault, networkId: 0 }),
      worker.wallet,
    );
    const parked = await latestStream(optHash);
    expect(stream.parseDatum(parked).yieldPrincipal).toBe(PARKED);
    expect(stream.parseDatum(parked).yieldOptIn).toBe(true);
    expect(
      BigInt(parked.output.amount.find((a) => a.unit === unit)?.quantity ?? 0),
    ).toBe(SALARY - PARKED);
    const vaultAt = stream.vaultAddress(vault, 0);
    const positionOf = async (hash: string) =>
      (await provider.fetchUTxOs(hash)).find((u) => u.output.address === vaultAt)!;
    const opened = await positionOf(optHash);
    expect(stream.parsePosition(opened).principal).toBe(PARKED);
    expect(stream.parsePosition(opened).readyAt).toBeNull();

    // --- a stream with pay in the vault cannot be cancelled ------------------
    await expect(
      builder.build(
        stream.cancelParts({
          utxo: parked,
          until: (await chainTime(provider)) + 30_000,
          workerAddress: worker.address,
        }),
        { payer: employer.wallet },
      ),
    ).rejects.toThrow();

    // --- the employer asks to unstake, and the mock pays some yield ----------
    const requestUntil = (await chainTime(provider)) + 30_000;
    const requestHash = await send(
      stream.requestUnstakeParts({
        positionUtxo: opened,
        vault,
        signer: employer.keyHash,
        until: requestUntil,
        addPay: { unit, amount: YIELD },
      }),
      employer.wallet,
    );
    const waiting = await positionOf(requestHash);
    const readyAt = stream.parsePosition(waiting).readyAt!;
    expect(readyAt).toBeGreaterThanOrEqual(requestUntil + 7 * DAY - 1000);

    // --- too early -----------------------------------------------------------
    const release = (from: number) =>
      stream.returnYieldParts({
        utxo: parked,
        positionUtxo: waiting,
        vault,
        from,
        signer: worker.keyHash,
        workerAddress: worker.address,
        feeAddress: kickback.address,
      });
    await expect(
      builder.build(release(await chainTime(provider)), { payer: employer.wallet }),
    ).rejects.toThrow();

    // --- release -------------------------------------------------------------
    await waitUntil(provider, readyAt + 2000);
    const workerAda = await balance(worker.address, "lovelace");
    const returned = await latestStream(
      await send(release(await chainTime(provider)), worker.wallet),
    );
    const after = stream.parseDatum(returned);
    expect(after.yieldPrincipal).toBe(0n);
    expect(
      BigInt(returned.output.amount.find((a) => a.unit === unit)?.quantity ?? 0),
    ).toBe(SALARY);
    // The worker takes nine tenths of the yield; the fee key one tenth.
    expect(await balance(worker.address, unit)).toBe(90_000n);
    expect(await balance(kickback.address, unit)).toBe(10_000n);
    expect(await balance(worker.address, "lovelace")).toBeGreaterThan(workerAda - 2_000_000n);
    expect((await provider.fetchAddressUTxOs(vaultAt)).length).toBe(0);
  }, 900_000);
});
