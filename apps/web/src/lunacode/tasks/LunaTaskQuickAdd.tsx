import { useState } from "react";

import { Button } from "../../components/ui/button";

export function LunaTaskQuickAdd({
  onClose,
  onCreate,
}: {
  readonly onClose: () => void;
  readonly onCreate: (title: string) => Promise<boolean>;
}) {
  const [title, setTitle] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async () => {
    const trimmed = title.trim();
    if (!trimmed || submitting) return;
    setSubmitting(true);
    const created = await onCreate(trimmed);
    setSubmitting(false);
    if (created) {
      setTitle("");
      onClose();
    }
  };

  return (
    <div
      data-luna-task-quick-add="true"
      className="space-y-2 rounded-xl border border-primary/40 bg-card p-2.5 shadow-xs"
    >
      <input
        type="text"
        autoFocus
        aria-label="快速新建任务标题"
        value={title}
        disabled={submitting}
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void handleSubmit();
          } else if (e.key === "Escape") {
            e.preventDefault();
            onClose();
          }
        }}
        placeholder="输入任务标题后按 Enter 创建..."
        className="h-8 w-full rounded-md border border-input bg-background px-2.5 text-xs text-foreground outline-none focus-visible:border-ring"
      />
      <div className="flex items-center justify-end gap-1.5">
        <Button size="xs" variant="ghost" disabled={submitting} onClick={onClose}>
          取消
        </Button>
        <Button
          size="xs"
          disabled={submitting || !title.trim()}
          onClick={() => void handleSubmit()}
        >
          {submitting ? "创建中..." : "创建"}
        </Button>
      </div>
    </div>
  );
}
