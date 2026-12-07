import { rebrandTextToLunaCode } from "@t3tools/client-runtime/lunacode/brand-display";
import { getCurrentMessages, mFallback, type M, type Msg } from "gt-react";

import { DEFAULT_LOCALE } from "./locales";

export type MessageResolver = M;

/** `T` as a constant table holds it: its `label` is still a `msg()` message for `m()` to resolve. */
export type Unresolved<T> = T extends unknown
  ? Omit<T, "label"> & { readonly label: string | Msg }
  : never;

let activeLocale = DEFAULT_LOCALE;

/** The runtime calls this once the locale's catalog is loaded, before React renders it. */
export function setActiveLocale(locale: string): void {
  activeLocale = locale;
}

/** The UI language for Intl formatting outside React; components use GT's `useLocale()`. */
export function getActiveLocale(): string {
  return activeLocale;
}

export const m = ((message, values) => {
  const rendered = (getCurrentMessages() ?? mFallback)(message, values);
  return typeof rendered === "string" ? rebrandTextToLunaCode(rendered) : rendered;
}) as M;
