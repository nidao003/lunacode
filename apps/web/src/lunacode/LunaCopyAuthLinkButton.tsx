import { useEffect, useRef, useState } from "react";
import { CheckIcon, CopyIcon } from "lucide-react";
import { Button } from "~/components/ui/button";

export function LunaCopyAuthLinkButton({
  url,
  disabled,
  className,
}: {
  readonly url: string;
  readonly disabled?: boolean | undefined;
  readonly className?: string | undefined;
}) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the temporary copied feedback timer on unmount
  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const handleCopy = () => {
    if (!url || disabled) return;
    void navigator.clipboard.writeText(url).then(
      () => {
        setCopied(true);
        if (timerRef.current !== null) {
          window.clearTimeout(timerRef.current);
        }
        timerRef.current = window.setTimeout(() => {
          setCopied(false);
          timerRef.current = null;
        }, 2_000);
      },
      () => setCopied(false),
    );
  };

  return (
    <Button
      type="button"
      size="sm"
      variant="ghost-muted"
      disabled={disabled}
      className={className}
      onClick={handleCopy}
    >
      {copied ? (
        <CheckIcon aria-hidden className="size-3.5" />
      ) : (
        <CopyIcon aria-hidden className="size-3.5" />
      )}
      <span>{copied ? "已复制" : "复制登录链接"}</span>
    </Button>
  );
}
