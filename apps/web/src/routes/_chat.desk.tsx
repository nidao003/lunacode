import { createFileRoute } from "@tanstack/react-router";

import { LunaDeskPage } from "../lunacode/desk/LunaDeskPage";

export interface DeskRouteSearch {
  readonly env?: string;
  readonly window?: string;
  readonly embed?: "mobile";
  readonly touch?: "trackpad" | "direct";
}

export const Route = createFileRoute("/_chat/desk")({
  validateSearch: (raw: Record<string, unknown>): DeskRouteSearch => ({
    ...(typeof raw.env === "string" && raw.env.trim() ? { env: raw.env.trim() } : {}),
    ...(typeof raw.window === "string" && raw.window.trim() ? { window: raw.window.trim() } : {}),
    ...(raw.embed === "mobile" ? { embed: "mobile" } : {}),
    ...(raw.touch === "trackpad" || raw.touch === "direct" ? { touch: raw.touch } : {}),
  }),
  component: LunaDeskPage,
});
