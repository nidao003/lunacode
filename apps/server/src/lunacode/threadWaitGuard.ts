import type { ThreadId } from "@t3tools/contracts/baseSchemas";

const launchWakeCounts = new Map<string, number>();
const consecutiveWaitTimeouts = new Map<string, number>();

export const THREAD_WAIT_SPIN_WARNING =
  "This thread has no completion wake attached. Stop tight-polling t3_thread_wait; end your turn to report progress and wait for user direction, or use t3_thread_launch(wakeOnComplete: true) when launching.";

function waitKey(callerKey: string, threadId: ThreadId): string {
  return `${callerKey}::${threadId}`;
}

export function registerLaunchWakeSubscription(callerKey: string, threadId: ThreadId): void {
  const key = waitKey(callerKey, threadId);
  launchWakeCounts.set(key, (launchWakeCounts.get(key) ?? 0) + 1);
}

export function unregisterLaunchWakeSubscription(callerKey: string, threadId: ThreadId): void {
  const key = waitKey(callerKey, threadId);
  const current = launchWakeCounts.get(key) ?? 0;
  if (current <= 1) {
    launchWakeCounts.delete(key);
    return;
  }
  launchWakeCounts.set(key, current - 1);
}

export function hasLaunchWakeSubscription(callerKey: string, threadId: ThreadId): boolean {
  return (launchWakeCounts.get(waitKey(callerKey, threadId)) ?? 0) > 0;
}

export function recordThreadWaitTimeout(callerKey: string, threadId: ThreadId): number {
  const key = waitKey(callerKey, threadId);
  if (consecutiveWaitTimeouts.size > 2_000 && !consecutiveWaitTimeouts.has(key)) {
    const oldestKey = consecutiveWaitTimeouts.keys().next().value;
    if (oldestKey !== undefined) {
      consecutiveWaitTimeouts.delete(oldestKey);
    }
  }
  const next = (consecutiveWaitTimeouts.get(key) ?? 0) + 1;
  consecutiveWaitTimeouts.set(key, next);
  return next;
}

export function resetThreadWaitTimeout(callerKey: string, threadId: ThreadId): void {
  consecutiveWaitTimeouts.delete(waitKey(callerKey, threadId));
}
