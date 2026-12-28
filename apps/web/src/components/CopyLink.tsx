import { Button } from "@knurl/ui";
import { useEffect, useRef, useState, type ReactNode } from "react";

/** Copying uses nothing up. Where a page may not copy, the link itself is there to select. */
export function CopyLink({
  url,
  primary = false,
  beside,
}: {
  url: string;
  primary?: boolean;
  /** Another button in the same row: both are then as wide as their text. */
  beside?: ReactNode;
}) {
  const [copied, setCopied] = useState<"no" | "yes" | "failed">("no");
  const field = useRef<HTMLInputElement>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied("yes");
    } catch {
      setCopied("failed");
    }
  };
  useEffect(() => {
    if (copied === "failed") field.current?.select();
  }, [copied]);
  const button = (
    <Button variant={primary ? "primary" : "secondary"} onClick={() => void copy()}>
      Copy link
    </Button>
  );
  return (
    <div className="stack copy-link">
      {beside ? (
        <div className="training-block__actions">
          {button}
          {beside}
        </div>
      ) : (
        button
      )}
      <p role="status">{copied === "yes" && "Link copied."}</p>
      {copied === "failed" && (
        <label className="stack">
          <span className="label">Copy this link</span>
          <input ref={field} className="input" readOnly value={url} onFocus={(e) => e.target.select()} />
        </label>
      )}
    </div>
  );
}
