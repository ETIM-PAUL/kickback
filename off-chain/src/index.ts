// Library entry point. Re-exports the framework-agnostic core so the package
// can be imported from a backend or a frontend:
//
//   import { GiftCardContract, ProtocolSettings } from "kickback-off-chain";
//
// Node-only helpers (reading the blueprint from disk, building a wallet from
// environment variables, persisting the Settings deployment) live behind the
// "kickback-off-chain/node" subpath so they never reach a browser
// bundle.
export * from "./contract.js";
export * from "./settings.js";
export * from "./vesting.js";
export * from "./indexer.js";
export * from "./provider.js";
// Kickback streams: `stream.openParts`, `stream.claimParts`, ... The names
// overlap the scaffold gift card's, so they sit in a namespace.
export * as stream from "./stream.js";
export * as treasury from "./treasury.js";
