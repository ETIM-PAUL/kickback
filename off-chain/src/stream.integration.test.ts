import { existsSync } from "node:fs";

import {
  type BuiltTx,
  deserializeAddress,
  ForgeScript,
  mint,
  MeshWallet,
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

// Open, set interval, claim, top up and cancel real streams on a local devnet. Gated
// like contract.integration.test.ts: it skips without a devnet.

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();

// A "day" of 20 s gives a 60 s interval window and a first 3-day unlock at 60 s.
const DAY = 20_000;
const SALARY = 3_100_000_000n;
const BONUS = 310_000_000n;

(canRun ? describe : describe.skip)("Streams on a Yaci devnet", () => {
  it("opens a batch, changes an interval, claims, tops up and cancels", async () => {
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
      await provider.addressTopup(address, "200");
      // A second UTxO, so one can serve as collateral.
      await provider.addressTopup(address, "10");
      const { pubKeyHash, stakeCredentialHash } = deserializeAddress(address);
      return { wallet, address, keyHash: pubKeyHash, stakeHash: stakeCredentialHash };
    };
    const employer = await newWallet();
    const worker = await newWallet();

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

    // A stand-in for USDCx.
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

    // --- open: two month-long streams and one that ends after 31 s -----------
    const utxos = await provider.fetchAddressUTxOs(employer.address);
    const seed = utxos.find((u) => u.output.amount.length === 1)!;
    const startTime = await chainTime(provider);
    const base = {
      employer: { kind: "key" as const, hash: employer.keyHash },
      worker: worker.keyHash,
      payPolicy,
      payName,
      salary: SALARY,
      startTime,
      endTime: startTime + 31 * DAY,
      dayLength: DAY,
    };
    const short = { ...base, dayLength: 1000, endTime: startTime + 31_000 };
    const openHash = await send(
      stream.openParts({
        seed,
        streams: [base, base, short],
        networkId: 0,
        stakeKeyHash: employer.stakeHash,
      }),
      employer.wallet,
    );
    const outputs = await provider.fetchUTxOs(openHash);
    const at = (index: number) => outputs.find((u) => u.input.outputIndex === index)!;
    const [monthly, toCancel, brief] = [at(0), at(1), at(2)];
    expect(stream.parseDatum(monthly).salary).toBe(SALARY);

    // --- set interval --------------------------------------------------------
    const datum = stream.parseDatum(monthly);
    const intervalHash = await send(
      stream.setIntervalParts({
        utxo: monthly,
        intervalDays: 3,
        until: stream.intervalDeadline(datum),
      }),
      worker.wallet,
    );
    const next = async (hash: string) =>
      (await provider.fetchUTxOs(hash)).find(
        (u) => u.output.address === monthly.output.address,
      )!;
    const picked = await next(intervalHash);
    expect(stream.parseDatum(picked).intervalDays).toBe(3);

    // --- claim ---------------------------------------------------------------
    await waitUntil(provider, startTime + 3 * DAY + 2000);
    const from = await chainTime(provider);
    const claimable = stream.unlocked(stream.parseDatum(picked), from);
    expect(claimable).toBe(300_000_000n);
    const claim = (amount: bigint) =>
      stream.claimParts({
        utxo: picked,
        amount,
        from,
        employerAddress: employer.address,
      });

    // The validator refuses one unit more than has unlocked.
    await expect(
      builder.build(claim(claimable + 1n), { payer: worker.wallet }),
    ).rejects.toThrow();

    const claimHash = await send(claim(claimable), worker.wallet);
    expect(await balance(worker.address, unit)).toBe(claimable);
    expect(stream.parseDatum(await next(claimHash)).claimed).toBe(claimable);

    // --- the window has closed -----------------------------------------------
    await expect(
      builder.build(
        stream.setIntervalParts({
          utxo: await next(claimHash),
          intervalDays: 7,
          until: (await chainTime(provider)) + 30_000,
        }),
        { payer: worker.wallet },
      ),
    ).rejects.toThrow();

    // --- a stream that has ended takes no more top-ups -----------------------
    await waitUntil(provider, short.endTime + 2000);
    await expect(
      builder.build(
        stream.topUpParts({
          utxo: brief,
          amount: BONUS,
          until: (await chainTime(provider)) + 30_000,
        }),
        { payer: employer.wallet },
      ),
    ).rejects.toThrow();

    // --- a final claim closes the stream and returns the deposit -------------
    const employerAda = await balance(employer.address, "lovelace");
    await send(
      stream.claimParts({
        utxo: brief,
        amount: SALARY,
        from: await chainTime(provider),
        employerAddress: employer.address,
      }),
      worker.wallet,
    );
    expect(await balance(worker.address, unit)).toBe(claimable + SALARY);
    expect(await balance(employer.address, "lovelace")).toBe(
      employerAda + stream.DEFAULT_DEPOSIT,
    );

    // --- top up --------------------------------------------------------------
    const topUpHash = await send(
      stream.topUpParts({
        utxo: toCancel,
        amount: BONUS,
        until: (await chainTime(provider)) + 30_000,
      }),
      employer.wallet,
    );
    const raised = await next(topUpHash);
    expect(stream.parseDatum(raised).topUp).toBe(BONUS);
    expect(stream.parseDatum(raised).endTime).toBe(base.endTime);
    expect(await balance(monthly.output.address, unit)).toBe(
      2n * SALARY - claimable + BONUS,
    );

    // --- cancel --------------------------------------------------------------
    // The worker's share is worked out on salary plus bonus.
    const until = (await chainTime(provider)) + 30_000;
    const payout = stream.cancelPayout(stream.parseDatum(raised), until);
    expect(payout).toBeGreaterThan(0n);
    const before = await balance(worker.address, unit);
    const employerPay = await balance(employer.address, unit);
    await send(
      stream.cancelParts({ utxo: raised, until, workerAddress: worker.address }),
      employer.wallet,
    );
    expect(await balance(worker.address, unit)).toBe(before + payout);
    expect(await balance(employer.address, unit)).toBe(
      employerPay + SALARY + BONUS - payout,
    );

    // Only the stream that is still running holds pay at the script.
    expect(await balance(monthly.output.address, unit)).toBe(SALARY - claimable);
  }, 600_000);
});
