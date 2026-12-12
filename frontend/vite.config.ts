import { assistant } from "./server/assistant.js";
import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";
import wasm from "vite-plugin-wasm";

// The polyfill plugin injects these imports into every module that needs them,
// including ones under ../off-chain/node_modules, which cannot resolve them.
const shims = Object.fromEntries(
  ["buffer", "global", "process"].map((name) => {
    const id = `vite-plugin-node-polyfills/shims/${name}`;
    return [id, fileURLToPath(import.meta.resolve(id))];
  }),
);

// The browser talks to the chain API through this server, at /api/chain. Public
// Koios sends no CORS headers, so a page cannot call it directly, and a
// Blockfrost key stays here rather than in the page's JavaScript.
export default defineConfig(({ mode }) => {
  // The process environment wins, then frontend/.env.local, then the root .env.
  const env = {
    ...loadEnv(mode, "..", ""),
    ...loadEnv(mode, ".", ""),
    ...process.env,
  };
  const network = env.CARDANO_NETWORK?.trim() || "preprod";
  const key = env.BLOCKFROST_API_KEY?.trim();
  const upstream = new URL(
    key
      ? env.BLOCKFROST_URL?.trim() || `https://cardano-${network}.blockfrost.io/api/v0`
      : env.KOIOS_URL?.trim() || `https://${network === "mainnet" ? "api" : network}.koios.rest/api/v1`,
  );
  const base = upstream.pathname.replace(/\/+$/, "");
  const proxy = {
    "/api/chain": {
      target: upstream.origin,
      changeOrigin: true,
      rewrite: (path: string) => path.replace(/^\/api\/chain/, base),
      headers: key ? { project_id: key } : undefined,
    },
  };

  return {
    plugins: [react(), wasm(), nodePolyfills(), assistant(env.ANTHROPIC_API_KEY?.trim())],
    // The off-chain package is linked in with its own node_modules; one copy of
    // Mesh must reach the page.
    resolve: { alias: shims, dedupe: ["@meshsdk/core", "@meshsdk/core-cst", "react"] },
    // Public facts only. The key is never put here.
    define: {
      __CHAIN__: JSON.stringify({ network, kind: key ? "blockfrost" : "koios" }),
    },
    server: { proxy },
    preview: { proxy },
    build: { target: "es2022" },
  };
});
