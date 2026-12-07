import { MOBILE_THEME_OPTIONS as SHARED_MOBILE_THEME_OPTIONS } from "@t3tools/shared/mobileTheme";

// The theme derivation is shared with apps/mobile-nitro.
export * from "@t3tools/shared/mobileTheme";

export const MOBILE_THEME_OPTIONS = SHARED_MOBILE_THEME_OPTIONS.map((option) =>
  option.label === "T3 Code" ? { ...option, label: "LunaCode" } : option,
);
