import type { DeskAgentTaskState } from "@t3tools/shared/lunaDeskProtocol";

export type DeskLifecycleBucket = "needs-input" | "working" | "done";

export interface DeskLifecycleGroup<T> {
  readonly bucket: DeskLifecycleBucket;
  readonly label: string;
  readonly items: ReadonlyArray<T>;
}

export function getDeskAppMonogram(appId: string, appName: string): string {
  const id = appId.trim().toLowerCase();
  const name = appName.trim().toLowerCase();
  const combined = `${id} ${name}`;
  if (combined.includes("antigravity")) return "AG";
  if (combined.includes("claude")) return "CL";
  if (combined.includes("cursor")) return "CU";
  if (combined.includes("codex")) return "CX";
  if (
    combined.includes("terminal") ||
    combined.includes("ghostty") ||
    combined.includes("iterm") ||
    combined.includes("warp")
  ) {
    return "TM";
  }
  const clean = appName.trim() || appId.trim();
  if (!clean) return "AI";
  const parts = clean.split(/\s+/u).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0]![0] ?? ""}${parts[1]![0] ?? ""}`.toUpperCase();
  }
  return clean.slice(0, 2).toUpperCase();
}

function classifyWindowBucket(state: DeskAgentTaskState): DeskLifecycleBucket {
  if (state === "awaiting-approval" || state === "asking") return "needs-input";
  if (state === "running") return "working";
  return "done";
}

const BUCKET_META: ReadonlyArray<{
  readonly bucket: DeskLifecycleBucket;
  readonly label: string;
}> = [
  { bucket: "needs-input", label: "待处理" },
  { bucket: "working", label: "运行中" },
  { bucket: "done", label: "空闲 / 已完成" },
];

export function groupWindowsByLifecycle<T>(
  items: ReadonlyArray<T>,
  getState: (item: T) => DeskAgentTaskState,
): ReadonlyArray<DeskLifecycleGroup<T>> {
  const grouped: Record<DeskLifecycleBucket, T[]> = {
    "needs-input": [],
    working: [],
    done: [],
  };
  for (const item of items) {
    grouped[classifyWindowBucket(getState(item))].push(item);
  }
  const result: Array<DeskLifecycleGroup<T>> = [];
  for (const meta of BUCKET_META) {
    const bucketItems = grouped[meta.bucket];
    if (bucketItems.length > 0) {
      result.push({ bucket: meta.bucket, label: meta.label, items: bucketItems });
    }
  }
  return result;
}

export function getWindowBadgeClasses(state: DeskAgentTaskState): string {
  if (state === "awaiting-approval" || state === "asking") {
    return "border-warning/40 bg-warning-surface text-warning-foreground";
  }
  if (state === "running") {
    return "border-primary/30 bg-primary/10 text-primary";
  }
  if (state === "done") {
    return "border-success/30 bg-success/10 text-success-foreground";
  }
  return "border-border bg-secondary text-muted-foreground";
}
