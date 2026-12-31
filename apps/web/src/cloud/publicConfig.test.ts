import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  hasCloudPublicConfig,
  normalizeLunaServerUrlInput,
  readLunaAuthUrlOverride,
  resolveCloudAuthMode,
  resolveCloudPublicConfig,
  resolveDefaultLunaAuthUrl,
  resolveLunaAuthUrl,
  writeLunaAuthUrlOverride,
} from "./publicConfig";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("hasCloudPublicConfig", () => {
  beforeEach(() => {
    vi.stubEnv("VITE_LUNACODE_SELF_HOSTED_AUTH", "");
    vi.stubEnv("VITE_LUNACODE_AUTH_URL", "");
    vi.stubEnv("VITE_LUNACODE_CONNECT_URL", "");
  });

  it("uses desktop defaults only when the frontend has no Connect deployment", () => {
    const connectConfig = {
      clerkPublishableKey: `pk_live_${btoa("clerk.example.com$")}`,
      clerkJwtTemplate: "desktop",
      relayUrl: "https://relay.example.com",
    };
    vi.stubEnv("VITE_CLERK_PUBLISHABLE_KEY", "");
    vi.stubEnv("VITE_CLERK_JWT_TEMPLATE", "");
    vi.stubEnv("VITE_T3CODE_RELAY_URL", "");
    vi.stubGlobal("window", { desktopBridge: {} });
    expect(hasCloudPublicConfig()).toBe(false);

    vi.stubGlobal("window", { desktopBridge: { connectConfig } });
    expect(resolveCloudPublicConfig()).toMatchObject(connectConfig);
    expect(hasCloudPublicConfig()).toBe(true);

    vi.stubEnv("VITE_T3CODE_RELAY_URL", "https://self-hosted.example.test");
    expect(hasCloudPublicConfig()).toBe(false);
    expect(resolveCloudPublicConfig().clerkPublishableKey).toBeNull();

    vi.stubEnv("VITE_CLERK_PUBLISHABLE_KEY", "pk_test_self_hosted");
    vi.stubEnv("VITE_CLERK_JWT_TEMPLATE", "self-hosted");
    expect(resolveCloudPublicConfig()).toMatchObject({
      clerkPublishableKey: "pk_test_self_hosted",
      clerkJwtTemplate: "self-hosted",
      relayUrl: "https://self-hosted.example.test",
    });
  });

  it("rejects an insecure relay URL", () => {
    vi.stubEnv("VITE_CLERK_PUBLISHABLE_KEY", "pk_test_example");
    vi.stubEnv("VITE_CLERK_JWT_TEMPLATE", "t3-relay");
    vi.stubEnv("VITE_T3CODE_RELAY_URL", "http://relay.example.test");

    expect(hasCloudPublicConfig()).toBe(false);
  });

  describe("browser origins", () => {
    beforeEach(() => {
      vi.stubEnv("VITE_CLERK_PUBLISHABLE_KEY", `pk_live_${btoa("clerk.example.com$")}`);
      vi.stubEnv("VITE_CLERK_JWT_TEMPLATE", "t3-relay");
      vi.stubEnv("VITE_T3CODE_RELAY_URL", "https://relay.example.test");
    });

    it.each(["https://example.com", "https://nightly.app.example.com:443"])(
      "enables production auth on the configured root and subdomains: %s",
      (origin) => {
        vi.stubGlobal("window", { location: new URL(origin) });

        expect(hasCloudPublicConfig()).toBe(true);
      },
    );

    it.each(["http://localhost:3773", "https://machine.example.ts.net"])(
      "disables production auth on private browser origins: %s",
      (origin) => {
        vi.stubGlobal("window", { location: new URL(origin) });

        expect(hasCloudPublicConfig()).toBe(false);
      },
    );

    it("keeps production keys available in the Electron auth shell", () => {
      vi.stubGlobal("window", { location: new URL("file:///app/index.html"), desktopBridge: {} });

      expect(hasCloudPublicConfig()).toBe(true);
    });
  });
});

describe("web cloud publicConfig", () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => {
          store.set(key, value);
        },
        removeItem: (key: string) => {
          store.delete(key);
        },
        clear: () => {
          store.clear();
        },
      },
    });
  });

  it("normalizes HTTPS and loopback HTTP backend URLs and rejects invalid paths or plain remote HTTP", () => {
    expect(normalizeLunaServerUrlInput(" https://connect.example.com:8443/ ")).toBe(
      "https://connect.example.com:8443",
    );
    expect(normalizeLunaServerUrlInput("http://127.0.0.1:8787")).toBe("http://127.0.0.1:8787");
    expect(normalizeLunaServerUrlInput("http://remote.example.com:8787")).toBeNull();
    expect(normalizeLunaServerUrlInput("https://connect.example.com:8443/api")).toBeNull();
    expect(normalizeLunaServerUrlInput("https://connect.example.com:8443/?foo=bar")).toBeNull();
  });

  it("enables lunacode auth mode without a default URL when VITE_LUNACODE_SELF_HOSTED_AUTH=1", () => {
    vi.stubEnv("VITE_LUNACODE_SELF_HOSTED_AUTH", "1");
    vi.stubEnv("VITE_LUNACODE_AUTH_URL", "");
    vi.stubEnv("VITE_LUNACODE_CONNECT_URL", "");
    vi.stubEnv("VITE_T3CODE_RELAY_URL", "");
    vi.stubEnv("VITE_CLERK_PUBLISHABLE_KEY", "");

    expect(resolveDefaultLunaAuthUrl()).toBeNull();
    expect(resolveLunaAuthUrl()).toBeNull();
    expect(resolveCloudAuthMode()).toBe("lunacode");
  });

  it("falls back to window.location.origin for hosted self-hosted web builds without a baked URL", () => {
    vi.stubEnv("VITE_HOSTED_APP_CHANNEL", "latest");
    vi.stubEnv("VITE_LUNACODE_SELF_HOSTED_AUTH", "1");
    vi.stubEnv("VITE_LUNACODE_AUTH_URL", "");
    vi.stubEnv("VITE_LUNACODE_CONNECT_URL", "");
    vi.stubEnv("VITE_T3CODE_RELAY_URL", "");
    vi.stubEnv("VITE_CLERK_PUBLISHABLE_KEY", "");
    vi.stubGlobal("window", {
      location: new URL("https://connect.example.test:8443/"),
      localStorage: {
        getItem: () => null,
        setItem: () => undefined,
        removeItem: () => undefined,
        clear: () => undefined,
      },
    });

    expect(resolveDefaultLunaAuthUrl()).toBe("https://connect.example.test:8443");
    expect(resolveLunaAuthUrl()).toBe("https://connect.example.test:8443");
    expect(resolveCloudPublicConfig().relayUrl).toBe("https://connect.example.test:8443");
    expect(resolveCloudAuthMode()).toBe("lunacode");
  });

  it("overrides build-time auth and relay URLs in localStorage and resets cleanly to default", () => {
    vi.stubEnv("VITE_LUNACODE_AUTH_URL", "https://default.example.test:8443");
    vi.stubEnv("VITE_T3CODE_RELAY_URL", "https://default.example.test:8443");
    vi.stubEnv("VITE_CLERK_PUBLISHABLE_KEY", "");

    expect(resolveDefaultLunaAuthUrl()).toBe("https://default.example.test:8443");
    expect(resolveLunaAuthUrl()).toBe("https://default.example.test:8443");
    expect(readLunaAuthUrlOverride()).toBeNull();

    expect(writeLunaAuthUrlOverride("https://custom.example.test:9443/")).toBe(
      "https://custom.example.test:9443",
    );
    expect(readLunaAuthUrlOverride()).toBe("https://custom.example.test:9443");
    expect(resolveLunaAuthUrl()).toBe("https://custom.example.test:9443");
    expect(resolveCloudPublicConfig().relayUrl).toBe("https://custom.example.test:9443");

    expect(writeLunaAuthUrlOverride(null)).toBe("https://default.example.test:8443");
    expect(readLunaAuthUrlOverride()).toBeNull();
    expect(resolveCloudPublicConfig().relayUrl).toBe("https://default.example.test:8443");
  });
});
