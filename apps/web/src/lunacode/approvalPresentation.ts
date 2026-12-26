import type {
  ProviderApprovalDecision,
  ProviderRequestKind,
} from "@t3tools/contracts/providerPolicy";
import { msg, type Msg, type useMessages } from "gt-react";

type MessageResolver = ReturnType<typeof useMessages>;

export interface LunaApprovalOption {
  readonly decision: ProviderApprovalDecision;
  readonly label: string | Msg;
  readonly warning?: string | undefined;
  readonly scope?: "project";
}

export const APPROVAL_KIND_META = {
  command: {
    label: msg`Command approval`,
    detailLabel: msg({ context: "noun, shell command awaiting approval" })`Command`,
  },
  "file-change": {
    label: msg`File change approval`,
    detailLabel: msg`File change`,
  },
  "file-read": {
    label: msg`File read approval`,
    detailLabel: msg`File to read`,
  },
  permission: {
    label: msg`App permission approval`,
    detailLabel: msg`Permission request`,
  },
  "mcp-elicitation": {
    label: msg`App access approval`,
    detailLabel: msg`App access request`,
  },
} satisfies Record<
  ProviderRequestKind,
  { readonly label: string | Msg; readonly detailLabel: string | Msg }
>;

export const DEFAULT_APPROVAL_OPTIONS: ReadonlyArray<LunaApprovalOption> = [
  {
    decision: "cancel",
    label: msg({ context: "verb, response to an approval request" })`Cancel`,
  },
  {
    decision: "decline",
    label: msg({ context: "verb, response to an approval request" })`Decline`,
  },
  { decision: "acceptForSession", label: msg`Always allow this session` },
  {
    decision: "accept",
    label: msg({ context: "verb, response to an approval request" })`Approve`,
  },
];

const KNOWN_PROVIDER_APPROVAL_LABELS: Record<string, string | Msg> = {
  "Allow once": msg`Allow once`,
  "Allow for this thread": msg`Allow for this thread`,
  "Allow for this session": msg`Allow for this session`,
  "Always allow this session": msg`Always allow this session`,
  "Always allow": msg`Always allow`,
  "Allow all edits this session": msg`Allow all edits this session`,
  Approve: msg({ context: "verb, response to an approval request" })`Approve`,
  Deny: msg({ context: "verb, response to an approval request" })`Deny`,
  Decline: msg({ context: "verb, response to an approval request" })`Decline`,
  Cancel: msg({ context: "verb, response to an approval request" })`Cancel`,
};

export function resolveApprovalOptionLabel(
  label: string | Msg,
  isBuiltInDefault: boolean,
  resolve: MessageResolver,
): string {
  if (typeof label !== "string") return resolve(label);
  if (isBuiltInDefault) return resolve(label);
  const known = Object.hasOwn(KNOWN_PROVIDER_APPROVAL_LABELS, label)
    ? KNOWN_PROVIDER_APPROVAL_LABELS[label]
    : undefined;
  return known !== undefined ? resolve(known) : label;
}

const DECISION_DISPLAY_ORDER: Record<ProviderApprovalDecision, number> = {
  accept: 0,
  acceptForSession: 1,
  acceptAlways: 2,
  decline: 3,
  cancel: 4,
};

export function orderApprovalOptionsForBanner<
  T extends { readonly decision: ProviderApprovalDecision },
>(options: ReadonlyArray<T>): ReadonlyArray<T> {
  return [...options].sort(
    (left, right) => DECISION_DISPLAY_ORDER[left.decision] - DECISION_DISPLAY_ORDER[right.decision],
  );
}

export function approvalOptionButtonVariant(
  decision: ProviderApprovalDecision,
  hasWarning?: boolean,
): "default" | "destructive-outline" | "warning-outline" | "outline" | "ghost-muted" {
  switch (decision) {
    case "accept":
      return "default";
    case "decline":
      return "destructive-outline";
    case "acceptForSession":
    case "acceptAlways":
      return hasWarning ? "warning-outline" : "outline";
    case "cancel":
      return "ghost-muted";
  }
}

export function composerOwnsPendingApprovals(input: {
  readonly composerMounted: boolean;
  readonly hasPendingUserInputs: boolean;
}): boolean {
  return input.composerMounted && !input.hasPendingUserInputs;
}
