// Making a Mesh provider for a Koios or Blockfrost-style API at a given URL.
// Browser-safe: no environment or file access, so a frontend can import it.
import { BlockfrostProvider, KoiosProvider } from "@meshsdk/core";

import type { Api } from "./indexer.js";

export function createProvider(api: Api): BlockfrostProvider | KoiosProvider {
  if (api.kind === "blockfrost") {
    const key = api.headers?.project_id;
    // Behind a proxy that adds the key, there is none to pass.
    return key && api.url.includes("blockfrost.io")
      ? new BlockfrostProvider(key)
      : new BlockfrostProvider(api.url);
  }
  const provider = new KoiosProvider(api.url);
  // Mesh sends "Authorization: Bearer undefined" when Koios is given a URL and
  // no token; Koios answers 403, and Mesh turns that into "no UTxOs".
  delete (
    provider as unknown as {
      _axiosInstance: { defaults: { headers: Record<string, unknown> } };
    }
  )._axiosInstance.defaults.headers.Authorization;
  return provider;
}
