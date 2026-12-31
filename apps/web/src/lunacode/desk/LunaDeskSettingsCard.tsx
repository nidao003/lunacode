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

interface DeskBridge {
  readonly getDeskHostStatus?: () => Promise<DeskHostStatus>;
  readonly setDeskHostConfig?: (config: DeskHostConfig) => Promise<DeskHostStatus>;
  readonly restartDeskHost?: () => Promise<DeskHostStatus>;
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
    const bridge = getDeskBridge();
    if (!bridge?.getDeskHostStatus) return;
    const next = await bridge.getDeskHostStatus().catch(() => null);
    setStatus(next);
    const entries = await fetchDeskAudit().catch(() => []);
    setAudit(entries.slice(0, 8));
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Loads native macOS desk-host IPC status on mount.
  useEffect(() => {
    let active = true;
    const bridge = getDeskBridge();
    if (!bridge?.getDeskHostStatus) return;
    void bridge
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

  const bridge = getDeskBridge();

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
    setFeedback("已保存本机远程桌面配置。");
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
            当前为浏览器模式。请在 macOS 的 LunaCode.app 桌面端管理本机被控权限与 LaunchAgent。
          </p>
        ) : !status?.supported ? (
          <p className="text-muted-foreground">当前仅支持 macOS 作为被控端，控制端全平台可用。</p>
        ) : (
          <div className="space-y-2.5">
            <div className="rounded-lg border border-border bg-muted/30 p-2.5 font-mono text-2xs text-foreground">
              运行态：{status.running ? "运行中" : "未运行"}（{status.state}）｜ 信令心跳：
              {status.connectConfigured ? "已同步" : "待同步"} ｜ 显示器：
              {status.displayCount} ｜ 屏幕录制：{status.permScreen ? "已授权" : "缺失"} ｜
              辅助功能：
              {status.permAccessibility ? "已授权" : "缺失"}
            </div>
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
              <span>启用本机远程桌面被控（luna-desk-host）</span>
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
              <span>写入开机自启 LaunchAgent（KeepAlive 崩溃自重启）</span>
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
