import { useClerk } from "@clerk/react";

import { resolveCloudAuthMode } from "../../cloud/publicConfig";
import { getLunaAccessToken, useLunaAuthState } from "../../lunacode/cloudAuth";

function useLunaClerkLoadFailed() {
  useLunaAuthState();
  return false;
}

function useRealClerkLoadFailed() {
  return useClerk().status === "error";
}

export const useClerkLoadFailed =
  resolveCloudAuthMode() === "lunacode" ? useLunaClerkLoadFailed : useRealClerkLoadFailed;

export function retryClerkLoad() {
  if (resolveCloudAuthMode() === "lunacode") {
    void getLunaAccessToken();
    return;
  }
  // Clerk never retries a failed script load. managedAuth starts it over when the
  // network returns; for any other failure a reload is the only recovery.
  window.location.reload();
}
