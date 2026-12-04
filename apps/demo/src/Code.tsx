import { cn } from "@hakeee/ui";
import { Check, Copy } from "lucide-react";
import { useState } from "react";

/** A code sample with a copy button. */
export function Code({ children, className }: { children: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className={cn("group relative", className)}>
      <pre className="overflow-x-auto rounded-md border bg-muted/50 p-3 pr-10 font-mono text-xs leading-relaxed">{children}</pre>
      <button
        type="button"
        aria-label="Copy code"
        className="absolute right-2 top-2 rounded p-1 text-muted-foreground opacity-60 hover:bg-muted hover:opacity-100"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(children);
            setCopied(true);
            setTimeout(() => setCopied(false), 1200);
          } catch {
            // no clipboard (insecure context): the text is selectable
          }
        }}
      >
        {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
      </button>
    </div>
  );
}
