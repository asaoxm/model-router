"use client";

import { useState } from "react";
import { cn } from "@/lib/utils/cn";
import { Icon } from "./icon";

export function CodeBlock({
  code,
  language,
  className,
  showCopy = true,
}: {
  code: string;
  language?: string;
  className?: string;
  showCopy?: boolean;
}) {
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className={cn("group relative min-w-0 max-w-full overflow-hidden rounded-lg bg-surface-container-highest", className)}>
      <div className="flex items-center justify-between border-b border-outline-variant/60 px-3 py-1.5">
        <span className="type-label-medium uppercase tracking-wide text-on-surface-variant">{language ?? "text"}</span>
        {showCopy ? (
          <button
            type="button"
            onClick={copy}
            aria-label={copied ? "Copied" : "Copy code"}
            className="inline-flex items-center gap-1 rounded-pill px-2 py-1 type-label-medium text-on-surface-variant hover:bg-on-surface/8"
          >
            <Icon name={copied ? "check" : "content_copy"} size={16} />
            {copied ? "Copied" : "Copy"}
          </button>
        ) : null}
      </div>
      <pre tabIndex={0} aria-label="Code" className="m3-scroll overflow-x-auto p-3 font-mono text-[13px] leading-5 text-on-surface">
        <code>{code}</code>
      </pre>
    </div>
  );
}
