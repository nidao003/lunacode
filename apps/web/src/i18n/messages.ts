import { rebrandTextToLunaCode } from "@t3tools/client-runtime/lunacode/brand-display";
import { mSource, type M, type Msg } from "gt-react";

export type MessageResolver = M;

/** `T` as a constant table holds it: its `label` is still a `msg()` message for `m()` to resolve. */
export type Unresolved<T> = T extends unknown
  ? Omit<T, "label"> & { readonly label: string | Msg }
  : never;

export const m = ((message, values) => {
  const rendered = mSource(message, values);
  return typeof rendered === "string" ? rebrandTextToLunaCode(rendered) : rendered;
}) as M;
