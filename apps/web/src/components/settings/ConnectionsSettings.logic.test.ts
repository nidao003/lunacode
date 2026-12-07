import { describe, expect, it } from "vite-plus/test";
import {
  endpointDefaultPreferenceKey,
  isServerNetworkAccessible,
  resolveCurrentOriginPairingUrl,
  selectPairingEndpoint,
  selectQrEndpointOption,
  togglePairingScopeSelection,
} from "./ConnectionsSettings.logic";

describe("togglePairingScopeSelection", () => {
  it.each([
    {
      label: "adds terminal:read when terminal:operate is selected",
      current: ["orchestration:read"],
      scope: "terminal:operate",
      checked: true,
      expected: ["orchestration:read", "terminal:operate", "terminal:read"],
    },
    {
      label: "drops terminal:operate when terminal:read is cleared",
      current: ["terminal:read", "terminal:operate", "relay:read"],
      scope: "terminal:read",
      checked: false,
      expected: ["relay:read"],
    },
    {
      label: "toggles unrelated scopes on their own",
      current: ["terminal:read"],
      scope: "filesystem:read",
      checked: true,
      expected: ["terminal:read", "filesystem:read"],
    },
  ] as const)("$label", ({ current, scope, checked, expected }) => {
    expect(togglePairingScopeSelection(current, scope, checked)).toEqual(expected);
  });
});

describe("resolveCurrentOriginPairingUrl", () => {
  it.each([
    ["t3code://app/settings/connections", null],
    ["http://127.0.0.1:3774/settings", null],
    ["https://host.example.ts.net/settings", "https://host.example.ts.net/pair#token=abc"],
  ])("from %s", (href, expected) => {
    expect(resolveCurrentOriginPairingUrl("abc", href)).toBe(expected);
  });
});

describe("selectQrEndpointOption", () => {
  const options = [
    {
      id: "desktop-loopback:4780",
      preferenceKey: "desktop-core:loopback:http",
      qrShareable: false,
    },
    {
      id: "tailscale-ip:http://100.84.12.7:4780",
      preferenceKey: "tailscale:ip:http",
      qrShareable: true,
    },
    {
      id: "tailscale-ip:http://100.84.12.8:4780",
      preferenceKey: "tailscale:ip:http",
      qrShareable: true,
    },
    {
      id: "desktop-lan:http://192.168.1.42:4780",
      preferenceKey: "desktop-core:lan:http",
      qrShareable: true,
    },
  ];

  it("skips non-QR-shareable options in the fallback so the panel never opens on loopback", () => {
    expect(selectQrEndpointOption(options, "tailscale-ip:gone", "nope")?.id).toBe(
      "tailscale-ip:http://100.84.12.7:4780",
    );
  });
});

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
