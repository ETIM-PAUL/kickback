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
import * as dao from "./treasury.js";

// A 2-of-3 treasury opens, tops up and cancels streams on a local devnet. Gated
// like the other integration tests: it skips without a devnet.

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();

const DAY = 20_000;
const SALARY = 3_100_000_000n;
const BONUS = 310_000_000n;
const FUNDS = 10_000_000_000n;

(canRun ? describe : describe.skip)("A 2-of-3 treasury on a Yaci devnet", () => {
  it("opens, tops up and cancels with two signatures", async () => {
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
      return { wallet, address, keyHash: deserializeAddress(address).pubKeyHash };
    };
    const a = await newWallet();
    const b = await newWallet();
    const c = await newWallet();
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

    /** The first member pays the fee; all listed members sign. */
    const send = async (
      parts: PartEntry[],
      ...members: { wallet: MeshWallet }[]
    ): Promise<string> => {
      const built: BuiltTx = await builder.build(parts, { payer: members[0]!.wallet });
      await built.sign({ signers: members.map((m) => m.wallet) });
      await built.submit();
      await waitForTx(provider, built.txHash);
      return built.txHash;
    };

    const treasury: dao.Treasury = {
      required: 2,
      members: [a.keyHash, b.keyHash, c.keyHash],
    };
    const approval = (...members: { keyHash: string }[]) => ({
      treasury,
      signers: members.map((m) => m.keyHash),
      networkId: 0 as const,
    });
    const home = dao.treasuryAddress(treasury, 0);
    const funds = () => provider.fetchAddressUTxOs(home);
    const balance = async (address: string, unit: string): Promise<bigint> =>
      (await provider.fetchAddressUTxOs(address)).reduce(
        (sum, u) =>
          sum + BigInt(u.output.amount.find((x) => x.unit === unit)?.quantity ?? 0),
        0n,
      );

    // --- fund and register the treasury --------------------------------------
    await provider.addressTopup(home, "100");
    const payScript = ForgeScript.withOneSignature(a.address);
    const payPolicy = resolveScriptHash(payScript);
    const payName = stringToHex("USDCx");
    const unit = payPolicy + payName;
    await send(
      [
        mint.native({ script: payScript, assets: { [payName]: FUNDS } }),
        output({ address: home, value: { lovelace: 5_000_000n, [unit]: FUNDS } }),
      ],
      a,
    );
    await send(dao.registerTreasuryParts(approval(a, b)), a, b);
    const ada = await balance(home, "lovelace");

    // --- open: one running stream and one that ends after 31 s ---------------
    const startTime = await chainTime(provider);
    const base = {
      employer: { kind: "script" as const, hash: dao.treasuryHash(treasury) },
      worker: worker.keyHash,
      payPolicy,
      payName,
      salary: SALARY,
      startTime,
      endTime: startTime + 31 * DAY,
      dayLength: DAY,
    };
    const short = { ...base, dayLength: 1000, endTime: startTime + 31_000 };
    const open = async (signers: { keyHash: string }[]) => {
      const utxos = await funds();
      return stream.openParts({
        seed: utxos[0]!,
        streams: [base, short],
        networkId: 0,
        treasury: { ...approval(...signers), funds: utxos },
      });
    };

    // One member's signature is not enough for the ledger.
    const lone = await open([a, b]);
    await expect(
      builder.build(lone, { payer: a.wallet }).then(async (built) => {
        await built.sign({ signers: [a.wallet] });
        await built.submit();
      }),
    ).rejects.toThrow();

    const openHash = await send(await open([a, b]), a, b);
    const outputs = await provider.fetchUTxOs(openHash);
    const at = (index: number) => outputs.find((u) => u.input.outputIndex === index)!;
    const [running, brief] = [at(0), at(1)];
    expect(await balance(home, unit)).toBe(FUNDS - 2n * SALARY);

    // --- top up, signed by a different pair ----------------------------------
    const topUpHash = await send(
      stream.topUpParts({
        utxo: running,
        amount: BONUS,
        until: (await chainTime(provider)) + 30_000,
        treasury: { ...approval(b, c), funds: await funds() },
      }),
      b,
      c,
    );
    const raised = (await provider.fetchUTxOs(topUpHash)).find(
      (u) => u.output.address === running.output.address,
    )!;
    expect(stream.parseDatum(raised).topUp).toBe(BONUS);
    expect(await balance(home, unit)).toBe(FUNDS - 2n * SALARY - BONUS);

    // --- the worker's final claim returns the deposit to the treasury --------
    await waitUntil(provider, short.endTime + 2000);
    await send(
      stream.claimParts({
        utxo: brief,
        amount: SALARY,
        from: await chainTime(provider),
        employerAddress: home,
      }),
      worker,
    );

    // --- cancel ---------------------------------------------------------------
    const until = (await chainTime(provider)) + 30_000;
    const payout = stream.cancelPayout(stream.parseDatum(raised), until);
    expect(payout).toBeGreaterThan(0n);
    await send(
      stream.cancelParts({
        utxo: raised,
        until,
        workerAddress: worker.address,
        treasury: approval(a, c),
      }),
      a,
      c,
    );
    expect(await balance(worker.address, unit)).toBe(SALARY + payout);
    expect(await balance(home, unit)).toBe(FUNDS - SALARY - payout);
    // Both deposits are back, and no treasury ada went to the members.
    expect(await balance(home, "lovelace")).toBe(ada);
  }, 600_000);
});
