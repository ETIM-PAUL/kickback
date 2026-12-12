import { existsSync, unlinkSync } from "node:fs";

import {
  MeshWallet,
  spend,
  TxBuilder,
  YaciProvider,
} from "@meshsdk/core";
import { config as loadDotenv } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import type { Chain } from "./chain.js";
import { hasBundledBlueprint } from "./contract.js";
import { deploy, deploymentPath, loadDeployment, lockedAddress, ONE } from "./deploy.js";
import { resolveNetwork } from "./node.js";

// The preprod deployment, run against a local devnet. Gated like the others.

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();

afterAll(() => {
  if (existsSync(deploymentPath("devnet"))) unlinkSync(deploymentPath("devnet"));
});

(canRun ? describe : describe.skip)("Deployment on a Yaci devnet", () => {
  it("deploys, resumes, and leaves the scripts where nothing can spend them", async () => {
    const provider = new YaciProvider(indexerUrl, adminUrl);
    const wallet = async (ada: string) => {
      const brewed = MeshWallet.brew();
      const w = new MeshWallet({
        networkId: 0,
        fetcher: provider,
        submitter: provider,
        key: { type: "mnemonic", words: Array.isArray(brewed) ? brewed : String(brewed).split(" ") },
      });
      await w.init();
      const address = await w.getChangeAddress();
      await provider.addressTopup(address, ada);
      await provider.addressTopup(address, "10");
      return { w, address };
    };
    const deployer = await wallet("300");
    const worker = await wallet("5");

    const builderNetwork = await resolveNetwork(
      {
        network: "preview",
        networkId: 0,
        provider: { kind: "yaci", url: indexerUrl, adminUrl },
        mnemonic: [],
      },
      provider,
    );
    const chain: Chain = { network: "devnet", networkId: 0, provider, via: "Yaci", builderNetwork };
    const quiet = () => undefined;

    const done = await deploy(chain, deployer.w, worker.w, quiet);
    expect(done.steps.map((s) => s.name)).toEqual([
      "mint-token",
      "publish-scripts",
      "fund-pool",
      "seed-worker",
    ]);

    const balance = async (address: string, unit: string) =>
      (await provider.fetchAddressUTxOs(address)).reduce(
        (s, u) => s + BigInt(u.output.amount.find((a) => a.unit === unit)?.quantity ?? 0),
        0n,
      );
    expect(await balance(done.pool.address, done.token.unit)).toBe(100_000n * ONE);
    expect(await balance(deployer.address, done.token.unit)).toBe(900_000n * ONE);
    expect(await balance(worker.address, "lovelace")).toBeGreaterThanOrEqual(20_000_000n);

    // Both scripts sit on-chain at the locked address.
    const locked = await provider.fetchAddressUTxOs(lockedAddress(0));
    for (const ref of [done.stream.reference!, done.pool.reference!, done.vault!.reference!]) {
      expect(
        locked.some((u) => u.input.txHash === ref.txHash && u.input.outputIndex === ref.outputIndex),
      ).toBe(true);
    }

    // A second run finds everything done and sends nothing.
    const again = await deploy(chain, deployer.w, worker.w, quiet);
    expect(again.steps).toHaveLength(4);
    expect(loadDeployment("devnet")?.steps).toHaveLength(4);

    // Nothing can spend a reference script out of the locked address.
    const ref = done.stream.reference!;
    const stuck = locked.find((u) => u.input.txHash === ref.txHash && u.input.outputIndex === ref.outputIndex)!;
    const builder = new TxBuilder({ network: builderNetwork, provider });
    await expect(
      builder
        .build(
          [spend.native({ utxo: stuck, script: { type: "before", slot: "1" } })],
          { payer: deployer.w },
        )
        .then(async (built) => {
          await built.sign();
          await built.submit();
        }),
    ).rejects.toThrow();
  }, 600_000);
});
