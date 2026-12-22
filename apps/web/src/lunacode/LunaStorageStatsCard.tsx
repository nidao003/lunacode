import { useAtomSet } from "@effect/atom-react";
import { useState } from "react";
import { SettingsGroup } from "~/components/settings/SettingsGroup";
import { useOptionalSettingsScope } from "~/components/settings/SettingsScopeContext";
import { Button } from "~/components/ui/button";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)} ${units[unitIndex]}`;
}

export function LunaStorageStatsCard() {
  const settingsScope = useOptionalSettingsScope();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const environmentId = settingsScope?.environment?.environmentId ?? primaryEnvironmentId;
  const [, setRefreshCount] = useState(0);

  const query = useEnvironmentQuery(
    environmentId ? serverEnvironment.lunaStorageStats({ environmentId, input: {} }) : null,
  );
  const refresh = useAtomSet(serverEnvironment.refreshLunaStorageStats);
  const stats = query.data ?? null;
  const busy = query.isPending;

  const handleRefresh = () => {
    if (!environmentId) return;
    setRefreshCount((prev) => prev + 1);
    refresh(environmentId);
  };

  return (
    <SettingsGroup>
      <div className="space-y-3 p-4 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-sm font-medium text-foreground">本地存储占用（只读）</div>
            <p className="mt-0.5 text-muted-foreground">
              仅统计当前服务端状态目录下的会话数据库、附件缓存与 LunaCode
              托管数据，不会修改或删除任何文件。
            </p>
          </div>
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={!environmentId || busy}
            onClick={handleRefresh}
          >
            {busy ? "统计中..." : "刷新"}
          </Button>
        </div>

        {!environmentId ? (
          <p className="text-muted-foreground">当前未连接可用环境。</p>
        ) : query.error ? (
          <p role="alert" className="text-destructive">
            无法读取本地存储统计：{query.error}
          </p>
        ) : stats ? (
          <div className="space-y-2">
            <div className="flex items-center justify-between rounded-md border border-border/70 bg-muted/25 px-3 py-2">
              <span className="font-medium text-foreground">合计占用</span>
              <span className="font-mono text-sm font-semibold text-foreground tabular-nums">
                {formatBytes(stats.totalBytes)}
              </span>
            </div>
            <div className="divide-y divide-border/60 rounded-md border border-border/70">
              {stats.buckets.map((bucket) => (
                <div key={bucket.key} className="flex items-center justify-between gap-3 px-3 py-2">
                  <div className="min-w-0">
                    <div className="truncate font-medium text-foreground">{bucket.label}</div>
                    <div className="text-2xs text-muted-foreground tabular-nums">
                      {bucket.exists
                        ? `${bucket.entryCount} 项${bucket.truncated ? "（已按上限抽样截断）" : ""}`
                        : "目录不存在"}
                    </div>
                  </div>
                  <span className="shrink-0 font-mono text-foreground tabular-nums">
                    {bucket.exists ? formatBytes(bucket.bytes) : "0 B"}
                  </span>
                </div>
              ))}
            </div>
            <p className="truncate font-mono text-2xs text-muted-foreground">
              目录：{stats.stateDir}
            </p>
          </div>
        ) : (
          <p className="text-muted-foreground">正在统计…</p>
        )}
      </div>
    </SettingsGroup>
  );
}
