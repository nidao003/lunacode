import {
  type ActiveTurnComposerAction,
  resolveComposerDispatchMode,
} from "@t3tools/client-runtime/state/composer-dispatch";

export type ComposerSendCardOptionId =
  | "send"
  | "send-new-thread"
  | "steer"
  | "queue"
  | "restart"
  | "interrupt"
  | "toggle-compact";

export interface ComposerSendCardOption {
  readonly id: ComposerSendCardOptionId;
  readonly label: string;
  readonly description: string;
  readonly shortcut: string | null;
  readonly primary?: boolean;
  readonly tone?: "default" | "destructive";
}

export interface BuildComposerSendCardOptionsInput {
  readonly isRunning: boolean;
  readonly canSteer: boolean;
  readonly canInterrupt: boolean;
  readonly followUpBehavior: ActiveTurnComposerAction;
  readonly hasSendableContent: boolean;
  readonly canSendToNewThread?: boolean | undefined;
  readonly alternateShortcutLabel?: string | null;
  readonly isMac: boolean;
  readonly compactTokens?: string | null;
  readonly keepFullHistory?: boolean;
}

export function buildComposerSendCardOptions(
  input: BuildComposerSendCardOptionsInput,
): ReadonlyArray<ComposerSendCardOption> {
  if (!input.hasSendableContent) {
    return [];
  }

  const keepFullHistory = input.keepFullHistory === true;
  const compactTokens = input.compactTokens ?? null;

  if (!input.isRunning) {
    const primaryOption: ComposerSendCardOption =
      compactTokens !== null && !keepFullHistory
        ? {
            id: "send",
            label: "压缩并发送",
            description: `先精简 ${compactTokens} 历史上下文再发送`,
            shortcut: "↵",
            primary: true,
          }
        : {
            id: "send",
            label: "发送消息",
            description: "立即发出当前消息开启或继续对话",
            shortcut: "↵",
            primary: true,
          };

    if (compactTokens === null) {
      return input.canSendToNewThread
        ? [
            primaryOption,
            {
              id: "send-new-thread",
              label: "发到新会话",
              description: "保持当前上下文，用这段提示另开一条干净新会话",
              shortcut: input.isMac ? "⌘⇧↩" : "Ctrl+Shift+↩",
            },
          ]
        : [primaryOption];
    }

    const idleOptions: Array<ComposerSendCardOption> = [
      primaryOption,
      {
        id: "toggle-compact",
        label: keepFullHistory ? "改为先压缩再发送" : "改为保留完整历史",
        description: keepFullHistory
          ? `发送前精简 ${compactTokens} 历史上下文`
          : `保留全部 ${compactTokens} 历史消息直接发送`,
        shortcut: compactTokens,
      },
    ];
    if (input.canSendToNewThread) {
      idleOptions.push({
        id: "send-new-thread",
        label: "发到新会话",
        description: "保持当前上下文，用这段提示另开一条干净新会话",
        shortcut: input.isMac ? "⌘⇧↩" : "Ctrl+Shift+↩",
      });
    }
    return idleOptions;
  }

  const primaryMode = resolveComposerDispatchMode({
    running: true,
    alternateModifier: false,
    activeTurnDefault: input.followUpBehavior,
    canSteer: input.canSteer,
  });
  const altShortcut = input.alternateShortcutLabel ?? (input.isMac ? "⌘↵" : "Ctrl+↵");

  const options: Array<ComposerSendCardOption> = [];
  if (primaryMode === "steer") {
    options.push(
      {
        id: "steer",
        label: "立刻插入当前轮",
        description: "将本条作为补充转向注入正在进行的回复",
        shortcut: "↵",
        primary: true,
      },
      {
        id: "queue",
        label: "加入发送队列",
        description: "等待当前回复完成后自动顺序发出",
        shortcut: altShortcut,
      },
    );
  } else {
    options.push({
      id: "queue",
      label: "加入发送队列",
      description: "等待当前回复完成后自动顺序发出",
      shortcut: "↵",
      primary: true,
    });
    if (input.canSteer) {
      options.push({
        id: "steer",
        label: "立刻插入当前轮",
        description: "将本条作为补充转向注入正在进行的回复",
        shortcut: altShortcut,
      });
    }
  }

  options.push({
    id: "restart",
    label: "中断并立刻发送",
    description: "中止当前生成并立即发送本条消息",
    shortcut: null,
  });

  if (input.canSendToNewThread) {
    options.push({
      id: "send-new-thread",
      label: "发到新会话",
      description: "不打扰当前运行，用这段提示另开一条干净新会话",
      shortcut: input.isMac ? "⌘⇧↩" : "Ctrl+Shift+↩",
    });
  }

  if (input.canInterrupt) {
    options.push({
      id: "interrupt",
      label: "仅中断当前生成",
      description: "停止输出，保留输入框内容不发送",
      shortcut: "Esc",
      tone: "destructive",
    });
  }

  return options;
}
