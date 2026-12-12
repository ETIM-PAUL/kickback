// The chain as the page sees it: the API behind this server's proxy, the
// published deployment, and whether it matches the contracts in this build.
import { createIndexer, createProvider, stream } from "kickback-off-chain";
import deployment from "kickback-off-chain/deployments/preprod.json";

const api = { kind: __CHAIN__.kind, url: `${window.location.origin}/api/chain` };

export const network = __CHAIN__.network;
export const via = __CHAIN__.kind === "koios" ? "Koios" : "Blockfrost";
export const provider = createProvider(api);
export const indexer = createIndexer(api);
export { deployment };

export const pool: stream.Pool = {
  operator: deployment.pool.operator,
  payPolicy: deployment.token.policyId,
  payName: deployment.token.unit.slice(56),
};
export const vault: stream.Vault = { feeKey: deployment.deployer.keyHash };

/** Script hashes of the contracts in this build, beside what is deployed. */
export function contracts() {
  return [
    { name: "Stream", built: stream.streamPolicyId(), deployed: deployment.stream.scriptHash },
    { name: "Advance pool", built: stream.poolScriptHash(pool), deployed: deployment.pool.scriptHash },
    {
      name: "Yield vault (mock)",
      built: stream.vaultScriptHash(vault),
      deployed: (deployment as { vault?: { scriptHash: string } }).vault?.scriptHash,
    },
  ];
}
