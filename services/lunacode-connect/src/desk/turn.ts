import * as NodeCrypto from "node:crypto";

import type { DeskTurnConfig } from "../config.ts";
import { DESK_LIMITS } from "./protocol.ts";

export interface IssuedIceServer {
  readonly urls: ReadonlyArray<string>;
  readonly username?: string;
  readonly credential?: string;
}

export interface IssuedTurnCredentials {
  readonly iceServers: ReadonlyArray<IssuedIceServer>;
  readonly ttlSec: number;
  readonly expiresAtMs: number;
  readonly relayConfigured: boolean;
}

export function buildTurnRestCredential(secret: string, username: string): string {
  return NodeCrypto.createHmac("sha1", secret).update(username, "utf8").digest("base64");
}

export function issueTurnCredentials(input: {
  readonly turn: DeskTurnConfig | null;
  readonly sessionId: string;
  readonly role: "host" | "viewer";
  readonly sessionExpiresAtMs: number;
  readonly nowMs?: number;
}): IssuedTurnCredentials {
  const nowMs = input.nowMs ?? Date.now();
  const remainingSec = Math.max(1, Math.floor((input.sessionExpiresAtMs - nowMs) / 1_000));
  const ttlSec = Math.min(DESK_LIMITS.turnCredentialMaxTtlSec, remainingSec);
  const expiresAtMs = nowMs + ttlSec * 1_000;

  if (!input.turn || input.turn.urls.length === 0 || !input.turn.secret) {
    return {
      iceServers: [],
      ttlSec,
      expiresAtMs,
      relayConfigured: false,
    };
  }

  const stunUrls = input.turn.urls.filter((u) => /^stuns?:/iu.test(u));
  const turnUrls = input.turn.urls.filter((u) => /^turns?:/iu.test(u));
  const expirySec = Math.floor(expiresAtMs / 1_000);
  const username = `${expirySec}:${input.sessionId}:${input.role}`;
  const credential = buildTurnRestCredential(input.turn.secret, username);

  const iceServers: Array<IssuedIceServer> = [];
  if (stunUrls.length > 0) {
    iceServers.push({ urls: stunUrls });
  }
  if (turnUrls.length > 0) {
    iceServers.push({
      urls: turnUrls,
      username,
      credential,
    });
  }

  return {
    iceServers,
    ttlSec,
    expiresAtMs,
    relayConfigured: turnUrls.length > 0,
  };
}
