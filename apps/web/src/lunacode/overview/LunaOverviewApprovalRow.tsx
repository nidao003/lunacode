import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import type { ProviderApprovalDecision } from "@t3tools/contracts/providerPolicy";
import { Link } from "@tanstack/react-router";
import { useMessages } from "gt-react";
import {
  ArrowUpRightIcon,
  MessageCircleQuestionIcon,
  ShieldIcon,
  UserCheckIcon,
} from "lucide-react";
import { useState } from "react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { toastManager } from "../../components/ui/toast";
import { derivePendingApprovals } from "../../session-logic";
import { useEnvironmentScope } from "../../state/session";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import {
  APPROVAL_KIND_META,
  DEFAULT_APPROVAL_OPTIONS,
  approvalOptionButtonVariant,
  orderApprovalOptionsForBanner,
  resolveApprovalOptionLabel,
} from "../approvalPresentation";
import type { OverviewThreadItem } from "./lunaOverview.logic";

export function LunaOverviewApprovalRow({ item }: { readonly item: OverviewThreadItem }) {
  const messages = useMessages();
  const pendingRequests = useAtomValue(
    environmentThreadDetails.pendingRequestsAtom(item.threadRef),
  );
  const canOperate = useEnvironmentScope(
    item.threadRef.environmentId,
    AuthOrchestrationOperateScope,
  );
  const respond = useAtomCommand(threadEnvironment.respondToApproval, { reportFailure: false });
  const [respondingId, setRespondingId] = useState<RuntimeRequestId | null>(null);

  const approvals =
    pendingRequests && pendingRequests.approvals.length > 0
      ? derivePendingApprovals(pendingRequests.approvals)
      : [];
  const activeApproval = approvals[0] ?? null;
  const userInputs = pendingRequests?.userInputs ?? [];

  const handleDecision = async (
    requestId: RuntimeRequestId,
    decision: ProviderApprovalDecision,
  ) => {
    if (!canOperate || respondingId !== null) return;
    setRespondingId(requestId);
    const result = await respond({
      environmentId: item.threadRef.environmentId,
      input: {
        threadId: item.threadRef.threadId,
        requestId,
        decision,
      },
    });
    setRespondingId(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: "审批提交失败",
        description: failure instanceof Error ? failure.message : String(failure),
      });
    } else if (result._tag === "Success") {
      toastManager.add({ type: "success", title: "已提交审批决定" });
    }
  };

  const statusBadge =
    item.status === "approval" ? (
      <Badge size="sm" variant="warning">
        <ShieldIcon className="size-3" />
        <span>待审批</span>
      </Badge>
    ) : item.status === "input" ? (
      <Badge size="sm" variant="info">
        <MessageCircleQuestionIcon className="size-3" />
        <span>待回复提问</span>
      </Badge>
    ) : (
      <Badge size="sm" variant="secondary">
        <UserCheckIcon className="size-3" />
        <span>访客待确认</span>
      </Badge>
    );

  const options = activeApproval
    ? orderApprovalOptionsForBanner(activeApproval.options ?? DEFAULT_APPROVAL_OPTIONS)
    : [];
  const canRespondLive = activeApproval?.responseCapability === "live";

  return (
    <article
      data-luna-overview-waiting-row={item.thread.id}
      className="flex flex-col gap-2.5 rounded-xl border border-warning/35 bg-card/80 px-4 py-3"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            {statusBadge}
            <span className="truncate text-sm font-medium text-foreground">
              {item.thread.title || "未命名会话"}
            </span>
          </div>
          <p className="text-2xs text-muted-foreground">
            {item.projectName} · 更新于 {formatRelativeTimeLabel(item.thread.updatedAt, messages)}
          </p>
        </div>

        <Link
          to="/$environmentId/$threadId"
          params={buildThreadRouteParams(item.threadRef)}
          className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-border bg-background px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-accent"
        >
          <span>打开会话</span>
          <ArrowUpRightIcon className="size-3.5" />
        </Link>
      </div>

      {activeApproval ? (
        <div className="space-y-2 rounded-lg border border-warning/25 bg-background/85 px-3 py-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-medium text-warning-foreground">
              {messages(APPROVAL_KIND_META[activeApproval.requestKind].label)}
              {approvals.length > 1 ? `（共 ${approvals.length} 项待审批）` : ""}
            </span>
            {activeApproval.appName ? (
              <Badge size="sm" variant="outline">
                {activeApproval.appName}
              </Badge>
            ) : null}
          </div>

          <code className="block max-h-24 overflow-auto whitespace-pre-wrap break-all font-mono text-xs text-foreground">
            {activeApproval.detail || "等待权限确认"}
          </code>

          {canRespondLive ? (
            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              {options.map((opt) => (
                <Button
                  key={opt.decision}
                  size="xs"
                  variant={approvalOptionButtonVariant(opt.decision, Boolean(opt.warning))}
                  disabled={!canOperate || respondingId !== null}
                  onClick={() => void handleDecision(activeApproval.requestId, opt.decision)}
                >
                  {resolveApprovalOptionLabel(
                    opt.label,
                    activeApproval.options === undefined,
                    messages,
                  )}
                </Button>
              ))}
            </div>
          ) : (
            <p className="text-2xs text-muted-foreground">
              当前请求需要进入会话处理或重启运行后响应。
            </p>
          )}
        </div>
      ) : userInputs.length > 0 ? (
        <p className="rounded-lg border border-border/60 bg-background/70 px-3 py-2 text-xs text-muted-foreground">
          {userInputs[0]?.questions[0]?.question ?? "智能体正在等待你的输入选择"}
        </p>
      ) : null}
    </article>
  );
}
