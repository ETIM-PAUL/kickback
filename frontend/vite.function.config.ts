// Bundles the hosted assistant into one file beside the static site, so the
// built folder can be deployed as it is.
import { defineConfig } from "vite";

export default defineConfig({
  publicDir: false,
  ssr: { noExternal: true },
  build: {
    ssr: "server/vercel.ts",
    outDir: "dist/api",
    target: "node22",
    rollupOptions: { output: { entryFileNames: "assistant.mjs", codeSplitting: false } },
  },
});
