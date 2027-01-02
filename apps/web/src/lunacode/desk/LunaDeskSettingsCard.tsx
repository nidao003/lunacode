import {
  CheckCircle2Icon,
  ExternalLinkIcon,
  FolderSearchIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
} from "lucide-react";
import { useEffect, useState } from "react";

import { SettingsGroup } from "~/components/settings/SettingsGroup";
import { Button } from "~/components/ui/button";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { getLunaAccessToken } from "../cloudAuth";
import {
  type DeskAuditEntry,
  disableDeskDevice,
  enableDeskDevice,
  fetchDeskAudit,
  resolveEffectiveDeskServerUrl,
  setDeskDevicePreauthorized,
} from "./deskApi";

interface DeskHostConfig {
  readonly enabled: boolean;
  readonly preauthorized: boolean;
  readonly launchAgentEnabled: boolean;
  readonly terminalLogTailEnabled: boolean;
}

interface DeskHostStatus {
  readonly supported: boolean;
  readonly binaryPath: string | null;
  readonly running: boolean;
  readonly connectConfigured?: boolean;
  readonly state: string;
  readonly reasonCode: string | null;
  readonly permScreen: boolean;
  readonly permAccessibility: boolean;
  readonly displayCount: number;
  readonly config: DeskHostConfig;
  readonly logPath: string;
}

type DeskPermissionAction =
  | "request-screen"
  | "request-accessibility"
  | "open-screen-settings"
  | "open-accessibility-settings"
  | "reveal-binary";

interface DeskBridge {
  readonly getDeskHostStatus?: () => Promise<DeskHostStatus>;
  readonly setDeskHostConfig?: (config: DeskHostConfig) => Promise<DeskHostStatus>;
  readonly restartDeskHost?: () => Promise<DeskHostStatus>;
  readonly deskPermissionAction?: (payload: {
    readonly action: DeskPermissionAction;
  }) => Promise<boolean>;
  readonly respondDeskConsent?: (payload: {
    readonly title: string;
    readonly detail: string;
    readonly action: "session" | "preauthorize" | "enable";
  }) => Promise<boolean>;
  readonly syncDeskHostConnect?: (payload: {
    readonly connectUrl: string;
    readonly environmentId: string;
    readonly bearerToken: string;
  }) => Promise<boolean>;
}

function getDeskBridge(): DeskBridge | null {
  if (typeof window === "undefined") return null;
  const candidate = (window as { readonly lunaDesktopBridge?: DeskBridge }).lunaDesktopBridge;
  return candidate?.getDeskHostStatus ? candidate : null;
}

export function LunaDeskSettingsCard() {
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const [status, setStatus] = useState<DeskHostStatus | null>(null);
  const [audit, setAudit] = useState<ReadonlyArray<DeskAuditEntry>>([]);
  const [feedback, setFeedback] = useState<string | null>(null);

  const refresh = async () => {
    const activeBridge = getDeskBridge();
    if (!activeBridge?.getDeskHostStatus) return;
    const next = await activeBridge.getDeskHostStatus().catch(() => null);
    setStatus(next);
    const entries = await fetchDeskAudit().catch(() => []);
    setAudit(entries.slice(0, 8));
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Loads native macOS desk-host IPC status on mount.
  useEffect(() => {
    let active = true;
    const activeBridge = getDeskBridge();
    if (!activeBridge?.getDeskHostStatus) return;
    void activeBridge
      .getDeskHostStatus()
      .catch(() => null)
      .then((next) => {
        if (active) setStatus(next);
      });
    void fetchDeskAudit()
      .catch(() => [])
      .then((entries) => {
        if (active) setAudit(entries.slice(0, 8));
      });
    return () => {
      active = false;
    };
  }, []);

  const needsPermissionSetup = Boolean(
    status?.supported && (!status.permScreen || !status.permAccessibility),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Polls macOS TCC permission state every 2.5s while onboarding permissions are still missing, stopping once granted.
  useEffect(() => {
    if (!needsPermissionSetup) return;
    const activeBridge = getDeskBridge();
    if (!activeBridge?.getDeskHostStatus) return;
    const timer = window.setInterval(() => {
      void activeBridge
        .getDeskHostStatus?.()
        .then((next) => {
          if (next) setStatus(next);
        })
        .catch(() => undefined);
    }, 2_500);
    return () => window.clearInterval(timer);
  }, [needsPermissionSetup]);

  const bridge = getDeskBridge();

  const runPermissionAction = async (action: DeskPermissionAction, hint: string) => {
    if (!bridge?.deskPermissionAction) return;
    await bridge.deskPermissionAction({ action }).catch(() => false);
    setFeedback(hint);
    window.setTimeout(() => {
      void refresh();
    }, 800);
  };

  const updateConfig = async (
    patch: Partial<DeskHostConfig>,
    confirmAction?: "enable" | "preauthorize",
  ) => {
    if (!status || !bridge?.setDeskHostConfig) return;
    if (confirmAction && bridge.respondDeskConsent) {
      const ok = await bridge.respondDeskConsent({
        title: confirmAction === "preauthorize" ? "确认开启预授权" : "确认启用远程桌面",
        detail:
          confirmAction === "preauthorize"
            ? "开启后本人常用设备可跳过连接确认弹窗；AI 任务审批仍需本人逐项确认。"
            : "启用后将启动本机 luna-desk-host 服务，需要屏幕录制与辅助功能权限。",
        action: confirmAction,
      });
      if (!ok) return;
    }
    const next = await bridge.setDeskHostConfig({ ...status.config, ...patch });
    setStatus(next);
    if (primaryEnvironmentId) {
      const serverUrl = resolveEffectiveDeskServerUrl();
      const bearerToken = await getLunaAccessToken();
      if (patch.enabled === true) {
        await enableDeskDevice(primaryEnvironmentId).catch(() => undefined);
      } else if (patch.enabled === false) {
        await disableDeskDevice(primaryEnvironmentId).catch(() => undefined);
      }
      if (patch.preauthorized !== undefined) {
        await setDeskDevicePreauthorized(primaryEnvironmentId, patch.preauthorized).catch(
          () => undefined,
        );
      }
      if (next.config.enabled && serverUrl && bearerToken && bridge.syncDeskHostConnect) {
        await bridge
          .syncDeskHostConnect({
            connectUrl: serverUrl,
            environmentId: primaryEnvironmentId,
            bearerToken,
          })
          .catch(() => undefined);
      }
    }
    setFeedback(
      next.config.enabled && (!next.permScreen || !next.permAccessibility)
        ? "已保存配置。请按上方权限向导授予「屏幕录制 / 辅助功能」并重启 Helper。"
        : "已保存本机远程桌面配置。",
    );
  };

  const handleRestartHelper = async () => {
    if (!bridge?.restartDeskHost) return;
    const restarted = await bridge.restartDeskHost().catch(() => null);
    if (restarted) setStatus(restarted);
    if (restarted?.config.enabled && primaryEnvironmentId && bridge.syncDeskHostConnect) {
      const serverUrl = resolveEffectiveDeskServerUrl();
      const bearerToken = await getLunaAccessToken().catch(() => null);
      if (serverUrl && bearerToken) {
        await bridge
          .syncDeskHostConnect({
            connectUrl: serverUrl,
            environmentId: primaryEnvironmentId,
            bearerToken,
          })
          .catch(() => undefined);
        const refreshed = await bridge.getDeskHostStatus?.().catch(() => null);
        if (refreshed) setStatus(refreshed);
      }
    }
    setFeedback("已重启本机 Helper 并重新同步信令心跳。");
  };

  return (
    <SettingsGroup>
      <div className="space-y-3 p-4 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-sm font-medium text-foreground">
              原生远程桌面与 AI 窗口接手（LUNA-046）
            </div>
            <p className="mt-0.5 text-muted-foreground">
              配置独立保存在 <code>~/.t3/userdata/lunacode/desk-host.json</code>，不改动官方数据库。
            </p>
          </div>
          {bridge ? (
            <div className="flex items-center gap-1.5">
              <Button size="xs" variant="outline" onClick={() => void refresh()}>
                刷新状态
              </Button>
              <Button size="xs" variant="outline" onClick={() => void handleRestartHelper()}>
                重启 Helper
              </Button>
            </div>
          ) : null}
        </div>

        {!bridge ? (
          <p className="text-muted-foreground">
            当前为浏览器模式。请在 macOS 或 Windows 的 LunaCode 桌面端管理本机被控开关与开机自启。
          </p>
        ) : !status?.supported ? (
          <p className="text-muted-foreground">
            当前仅支持 macOS / Windows 作为被控端，控制端全平台可用。
          </p>
        ) : (
          <div className="space-y-2.5">
            <div className="rounded-lg border border-border bg-muted/30 p-2.5 font-mono text-2xs text-foreground">
              运行态：{status.running ? "运行中" : "未运行"}（{status.state}）｜ 信令心跳：
              {status.connectConfigured ? "已同步" : "待同步"} ｜ 显示器：
              {status.displayCount} ｜ 屏幕录制：{status.permScreen ? "已授权" : "缺失"} ｜
              辅助功能：
              {status.permAccessibility ? "已授权" : "缺失"}
            </div>

            {needsPermissionSetup ? (
              <div className="space-y-3 rounded-xl border border-warning/45 bg-warning-surface p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
                    <ShieldAlertIcon className="size-4 text-warning-foreground" />
                    <span>
                      需要授予 macOS 系统权限（还差{" "}
                      {Number(!status.permScreen) + Number(!status.permAccessibility)} 项）
                    </span>
                  </div>
                  <span className="text-3xs text-muted-foreground">每 2.5 秒自动检测状态</span>
                </div>

                <div className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
                  <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex items-center gap-1.5 font-medium text-foreground">
                        {status.permScreen ? (
                          <CheckCircle2Icon className="size-3.5 text-success-foreground" />
                        ) : (
                          <ShieldAlertIcon className="size-3.5 text-warning-foreground" />
                        )}
                        <span>1. 屏幕录制</span>
                        <span
                          className={`rounded-full px-1.5 py-0 text-3xs ${
                            status.permScreen
                              ? "bg-success/15 text-success-foreground"
                              : "bg-warning/15 text-warning-foreground"
                          }`}
                        >
                          {status.permScreen ? "已授权" : "待授权"}
                        </span>
                      </div>
                      <p className="text-2xs text-muted-foreground">
                        用于实时采集 Mac 屏幕与识别运行中的窗口。
                      </p>
                    </div>
                    {!status.permScreen ? (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Button
                          size="xs"
                          variant="default"
                          onClick={() =>
                            void runPermissionAction(
                              "request-screen",
                              "已触发系统授权并打开「屏幕录制」设置。勾选 luna-desk-host 后请点击「重启 Helper 生效」。",
                            )
                          }
                        >
                          <ExternalLinkIcon className="size-3" />
                          请求授权并打开设置
                        </Button>
                        <Button
                          size="xs"
                          variant="outline"
                          onClick={() =>
                            void runPermissionAction(
                              "reveal-binary",
                              "已在 Finder 中高亮 luna-desk-host，可直接将其拖入系统设置的「屏幕录制」列表并勾选。",
                            )
                          }
                        >
                          <FolderSearchIcon className="size-3" />
                          定位可执行文件
                        </Button>
                      </div>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex items-center gap-1.5 font-medium text-foreground">
                        {status.permAccessibility ? (
                          <CheckCircle2Icon className="size-3.5 text-success-foreground" />
                        ) : (
                          <ShieldAlertIcon className="size-3.5 text-warning-foreground" />
                        )}
                        <span>2. 辅助功能</span>
                        <span
                          className={`rounded-full px-1.5 py-0 text-3xs ${
                            status.permAccessibility
                              ? "bg-success/15 text-success-foreground"
                              : "bg-warning/15 text-warning-foreground"
                          }`}
                        >
                          {status.permAccessibility ? "已授权" : "待授权"}
                        </span>
                      </div>
                      <p className="text-2xs text-muted-foreground">
                        用于远程鼠标点击、中文输入法上屏、手机适配屏窗口铺满与无损归位。
                      </p>
                    </div>
                    {!status.permAccessibility ? (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Button
                          size="xs"
                          variant="default"
                          onClick={() =>
                            void runPermissionAction(
                              "request-accessibility",
                              "已触发辅助功能授权并打开系统设置，勾选 luna-desk-host 后即可生效。",
                            )
                          }
                        >
                          <ExternalLinkIcon className="size-3" />
                          请求授权并打开设置
                        </Button>
                        <Button
                          size="xs"
                          variant="outline"
                          onClick={() =>
                            void runPermissionAction(
                              "reveal-binary",
                              "已在 Finder 中高亮 luna-desk-host，可直接将其拖入系统设置的「辅助功能」列表并勾选。",
                            )
                          }
                        >
                          <FolderSearchIcon className="size-3" />
                          定位可执行文件
                        </Button>
                      </div>
                    ) : null}
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-2xs text-muted-foreground">
                  <span>
                    若系统设置列表中未自动出现条目，请点「定位可执行文件」将{" "}
                    <code>luna-desk-host</code> 拖入列表勾选；勾选屏幕录制后需重启 Helper 生效。
                  </span>
                  <div className="flex items-center gap-1.5">
                    <Button size="xs" variant="default" onClick={() => void handleRestartHelper()}>
                      <RefreshCwIcon className="size-3" />
                      我已勾选，重启 Helper 生效
                    </Button>
                  </div>
                </div>
              </div>
            ) : null}
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={status.config.enabled}
                onChange={(e) =>
                  void updateConfig(
                    { enabled: e.target.checked },
                    e.target.checked ? "enable" : undefined,
                  )
                }
              />
              <span>
                {status.logPath.includes("desk-host-win.log")
                  ? "启用本机远程桌面被控（Windows Electron + Win32 助手）"
                  : "启用本机远程桌面被控（luna-desk-host）"}
              </span>
            </label>
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={status.config.preauthorized}
                onChange={(e) =>
                  void updateConfig(
                    { preauthorized: e.target.checked },
                    e.target.checked ? "preauthorize" : undefined,
                  )
                }
              />
              <span>允许本人已登录设备免连接确认（任务审批仍强制本人确认）</span>
            </label>
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={status.config.launchAgentEnabled}
                onChange={(e) => void updateConfig({ launchAgentEnabled: e.target.checked })}
              />
              <span>
                {status.logPath.includes("desk-host-win.log")
                  ? "开机登录后自动启动 LunaCode（保持 Windows 在线可被控）"
                  : "写入开机自启 LaunchAgent（KeepAlive 崩溃自重启）"}
              </span>
            </label>
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={status.config.terminalLogTailEnabled}
                onChange={(e) => void updateConfig({ terminalLogTailEnabled: e.target.checked })}
              />
              <span>允许本地终端输出尾随模式匹配（默认关，原文不上传）</span>
            </label>
            <div className="text-2xs text-muted-foreground">日志路径：{status.logPath}</div>
          </div>
        )}

        {audit.length > 0 ? (
          <div className="space-y-1 border-t border-border pt-2">
            <div className="text-2xs font-medium text-muted-foreground">最近审计事件（无内容）</div>
            {audit.map((entry) => (
              <div key={entry.id} className="font-mono text-2xs text-muted-foreground">
                {new Date(entry.ts).toLocaleString()} · {entry.event}
              </div>
            ))}
          </div>
        ) : null}

        {feedback ? <div className="text-2xs text-muted-foreground">{feedback}</div> : null}
      </div>
    </SettingsGroup>
  );
}
