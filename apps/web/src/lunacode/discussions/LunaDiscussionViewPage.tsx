import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import {
  LunaDiscussionId,
  type LunaDiscussion,
  type LunaDiscussionControlAction,
  type LunaDiscussionMember,
  type LunaDiscussionTurn,
} from "@t3tools/contracts/lunaDiscussions";
import { useNavigate, useParams } from "@tanstack/react-router";
import {
  Columns2Icon,
  FileTextIcon,
  KanbanSquareIcon,
  ListIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  SendIcon,
  SquareIcon,
  Trash2Icon,
  UsersIcon,
} from "lucide-react";
import { useState } from "react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../../components/ui/popover";
import { SidebarInset } from "../../components/ui/sidebar";
import { toastManager } from "../../components/ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { resolveHostMember } from "@t3tools/shared/lunaDiscussion";
import { requestConfirmDialog } from "../../confirmDialog";
import { isElectron } from "~/env";
import { cn } from "~/lib/utils";
import { COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS } from "../../workspaceTitlebar";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";

const STATUS_LABELS: Record<LunaDiscussion["status"], string> = {
  active: "进行中",
  paused: "已暂停",
  concluded: "已总结",
};

const FORMAT_LABELS: Record<LunaDiscussion["format"], string> = {
  roundtable: "圆桌讨论",
  review: "代码审查",
  research: "并行调研",
};

const MEMBER_STATUS_LABELS: Record<LunaDiscussionMember["status"], string> = {
  idle: "待命",
  speaking: "发言中",
  awaiting: "等待授权",
  done: "已回应",
  error: "出错",
};

export function LunaDiscussionViewPage() {
  const navigate = useNavigate();
  const params = useParams({ strict: false }) as { readonly discussionId?: string };
  const discussionIdParam = params.discussionId ?? "";
  const environmentId = usePrimaryEnvironmentId();

  const listQuery = useEnvironmentQuery(
    environmentId ? serverEnvironment.lunaDiscussionsLive({ environmentId, input: {} }) : null,
  );
  const agentsQuery = useEnvironmentQuery(
    environmentId ? serverEnvironment.lunaAgents({ environmentId, input: {} }) : null,
  );

  const controlDiscussion = useAtomCommand(serverEnvironment.controlLunaDiscussion, {
    label: "control luna discussion",
    reportFailure: false,
  });
  const replyDiscussion = useAtomCommand(serverEnvironment.replyLunaDiscussion, {
    label: "reply luna discussion",
    reportFailure: false,
  });
  const newTopicDiscussion = useAtomCommand(serverEnvironment.newTopicLunaDiscussion, {
    label: "new topic luna discussion",
    reportFailure: false,
  });
  const updateMeta = useAtomCommand(serverEnvironment.updateLunaDiscussionMeta, {
    label: "update luna discussion meta",
    reportFailure: false,
  });
  const addMember = useAtomCommand(serverEnvironment.addLunaDiscussionMember, {
    label: "add luna discussion member",
    reportFailure: false,
  });
  const removeMember = useAtomCommand(serverEnvironment.removeLunaDiscussionMember, {
    label: "remove luna discussion member",
    reportFailure: false,
  });
  const deleteDiscussion = useAtomCommand(serverEnvironment.deleteLunaDiscussion, {
    label: "delete luna discussion",
    reportFailure: false,
  });
  const createLunaTask = useAtomCommand(serverEnvironment.createLunaTask, {
    label: "create task from discussion",
    reportFailure: false,
  });

  const canCreateTask = useAtomValue(
    environmentId
      ? serverEnvironment.createLunaTask.permissionAtom(environmentId)
      : serverEnvironment.createLunaTask.permissionAtom("local" as never),
  );

  const [viewMode, setViewMode] = useState<"sequential" | "side_by_side">("sequential");
  const [composerMode, setComposerMode] = useState<"reply" | "new_topic">("reply");
  const [composerText, setComposerText] = useState("");
  const [editingTitle, setEditingTitle] = useState<string | null>(null);
  const [newMemberLabel, setNewMemberLabel] = useState("");
  const [newMemberPresetId, setNewMemberPresetId] = useState("");
  const [creatingTask, setCreatingTask] = useState(false);

  const discussion = listQuery.data?.discussions.find((d) => d.id === discussionIdParam) ?? null;
  const agents = agentsQuery.data?.agents ?? [];

  if (!discussion) {
    return (
      <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
          <p className="text-sm text-muted-foreground">
            {listQuery.isPending ? "正在加载群聊讨论..." : "未找到该群聊讨论或已被删除。"}
          </p>
          <Button
            size="sm"
            variant="outline"
            onClick={() => void navigate({ to: "/discussions/new" })}
          >
            发起新的群聊讨论
          </Button>
        </div>
      </SidebarInset>
    );
  }

  const runControl = async (action: LunaDiscussionControlAction) => {
    if (!environmentId) return;
    const res = await controlDiscussion({
      environmentId,
      input: { id: discussion.id, action },
    });
    if (res._tag === "Failure" && !isAtomCommandInterrupted(res)) {
      toastManager.add({ type: "error", title: String(squashAtomCommandFailure(res)) });
    }
  };

  const handleSaveTitle = async () => {
    if (!environmentId || !editingTitle?.trim()) {
      setEditingTitle(null);
      return;
    }
    await updateMeta({
      environmentId,
      input: {
        id: discussion.id,
        title: TrimmedNonEmptyString.make(editingTitle.trim()),
      },
    });
    setEditingTitle(null);
  };

  const handleSendComposer = async () => {
    if (!environmentId || !composerText.trim()) return;
    if (composerMode === "reply") {
      const res = await replyDiscussion({
        environmentId,
        input: {
          id: discussion.id,
          content: TrimmedNonEmptyString.make(composerText.trim()),
        },
      });
      if (res._tag === "Failure" && !isAtomCommandInterrupted(res)) {
        toastManager.add({ type: "error", title: String(squashAtomCommandFailure(res)) });
        return;
      }
      setComposerText("");
      return;
    }

    const res = await newTopicDiscussion({
      environmentId,
      input: {
        id: discussion.id,
        topic: TrimmedNonEmptyString.make(composerText.trim()),
      },
    });
    if (res._tag === "Failure" && !isAtomCommandInterrupted(res)) {
      toastManager.add({ type: "error", title: String(squashAtomCommandFailure(res)) });
      return;
    }
    setComposerText("");
    setComposerMode("reply");
  };

  const handleAddMember = async () => {
    if (!environmentId || !newMemberLabel.trim()) return;
    const res = await addMember({
      environmentId,
      input: {
        id: discussion.id,
        member: {
          label: TrimmedNonEmptyString.make(newMemberLabel.trim()),
          ...(newMemberPresetId ? { agentPresetId: newMemberPresetId } : {}),
        },
      },
    });
    if (res._tag === "Failure") {
      if (!isAtomCommandInterrupted(res)) {
        toastManager.add({ type: "error", title: String(squashAtomCommandFailure(res)) });
      }
      return;
    }
    setNewMemberLabel("");
    setNewMemberPresetId("");
  };

  const handleRemoveMember = async (memberId: string) => {
    if (!environmentId) return;
    const res = await removeMember({
      environmentId,
      input: {
        id: discussion.id,
        memberId: TrimmedNonEmptyString.make(memberId),
      },
    });
    if (res._tag === "Failure" && !isAtomCommandInterrupted(res)) {
      toastManager.add({ type: "error", title: String(squashAtomCommandFailure(res)) });
    }
  };

  const handleDelete = async () => {
    if (!environmentId) return;
    const confirmed = await (requestConfirmDialog(`确定删除群聊讨论「${discussion.title}」？`, {
      variant: "destructive",
    }) ?? Promise.resolve(true));
    if (!confirmed) return;
    const res = await deleteDiscussion({
      environmentId,
      input: { id: LunaDiscussionId.make(discussion.id) },
    });
    if (res._tag === "Failure" && !isAtomCommandInterrupted(res)) {
      toastManager.add({ type: "error", title: String(squashAtomCommandFailure(res)) });
      return;
    }
    void navigate({ to: "/discussions/new" });
  };

  const handleCreateTaskFromConclusion = async () => {
    if (!environmentId || !discussion.conclusion || creatingTask || !canCreateTask) return;
    setCreatingTask(true);
    const res = await createLunaTask({
      environmentId,
      input: {
        title: TrimmedNonEmptyString.make(`讨论结论：${discussion.title}`.slice(0, 100)),
        details: `【群聊议题】\n${discussion.topic}\n\n【群聊结论】\n${discussion.conclusion}`,
        ...(discussion.projectId ? { projectId: discussion.projectId } : {}),
      },
    });
    setCreatingTask(false);
    if (res._tag === "Failure") {
      if (!isAtomCommandInterrupted(res)) {
        toastManager.add({ type: "error", title: String(squashAtomCommandFailure(res)) });
      }
      return;
    }
    toastManager.add({
      type: "success",
      title: `已从结论创建任务 #${res.value.task.shortId}`,
    });
    void navigate({
      to: "/tasks",
      search: { task: res.value.task.id },
    });
  };

  const insertMention = (label: string) => {
    setComposerText((prev) => `${prev}${prev && !prev.endsWith(" ") ? " " : ""}@${label} `);
  };

  const hostMemberId = resolveHostMember(discussion)?.id;
  const erroredMembers = discussion.members.filter((member) => member.status === "error");

  const roundsMap = new Map<number, Array<LunaDiscussionTurn>>();
  for (const turn of discussion.turns) {
    const existing = roundsMap.get(turn.round) ?? [];
    existing.push(turn);
    roundsMap.set(turn.round, existing);
  }
  const rounds = Array.from(roundsMap.entries()).sort(([a], [b]) => a - b);

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div
        data-luna-discussion-view={discussion.id}
        className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-background"
      >
        {/* Header */}
        <header
          data-luna-discussion-header="true"
          className={cn(
            "flex min-h-[var(--workspace-topbar-height)] flex-wrap items-center justify-between gap-3 border-b border-border/70 py-2.5 pl-(--workspace-gutter-start) pr-(--workspace-gutter-end)",
            isElectron && "drag-region wco:pr-(--workspace-native-controls-inset)",
            COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS,
          )}
        >
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              {editingTitle !== null ? (
                <input
                  type="text"
                  autoFocus
                  value={editingTitle}
                  onChange={(e) => setEditingTitle(e.target.value)}
                  onBlur={() => void handleSaveTitle()}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void handleSaveTitle();
                    if (e.key === "Escape") setEditingTitle(null);
                  }}
                  className="h-7 rounded-md border border-input bg-background px-2 text-sm font-semibold text-foreground"
                />
              ) : (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <button
                        type="button"
                        onClick={() => setEditingTitle(discussion.title)}
                        className="cursor-pointer truncate text-base font-semibold text-foreground hover:underline"
                      >
                        {discussion.title}
                      </button>
                    }
                  />
                  <TooltipPopup>点击修改标题</TooltipPopup>
                </Tooltip>
              )}
              <Badge size="sm" variant="outline">
                {FORMAT_LABELS[discussion.format]}
              </Badge>
              <Badge size="sm" variant={discussion.status === "active" ? "default" : "secondary"}>
                {STATUS_LABELS[discussion.status]}
              </Badge>
              <Badge size="sm" variant="secondary">
                第 {discussion.round}/{discussion.maxRounds} 轮
              </Badge>
            </div>
            <p className="truncate text-xs text-muted-foreground">{discussion.topic}</p>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 [-webkit-app-region:no-drag]">
            {/* View mode toggle */}
            <div className="inline-flex rounded-md border border-border bg-card p-0.5">
              <button
                type="button"
                data-luna-disc-view-toggle="sequential"
                onClick={() => setViewMode("sequential")}
                className={cn(
                  "inline-flex cursor-pointer items-center gap-1 rounded px-2 py-1 text-2xs transition-colors",
                  viewMode === "sequential"
                    ? "bg-muted font-medium text-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <ListIcon aria-hidden="true" className="size-3" />
                <span>时间线</span>
              </button>
              <button
                type="button"
                data-luna-disc-view-toggle="side_by_side"
                onClick={() => setViewMode("side_by_side")}
                className={cn(
                  "inline-flex cursor-pointer items-center gap-1 rounded px-2 py-1 text-2xs transition-colors",
                  viewMode === "side_by_side"
                    ? "bg-muted font-medium text-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <Columns2Icon aria-hidden="true" className="size-3" />
                <span>并排对比</span>
              </button>
            </div>

            {discussion.status === "active" ? (
              <>
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => void runControl("pause")}
                  data-luna-disc-control="pause"
                >
                  <PauseIcon aria-hidden="true" className="size-3.5" />
                  <span>暂停</span>
                </Button>
                <Button
                  size="xs"
                  variant="destructive-outline"
                  onClick={() => void runControl("stop")}
                  data-luna-disc-control="stop"
                >
                  <SquareIcon aria-hidden="true" className="size-3.5" />
                  <span>停止</span>
                </Button>
              </>
            ) : (
              <>
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => void runControl("resume")}
                  data-luna-disc-control="resume"
                >
                  <PlayIcon aria-hidden="true" className="size-3.5" />
                  <span>继续</span>
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => void runControl("next_round")}
                  data-luna-disc-control="next_round"
                >
                  <RefreshCwIcon aria-hidden="true" className="size-3.5" />
                  <span>下一轮</span>
                </Button>
                <Button
                  size="xs"
                  onClick={() => void runControl("conclude")}
                  data-luna-disc-control="conclude"
                >
                  <FileTextIcon aria-hidden="true" className="size-3.5" />
                  <span>生成结论</span>
                </Button>
              </>
            )}

            <Popover>
              <PopoverTrigger
                render={
                  <Button size="xs" variant="outline" data-luna-disc-members-trigger="true">
                    <UsersIcon aria-hidden="true" className="size-3.5" />
                    <span>成员 {discussion.members.length}/5</span>
                  </Button>
                }
              />
              <PopoverPopup className="w-80">
                <div className="space-y-3">
                  <p className="text-xs font-semibold text-foreground">
                    群聊成员（{discussion.members.length}/5）
                  </p>
                  <div className="space-y-1.5">
                    {discussion.members.map((m) => (
                      <div
                        key={m.id}
                        className="flex items-center justify-between gap-2 rounded-md border border-border/70 px-2.5 py-1.5 text-xs"
                      >
                        <span className="truncate font-medium">{m.label}</span>
                        <Button
                          size="xs"
                          variant="ghost"
                          disabled={discussion.members.length <= 2}
                          onClick={() => void handleRemoveMember(m.id)}
                        >
                          移除
                        </Button>
                      </div>
                    ))}
                  </div>
                  {discussion.members.length < 5 ? (
                    <div className="space-y-2 border-t border-border/60 pt-2">
                      <input
                        type="text"
                        value={newMemberLabel}
                        onChange={(e) => setNewMemberLabel(e.target.value)}
                        placeholder="新成员名称"
                        className="h-7 w-full rounded border border-input bg-background px-2 text-xs"
                      />
                      <select
                        value={newMemberPresetId}
                        onChange={(e) => setNewMemberPresetId(e.target.value)}
                        className="h-7 w-full rounded border border-input bg-background px-2 text-xs"
                      >
                        <option value="">自由角色</option>
                        {agents.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.name}
                          </option>
                        ))}
                      </select>
                      <Button
                        size="xs"
                        className="w-full"
                        disabled={!newMemberLabel.trim()}
                        onClick={() => void handleAddMember()}
                      >
                        <PlusIcon aria-hidden="true" className="size-3.5" />
                        <span>拉入群聊</span>
                      </Button>
                    </div>
                  ) : null}
                </div>
              </PopoverPopup>
            </Popover>

            <Button
              size="icon-xs"
              variant="ghost"
              aria-label="删除群聊讨论"
              onClick={() => void handleDelete()}
            >
              <Trash2Icon aria-hidden="true" className="size-3.5 text-muted-foreground" />
            </Button>
          </div>
        </header>

        {/* Live member status strip */}
        <div className="flex flex-wrap items-center gap-2 border-b border-border/50 bg-muted/20 px-5 py-2">
          {discussion.members.map((member) => {
            const isHost = member.id === hostMemberId;
            const tooltipText = [
              member.stance ? `视角：${member.stance}` : null,
              member.error ?? MEMBER_STATUS_LABELS[member.status],
            ]
              .filter(Boolean)
              .join(" · ");
            return (
              <Tooltip key={member.id}>
                <TooltipTrigger
                  render={
                    <div
                      data-luna-disc-member-status={member.status}
                      data-luna-disc-member-host={isHost ? "true" : undefined}
                      className="inline-flex items-center gap-1.5 rounded-full border border-border/70 bg-card px-2.5 py-0.5 text-2xs"
                    >
                      <span
                        className={cn(
                          "size-1.5 rounded-full",
                          member.status === "speaking" && "bg-info",
                          member.status === "awaiting" && "bg-warning",
                          member.status === "done" && "bg-success",
                          member.status === "error" && "bg-destructive",
                          member.status === "idle" && "bg-muted-foreground/50",
                        )}
                      />
                      <span className="font-medium text-foreground">{member.label}</span>
                      {isHost ? (
                        <Badge size="sm" variant="secondary">
                          主持
                        </Badge>
                      ) : null}
                      <span className="text-muted-foreground">
                        {MEMBER_STATUS_LABELS[member.status]}
                      </span>
                    </div>
                  }
                />
                <TooltipPopup>{tooltipText}</TooltipPopup>
              </Tooltip>
            );
          })}
        </div>

        {/* Transcript / Side-by-side container */}
        <div
          data-luna-disc-transcript={viewMode}
          className="scrollbar-gutter-both min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4"
        >
          {erroredMembers.length > 0 ? (
            <div
              data-luna-disc-errors="true"
              className="mx-auto max-w-4xl space-y-1.5 rounded-xl border border-destructive/40 bg-destructive/5 px-4 py-3 text-xs"
            >
              <p className="font-medium text-destructive">
                {discussion.turns.length === 0
                  ? "成员启动或首轮执行出错，已暂停："
                  : "部分成员本轮执行出错："}
              </p>
              <ul className="space-y-1 text-foreground/90">
                {erroredMembers.map((member) => (
                  <li key={member.id} className="break-words">
                    <span className="font-medium">{member.label}：</span>
                    <span className="text-muted-foreground">{member.error ?? "运行出错"}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {discussion.turns.length === 0 ? (
            erroredMembers.length === 0 ? (
              <div className="rounded-xl border border-dashed border-border p-8 text-center text-xs text-muted-foreground">
                {discussion.status === "paused"
                  ? "讨论已暂停，尚无成员发言。可点击右上角「继续」恢复讨论。"
                  : "成员正在准备首轮发言..."}
              </div>
            ) : null
          ) : viewMode === "sequential" ? (
            <div className="mx-auto max-w-4xl space-y-3">
              {discussion.turns.map((turn) => (
                <div
                  key={turn.id}
                  data-luna-disc-turn-role={turn.role}
                  className={cn(
                    "rounded-xl border p-3.5 text-xs",
                    turn.role === "system" &&
                      "border-dashed border-border/70 bg-muted/30 text-center text-muted-foreground",
                    turn.role === "user" && "border-primary/30 bg-primary/5",
                    turn.role === "member" && "border-border/75 bg-card",
                  )}
                >
                  <div className="mb-1.5 flex items-center justify-between gap-2 text-2xs text-muted-foreground">
                    <span className="font-semibold text-foreground">{turn.memberLabel}</span>
                    <span>第 {turn.round} 轮</span>
                  </div>
                  <div className="whitespace-pre-wrap leading-relaxed text-foreground/90">
                    {turn.content}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="space-y-5">
              {rounds.map(([roundNum, turnsInRound]) => {
                const userOrSystem = turnsInRound.filter((t) => t.role !== "member");
                const memberTurns = turnsInRound.filter((t) => t.role === "member");
                return (
                  <section key={roundNum} className="space-y-2.5">
                    <div className="flex items-center gap-2">
                      <Badge size="sm" variant="secondary">
                        第 {roundNum} 轮
                      </Badge>
                      <div className="h-px flex-1 bg-border/60" />
                    </div>
                    {userOrSystem.map((turn) => (
                      <div
                        key={turn.id}
                        className="rounded-lg border border-primary/25 bg-primary/5 px-3 py-2 text-xs"
                      >
                        <span className="font-medium text-foreground">{turn.memberLabel}：</span>
                        <span className="whitespace-pre-wrap text-foreground/90">
                          {turn.content}
                        </span>
                      </div>
                    ))}
                    {memberTurns.length > 0 ? (
                      <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
                        {memberTurns.map((turn) => (
                          <div
                            key={turn.id}
                            className="rounded-xl border border-border/75 bg-card p-3 text-xs"
                          >
                            <p className="mb-1.5 font-semibold text-foreground">
                              {turn.memberLabel}
                            </p>
                            <div className="whitespace-pre-wrap leading-relaxed text-foreground/90">
                              {turn.content}
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </section>
                );
              })}
            </div>
          )}

          {discussion.conclusion ? (
            <section
              data-luna-discussion-conclusion="true"
              className="mx-auto max-w-4xl space-y-3 rounded-2xl border border-primary/35 bg-primary/5 p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                  <FileTextIcon aria-hidden="true" className="size-4 text-primary" />
                  <span>群聊结论摘要</span>
                </div>
                <Button
                  size="xs"
                  disabled={creatingTask || !canCreateTask}
                  onClick={() => void handleCreateTaskFromConclusion()}
                  data-luna-discussion-to-task="true"
                >
                  <KanbanSquareIcon aria-hidden="true" className="size-3.5" />
                  <span>{creatingTask ? "创建中..." : "从结论创建看板任务"}</span>
                </Button>
              </div>
              <div className="whitespace-pre-wrap text-xs leading-relaxed text-foreground/90">
                {discussion.conclusion}
              </div>
            </section>
          ) : null}
        </div>

        {/* Bottom reply / new topic bar */}
        <footer className="border-t border-border/70 bg-card/50 px-5 py-3">
          <div className="mx-auto max-w-4xl space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setComposerMode("reply")}
                  className={cn(
                    "cursor-pointer rounded-md border px-2 py-0.5 text-2xs",
                    composerMode === "reply"
                      ? "border-primary bg-primary/10 font-medium text-foreground"
                      : "border-border text-muted-foreground",
                  )}
                >
                  发送插话
                </button>
                <button
                  type="button"
                  onClick={() => setComposerMode("new_topic")}
                  className={cn(
                    "cursor-pointer rounded-md border px-2 py-0.5 text-2xs",
                    composerMode === "new_topic"
                      ? "border-primary bg-primary/10 font-medium text-foreground"
                      : "border-border text-muted-foreground",
                  )}
                >
                  开启新话题
                </button>
              </div>

              {composerMode === "reply" ? (
                <div className="flex flex-wrap items-center gap-1">
                  {discussion.members.map((member) => (
                    <button
                      key={member.id}
                      type="button"
                      data-luna-disc-mention={member.id}
                      onClick={() => insertMention(member.label)}
                      className="cursor-pointer rounded bg-muted px-1.5 py-0.5 text-3xs text-muted-foreground hover:text-foreground"
                    >
                      @{member.label}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>

            <div className="flex items-end gap-2">
              <textarea
                rows={2}
                value={composerText}
                onChange={(e) => setComposerText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    void handleSendComposer();
                  }
                }}
                placeholder={
                  composerMode === "reply"
                    ? "插话追问（可用 @成员 仅唤醒指定成员回应，Cmd/Ctrl+Enter 发送）..."
                    : "输入同一群成员接下来要展开讨论的新议题..."
                }
                className="min-h-[40px] flex-1 rounded-lg border border-input bg-background px-3 py-2 text-xs text-foreground outline-none focus-visible:border-ring"
              />
              <Button
                size="sm"
                disabled={!composerText.trim()}
                onClick={() => void handleSendComposer()}
                data-luna-disc-send="true"
              >
                <SendIcon aria-hidden="true" className="size-3.5" />
                <span>{composerMode === "reply" ? "发送插话" : "开新话题"}</span>
              </Button>
            </div>
          </div>
        </footer>
      </div>
    </SidebarInset>
  );
}
