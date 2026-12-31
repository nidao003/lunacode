import { useEffect, useRef } from "react";

import { usePrimaryEnvironmentId } from "~/state/environments";
import { getLunaAccessToken, useLunaAuthState } from "../cloudAuth";
import { resolveEffectiveDeskServerUrl } from "./deskApi";

interface AutoSyncDeskBridge {
  readonly getDeskHostStatus?: () => Promise<{
    readonly supported: boolean;
    readonly running: boolean;
    readonly connectConfigured?: boolean;
    readonly config: { readonly enabled: boolean };
  }>;
  readonly syncDeskHostConnect?: (payload: {
    readonly connectUrl: string;
    readonly environmentId: string;
    readonly bearerToken: string;
  }) => Promise<boolean>;
}

function readAutoSyncBridge(): AutoSyncDeskBridge | null {
  if (typeof window === "undefined") return null;
  const candidate = (window as { readonly lunaDesktopBridge?: AutoSyncDeskBridge })
    .lunaDesktopBridge;
  return candidate?.getDeskHostStatus && candidate?.syncDeskHostConnect ? candidate : null;
}

const AUTO_SYNC_INTERVAL_MS = 45_000;

export function LunaDeskHostAutoSync() {
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const auth = useLunaAuthState();
  const lastSyncedKeyRef = useRef<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps local macOS luna-desk-host Connect credentials fresh in memory after relaunch or helper restart.
  useEffect(() => {
    const bridge = readAutoSyncBridge();
    if (!bridge || !primaryEnvironmentId || !auth.isSignedIn) {
      lastSyncedKeyRef.current = null;
      return;
    }

    let cancelled = false;
    const syncIfNeeded = async () => {
      const serverUrl = resolveEffectiveDeskServerUrl();
      if (!serverUrl) return;
      const status = await bridge.getDeskHostStatus?.().catch(() => null);
      if (cancelled || !status?.supported || !status.config.enabled) return;
      const bearerToken = await getLunaAccessToken().catch(() => null);
      if (cancelled || !bearerToken) return;
      const syncKey = `${serverUrl}|${primaryEnvironmentId}|${bearerToken}`;
      if (
        status.running &&
        status.connectConfigured === true &&
        lastSyncedKeyRef.current === syncKey
      ) {
        return;
      }
      const ok = await bridge
        .syncDeskHostConnect?.({
          connectUrl: serverUrl,
          environmentId: primaryEnvironmentId,
          bearerToken,
        })
        .catch(() => false);
      if (ok && !cancelled) {
        lastSyncedKeyRef.current = syncKey;
      }
    };

    void syncIfNeeded();
    const timer = window.setInterval(() => {
      void syncIfNeeded();
    }, AUTO_SYNC_INTERVAL_MS);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [auth.isSignedIn, primaryEnvironmentId]);

  return null;
}
