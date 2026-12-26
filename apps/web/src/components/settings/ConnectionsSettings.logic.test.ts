import type { DesktopUpdateState } from "@t3tools/contracts/ipc";
import {
  endpointDefaultPreferenceKey,
  selectPairingEndpoint,
} from "@t3tools/client-runtime/environment-access";
import { describe, expect, it } from "vite-plus/test";
import {
  isServerNetworkAccessible,
  resolveLocalVersionStatusLabel,
} from "./ConnectionsSettings.logic";

describe("isServerNetworkAccessible", () => {
  const served = [{ kind: "tailnet", httpBaseUrl: "https://host.example.ts.net:8443/" }] as const;
  it.each([
    { authPolicy: "remote-reachable", directEndpoints: undefined, expected: true },
    { authPolicy: "loopback-browser", directEndpoints: undefined, expected: false },
    { authPolicy: "loopback-browser", directEndpoints: served, expected: true },
  ] as const)("$authPolicy with $directEndpoints.length endpoints", (row) => {
    expect(isServerNetworkAccessible(row)).toBe(row.expected);
  });
});

describe("resolveLocalVersionStatusLabel", () => {
  const baseState: DesktopUpdateState = {
    enabled: true,
    channel: "latest",
    status: "up-to-date",
    currentVersion: "0.1.16",
    hostArch: "arm64",
    appArch: "arm64",
    runningUnderArm64Translation: false,
    availableVersion: null,
    downloadedVersion: null,
    downloadPercent: null,
    checkedAt: "2026-12-17T00:00:00.000Z",
    message: null,
    errorContext: null,
    canRetry: false,
    releaseNotes: [],
    omittedReleaseCount: 0,
  };

  it.each([
    { errorContext: "check", availableVersion: null, expected: "Could not check for updates" },
    { errorContext: "download", availableVersion: null, expected: "Update failed" },
    { errorContext: "download", availableVersion: "0.1.17", expected: "Update 0.1.17 available" },
  ] as const)("labels a failed $errorContext with $availableVersion", (row) => {
    expect(
      resolveLocalVersionStatusLabel({
        ...baseState,
        status: "error",
        errorContext: row.errorContext,
        availableVersion: row.availableVersion,
        canRetry: row.availableVersion !== null,
      }),
    ).toBe(row.expected);
  });
});

describe("endpointDefaultPreferenceKey", () => {
  const makeEndpoint = (id: string, httpBaseUrl: string) => ({
    id,
    label: id,
    provider: { id: "desktop-core", label: "Desktop", kind: "core" as const, isAddon: false },
    httpBaseUrl,
    wsBaseUrl: httpBaseUrl.replace(/^http/, "ws"),
    reachability: "lan" as const,
    compatibility: {
      hostedHttpsApp: "mixed-content-blocked" as const,
      desktopApp: "compatible" as const,
    },
    source: "desktop-core" as const,
    status: "available" as const,
  });

  it("maps .local mDNS and custom LAN endpoints to distinct preference keys", () => {
    const mdns = makeEndpoint(
      "desktop-lan-mdns:http://workstation.local:3773/",
      "http://workstation.local:3773/",
    );
    const custom = makeEndpoint(
      "desktop-lan-custom:http://workstation.local:8000/",
      "http://workstation.local:8000/",
    );
    const ip = makeEndpoint("desktop-lan:http://192.168.1.20:3773", "http://192.168.1.20:3773/");

    expect(endpointDefaultPreferenceKey(mdns)).toBe("desktop-core:lan-mdns:http");
    expect(endpointDefaultPreferenceKey(custom)).toBe("desktop-core:lan-custom:http");
    expect(endpointDefaultPreferenceKey(ip)).toBe("desktop-core:lan:http");
    expect(selectPairingEndpoint([ip, mdns, custom], "desktop-core:lan-mdns:http")?.id).toBe(
      mdns.id,
    );
    expect(selectPairingEndpoint([ip, mdns, custom], "desktop-core:lan-custom:http")?.id).toBe(
      custom.id,
    );
  });
});
