import type { WorkLogEntry } from "../session-logic";

export interface WorkRailProgress {
  readonly total: number;
  readonly completed: number;
  readonly hasFailure: boolean;
  readonly ratio: number;
}

function parseIsoMs(value: unknown): number | null {
  if (typeof value !== "string" || value.length === 0) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Estimates wall-clock duration covered by a collapsed/expanded work group from its
 * entry timestamps. Returns `undefined` when under 1 second or timestamps are missing.
 */
export function computeWorkGroupDurationMs(
  entries: ReadonlyArray<WorkLogEntry>,
): number | undefined {
  if (entries.length === 0) return undefined;
  let minStart = Infinity;
  let maxEnd = -Infinity;

  for (const entry of entries) {
    const item = entry.projectedItem?.item;
    const itemStarted =
      item && typeof item === "object" && "startedAt" in item
        ? parseIsoMs((item as { startedAt?: unknown }).startedAt)
        : null;
    const itemCompleted =
      item && typeof item === "object" && "completedAt" in item
        ? parseIsoMs((item as { completedAt?: unknown }).completedAt)
        : null;
    const createdMs = parseIsoMs(entry.createdAt);
    const itemUpdated =
      item && typeof item === "object" && "updatedAt" in item
        ? parseIsoMs((item as { updatedAt?: unknown }).updatedAt)
        : null;

    const startCandidate = itemStarted ?? createdMs;
    const endCandidate = itemCompleted ?? itemUpdated ?? createdMs;

    if (startCandidate !== null && startCandidate < minStart) {
      minStart = startCandidate;
    }
    if (endCandidate !== null && endCandidate > maxEnd) {
      maxEnd = endCandidate;
    }
  }

  if (!Number.isFinite(minStart) || !Number.isFinite(maxEnd)) return undefined;
  const diff = maxEnd - minStart;
  return diff >= 1000 ? diff : undefined;
}

function formatCompactDuration(durationMs: number | undefined): string | null {
  if (durationMs === undefined || !Number.isFinite(durationMs) || durationMs < 1000) {
    return null;
  }
  const totalSeconds = Math.round(durationMs / 1000);
  if (totalSeconds < 60) {
    return `${totalSeconds}s`;
  }
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
}

export function formatWorkGroupMeta(hiddenCount: number, durationMs?: number): string | null {
  const durationLabel = formatCompactDuration(durationMs);
  if (hiddenCount <= 1 && durationLabel === null) {
    return null;
  }
  if (hiddenCount > 1 && durationLabel !== null) {
    return `${hiddenCount} 步 · ${durationLabel}`;
  }
  if (hiddenCount > 1) {
    return `${hiddenCount} 步`;
  }
  return durationLabel;
}

export function computeWorkRailProgress(entries: ReadonlyArray<WorkLogEntry>): WorkRailProgress {
  const total = entries.length;
  if (total === 0) {
    return { total: 0, completed: 0, hasFailure: false, ratio: 0 };
  }

  let completed = 0;
  let hasFailure = false;
  for (const entry of entries) {
    if (
      entry.tone === "error" ||
      entry.toolLifecycleStatus === "failed" ||
      entry.toolLifecycleStatus === "declined"
    ) {
      hasFailure = true;
    }
    if (
      entry.toolLifecycleStatus === "completed" ||
      entry.toolLifecycleStatus === "failed" ||
      entry.toolLifecycleStatus === "declined" ||
      entry.toolLifecycleStatus === "stopped" ||
      (entry.toolLifecycleStatus === undefined && entry.tone !== "thinking")
    ) {
      completed += 1;
    }
  }

  const ratio = Math.min(1, Math.max(0, completed / total));
  return { total, completed, hasFailure, ratio };
}
