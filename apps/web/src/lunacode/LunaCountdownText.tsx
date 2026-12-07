import { useNowMinute } from "~/hooks/useNowMinute";

interface LunaCountdownTextProps {
  readonly emptyText?: string;
  readonly className?: string;
  readonly render: (nowMs: number) => string | null;
}

/**
 * Isolates minute-tick re-renders to the tiny countdown label itself, preventing
 * parent Bento dashboards and charts from re-rendering every minute.
 */
export function LunaCountdownText({ emptyText = "", className, render }: LunaCountdownTextProps) {
  const nowMinute = useNowMinute();
  const parsed = Date.parse(`${nowMinute}:00Z`);
  const text = Number.isNaN(parsed) ? null : render(parsed);

  return <span className={className}>{text ?? emptyText}</span>;
}
