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

export function isCurrentDeskDevice(
  deviceEnvironmentId: string,
  currentDeviceId: string | null,
): boolean {
  return Boolean(currentDeviceId && deviceEnvironmentId === currentDeviceId);
}

export function getWindowBadgeClasses(state: DeskAgentTaskState): string {
  if (state === "awaiting-approval" || state === "asking") {
    return "border-warning/40 bg-warning-surface text-warning-foreground";
  }
  if (state === "running") {
    return "border-primary/30 bg-primary/10 text-primary";
  }
  if (state === "done") {
    return "border-success/30 bg-success-foreground/10 text-success-foreground";
  }
  return "border-border bg-secondary text-muted-foreground";
}

const PINYIN_BOUNDARIES: ReadonlyArray<readonly [string, string]> = [
  ["a", "啊"],
  ["b", "芭"],
  ["c", "擦"],
  ["d", "搭"],
  ["e", "蛾"],
  ["f", "发"],
  ["g", "噶"],
  ["h", "哈"],
  ["j", "击"],
  ["k", "喀"],
  ["l", "垃"],
  ["m", "妈"],
  ["n", "拿"],
  ["o", "哦"],
  ["p", "啪"],
  ["q", "期"],
  ["r", "然"],
  ["s", "撒"],
  ["t", "塌"],
  ["w", "挖"],
  ["x", "昔"],
  ["y", "压"],
  ["z", "匝"],
];

const COMMON_CHAR_INITIALS: Readonly<Record<string, string>> = {
  备: "b",
  忘: "w",
  录: "l",
  微: "w",
  信: "x",
  终: "z",
  端: "d",
  访: "f",
  达: "d",
  系: "x",
  统: "t",
  设: "s",
  置: "z",
  飞: "f",
  书: "s",
  钉: "d",
  邮: "y",
  件: "j",
  日: "r",
  历: "l",
  照: "z",
  片: "p",
  音: "y",
  乐: "y",
  浏: "l",
  览: "l",
  器: "q",
  计: "j",
  算: "s",
  机: "j",
  预: "y",
  文: "w",
  稿: "g",
  本: "b",
  地: "d",
  图: "t",
  桌: "z",
  面: "m",
  窗: "c",
  口: "k",
};

function chineseCharToInitial(char: string): string {
  const known = COMMON_CHAR_INITIALS[char];
  if (known) return known;
  if (!/[\u4e00-\u9fff]/u.test(char)) return "";
  for (let i = PINYIN_BOUNDARIES.length - 1; i >= 0; i -= 1) {
    const entry = PINYIN_BOUNDARIES[i]!;
    if (char.localeCompare(entry[1], "zh-Hans-CN") >= 0) {
      return entry[0];
    }
  }
  return "";
}

/**
 * Extracts ASCII initials + Chinese pinyin initials for Snug-style App Library search
 * (e.g. "备忘录" -> "bwl", "终端" -> "zd", "VS Code" -> "vc").
 */
export function toPinyinInitials(text: string): string {
  let out = "";
  let inAsciiWord = false;
  for (const ch of text) {
    if (/[a-zA-Z0-9]/u.test(ch)) {
      if (!inAsciiWord) {
        out += ch.toLowerCase();
        inAsciiWord = true;
      }
      continue;
    }
    inAsciiWord = false;
    const py = chineseCharToInitial(ch);
    if (py) out += py;
  }
  return out;
}

export function matchesDeskWindowQuery(
  item: {
    readonly appName: string;
    readonly windowTitle: string;
    readonly bundleId?: string;
  },
  rawQuery: string,
): boolean {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return true;
  const hay = `${item.appName} ${item.windowTitle} ${item.bundleId ?? ""}`.toLowerCase();
  if (hay.includes(q)) return true;
  const initials = `${toPinyinInitials(item.appName)}${toPinyinInitials(item.windowTitle)}`;
  return initials.includes(q);
}
