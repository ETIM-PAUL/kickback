// Deploying Kickback to a public network, and the wallets and test token that
// need. Each step is recorded in deployments/<network>.json as it completes, so
// a run that stops half way carries on from there. That file names public chain
// data only.
import { existsSync, readFileSync, writeFileSync } from "node:fs";

import {
  type BuiltTx,
  deserializeAddress,
  guard,
  type MeshWallet,
  mint,
  type NativeScript,
  output,
  type PartEntry,
  resolveNativeScriptHash,
  serializeNativeScript,
  stringToHex,
  TxBuilder,
  type NetworkInput,
} from "@meshsdk/core";

import type { Chain } from "./chain.js";
import * as stream from "./stream.js";

/** A stand-in for USDCx: anyone can read what it is from the name. */
export const TOKEN_NAME = "mUSDCx";
/** Six decimals, like USDCx: 1 mUSDCx is 1,000,000 units. */
export const ONE = 1_000_000n;
const SUPPLY = 1_000_000n * ONE;
const POOL_FLOAT = 100_000n * ONE;
const WORKER_ADA = 20_000_000n;

export type Step = { name: string; txHash: string };

export type Deployment = {
  network: string;
  deployer: { address: string; keyHash: string };
  worker: { address: string; keyHash: string };
  token: { name: string; policyId: string; unit: string; decimals: number; mock: true };
  stream: { scriptHash: string; address: string; reference?: { txHash: string; outputIndex: number } };
  pool: {
    scriptHash: string;
    address: string;
    operator: string;
    reference?: { txHash: string; outputIndex: number };
  };
  steps: Step[];
};

export const deploymentPath = (network: string) => `deployments/${network}.json`;

export function loadDeployment(network: string): Deployment | null {
  const path = deploymentPath(network);
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf-8")) as Deployment) : null;
}

const save = (d: Deployment) =>
  writeFileSync(deploymentPath(d.network), `${JSON.stringify(d, null, 2)}\n`);

/** A script address no transaction can ever spend from: reference scripts kept there stay. */
export function lockedAddress(networkId: number): string {
  return serializeNativeScript({ type: "before", slot: "1" }, undefined, networkId).address;
}

export function tokenScript(keyHash: string): NativeScript {
  return { type: "sig", keyHash };
}

const keyHashOf = async (wallet: MeshWallet): Promise<string> =>
  deserializeAddress(await wallet.getChangeAddress()).pubKeyHash;

export async function deploy(
  chain: Chain,
  deployer: MeshWallet,
  worker: MeshWallet,
  log: (line: string) => void = console.log,
): Promise<Deployment> {
  const address = await deployer.getChangeAddress();
  const keyHash = await keyHashOf(deployer);
  const policyId = resolveNativeScriptHash(tokenScript(keyHash));
  const pool: stream.Pool = {
    operator: keyHash,
    payPolicy: policyId,
    payName: stringToHex(TOKEN_NAME),
  };
  const done =
    loadDeployment(chain.network) ??
    ({
      network: chain.network,
      deployer: { address, keyHash },
      worker: {
        address: await worker.getChangeAddress(),
        keyHash: await keyHashOf(worker),
      },
      token: {
        name: TOKEN_NAME,
        policyId,
        unit: policyId + stringToHex(TOKEN_NAME),
        decimals: 6,
        mock: true,
      },
      stream: {
        scriptHash: stream.streamPolicyId(),
        address: stream.streamAddress(chain.networkId),
      },
      pool: {
        scriptHash: stream.poolScriptHash(pool),
        address: stream.poolAddress(pool, chain.networkId),
        operator: keyHash,
      },
      steps: [],
    } satisfies Deployment);
  if (done.deployer.address !== address) {
    throw new Error(`${deploymentPath(chain.network)} was made by another wallet.`);
  }

  const builder = new TxBuilder({
    network: chain.builderNetwork ?? (chain.network as NetworkInput),
    provider: chain.provider,
  });
  const run = async (name: string, parts: PartEntry[]): Promise<string | undefined> => {
    if (done.steps.some((s) => s.name === name)) {
      log(`  ${name}: done already`);
      return undefined;
    }
    const built: BuiltTx = await builder.build(parts, { payer: deployer });
    await built.sign();
    await built.submit();
    log(`  ${name}: ${built.txHash} (waiting for a block)`);
    await built.awaitInclusion({ pollMs: 5000 });
    done.steps.push({ name, txHash: built.txHash });
    save(done);
    return built.txHash;
  };

  log(`Deploying to ${chain.network} through ${chain.via}`);
  await run("mint-token", [
    mint.native({
      script: tokenScript(keyHash),
      assets: { [stringToHex(TOKEN_NAME)]: SUPPLY },
    }),
    guard.pubKey({ keyHash }),
    output({ address, value: { [done.token.unit]: SUPPLY } }),
  ]);

  // Reference scripts go to an address nothing can spend from.
  const refTx = await run("publish-scripts", [
    output({
      address: lockedAddress(chain.networkId),
      value: {},
      scriptRef: stream.streamScript(),
    }),
    output({
      address: lockedAddress(chain.networkId),
      value: {},
      scriptRef: stream.poolScript(pool),
    }),
  ]);
  if (refTx) {
    // The two outputs were listed first, in this order.
    done.stream.reference = { txHash: refTx, outputIndex: 0 };
    done.pool.reference = { txHash: refTx, outputIndex: 1 };
    save(done);
  }

  await run("fund-pool", stream.depositParts({ pool, amount: POOL_FLOAT, networkId: chain.networkId }));
  await run("seed-worker", [output({ address: done.worker.address, value: { lovelace: WORKER_ADA } })]);
  return done;
}

export { stringToHex };
