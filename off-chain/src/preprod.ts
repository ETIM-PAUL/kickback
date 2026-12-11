import { existsSync, readFileSync, writeFileSync } from "node:fs";

import { MeshWallet } from "@meshsdk/core";

import { createChain, openWallet } from "./chain.js";
import { deploy, deploymentPath, loadDeployment, ONE } from "./deploy.js";

// Setting up and deploying on a public network:
//
//   npx tsx src/preprod.ts wallets   # make the two test wallets, once
//   npx tsx src/preprod.ts status    # addresses, balances, deployment
//   npx tsx src/preprod.ts deploy    # token, scripts, pool float (resumable)
//
// The wallets are throwaway test wallets, stored in the gitignored .env.local.
// Their seed phrases are never printed.

const ENV = ".env.local";

function read(): Record<string, string> {
  if (!existsSync(ENV)) return {};
  const out: Record<string, string> = {};
  for (const line of readFileSync(ENV, "utf-8").split("\n")) {
    const m = /^([A-Z_]+)=(.*)$/.exec(line.trim());
    if (m) out[m[1]!] = m[2]!;
  }
  return out;
}

async function wallets(): Promise<void> {
  const chain = createChain();
  const have = read();
  let added = "";
  for (const key of ["MNEMONIC", "WORKER_MNEMONIC"]) {
    if (!(have[key] ?? process.env[key])) {
      const words = MeshWallet.brew();
      const phrase = Array.isArray(words) ? words.join(" ") : String(words);
      added += `${key}=${phrase}\n`;
      process.env[key] = phrase;
    }
  }
  if (added) {
    const current = existsSync(ENV) ? readFileSync(ENV, "utf-8") : "";
    writeFileSync(ENV, current + (current && !current.endsWith("\n") ? "\n" : "") + added, {
      mode: 0o600,
    });
    console.log(`Saved new seed phrases to off-chain/${ENV} (gitignored).`);
  }
  await status(chain);
}

async function status(chain = createChain()): Promise<void> {
  console.log(`Network: ${chain.network}, through ${chain.via}`);
  const d = loadDeployment(chain.network);
  for (const [label, key] of [["Deployer", "MNEMONIC"], ["Worker", "WORKER_MNEMONIC"]] as const) {
    const phrase = process.env[key];
    if (!phrase) {
      console.log(`${label}: no ${key} yet. Run: wallets`);
      continue;
    }
    const wallet = await openWallet(chain, phrase);
    const address = await wallet.getChangeAddress();
    const utxos = await chain.provider.fetchAddressUTxOs(address);
    const sum = (unit: string) =>
      utxos.reduce((s, u) => s + BigInt(u.output.amount.find((a) => a.unit === unit)?.quantity ?? 0), 0n);
    console.log(`${label}: ${address}`);
    console.log(`  ada: ${Number(sum("lovelace")) / 1e6}${d ? `, ${d.token.name}: ${Number(sum(d.token.unit) / ONE)}` : ""}`);
  }
  console.log(d ? `Deployment: ${d.steps.map((s) => s.name).join(", ") || "none yet"}` : "Not deployed.");
}

async function main(): Promise<void> {
  const command = process.argv[2];
  if (command === "wallets") return wallets();
  if (command === "status") {
    createChain();
    return status();
  }
  if (command === "deploy") {
    const chain = createChain();
    const have = [process.env.MNEMONIC, process.env.WORKER_MNEMONIC];
    if (!have[0] || !have[1]) throw new Error("No wallets yet. Run: wallets");
    const [deployer, worker] = await Promise.all(have.map((p) => openWallet(chain, p!)));
    const address = await deployer!.getChangeAddress();
    const utxos = await chain.provider.fetchAddressUTxOs(address);
    const ada = utxos.reduce((s, u) => s + BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? 0), 0n);
    if (ada < 150_000_000n && !loadDeployment(chain.network)) {
      throw new Error(`The deployer holds ${Number(ada) / 1e6} ada; it needs about 150. Fund ${address}`);
    }
    const done = await deploy(chain, deployer!, worker!);
    console.log(`Done. Recorded in off-chain/${deploymentPath(chain.network)}`);
    console.log(JSON.stringify({ token: done.token.policyId, stream: done.stream.scriptHash, pool: done.pool.scriptHash }, null, 2));
    return;
  }
  console.log("Usage: preprod.ts wallets | status | deploy");
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
