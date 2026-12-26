import { createCloudLinkCommands } from "@t3tools/client-runtime/cloud-link";
import * as Effect from "effect/Effect";
import { getMessages } from "gt-react";

import { connectionAtomRuntime } from "../connection/runtime";
import { resolveCloudAuthMode, resolveCloudPublicConfig } from "./publicConfig";
import { ensureRelayClientAvailable } from "./relayClientInstall";

export const cloudLinkCommands = createCloudLinkCommands(
  connectionAtomRuntime,
  "web",
  Effect.map(
    Effect.promise(() => getMessages()),
    (m) => ({
      relayUrl: resolveCloudPublicConfig().relayUrl,
      m,
      managedEndpointProviderKind:
        resolveCloudAuthMode() === "lunacode" ? "t3_relay" : "cloudflare_tunnel",
      prepareTunnel: ensureRelayClientAvailable,
    }),
  ),
);

export const {
  link: linkEnvironment,
  unlink: unlinkEnvironment,
  updatePreferences: updateEnvironmentPreferences,
  checkReachability,
  readLinkState,
} = cloudLinkCommands;
