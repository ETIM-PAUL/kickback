import { BrowserWallet, deserializeAddress } from "@meshsdk/core";
import { useCallback, useEffect, useState } from "react";

export type Connected = {
  wallet: BrowserWallet;
  name: string;
  address: string;
  keyHash: string;
  /** Smallest units by asset unit, "lovelace" for ada. */
  balance: Map<string, bigint>;
};

const REMEMBER = "kickback.wallet";

export function useWallet() {
  const [installed, setInstalled] = useState<{ id: string; name: string; icon: string }[]>([]);
  const [connected, setConnected] = useState<Connected | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const connect = useCallback(async (id: string, name = id) => {
    setBusy(true);
    setError(null);
    try {
      const wallet = await BrowserWallet.enable(id);
      // CIP-30 tells mainnet (1) from testnets (0), not preprod from preview.
      if ((await wallet.getNetworkId()) !== 0) {
        throw new Error("This wallet is on mainnet. Switch it to Preprod and connect again.");
      }
      const address = await wallet.getChangeAddress();
      const balance = new Map(
        (await wallet.getBalance()).map((a) => [a.unit, BigInt(a.quantity)]),
      );
      setConnected({ wallet, name, address, keyHash: deserializeAddress(address).pubKeyHash, balance });
      localStorage.setItem(REMEMBER, id);
    } catch (e) {
      setError(e instanceof Error ? e.message : "The wallet did not connect.");
    } finally {
      setBusy(false);
    }
  }, []);

  const disconnect = useCallback(() => {
    setConnected(null);
    localStorage.removeItem(REMEMBER);
  }, []);

  useEffect(() => {
    // Extensions inject themselves shortly after the page loads.
    const timer = setTimeout(() => {
      const found = BrowserWallet.getInstalledWallets();
      setInstalled(found);
      const last = found.find((w) => w.id === localStorage.getItem(REMEMBER));
      if (last) void connect(last.id, last.name);
    }, 300);
    return () => clearTimeout(timer);
  }, [connect]);

  return { installed, connected, error, busy, connect, disconnect };
}
