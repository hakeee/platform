import { ExternalLink, RotateCw } from "lucide-react";
import { useState } from "react";
import { cn } from "../lib/cn.js";
import { Button } from "./Button.js";

/**
 * Another app's page in an iframe, with its URL, reload and "open in tab".
 * Pages that forbid framing (X-Frame-Options, CSP frame-ancestors) show blank:
 * the note and "open in tab" are the way out.
 */
export function EmbedFrame({ src, title, className, height = "32rem" }: { src: string; title: string; className?: string; height?: string }) {
  const [generation, setGeneration] = useState(0);
  return (
    <div className={cn("flex flex-col overflow-hidden rounded-lg border border-border", className)}>
      <div className="flex items-center gap-2 border-b border-border bg-muted/50 px-2 py-1">
        <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground" title={src}>
          {src}
        </span>
        <Button variant="ghost" size="sm" aria-label="Reload" onClick={() => setGeneration((g) => g + 1)}>
          <RotateCw className="size-4" />
        </Button>
        <Button variant="ghost" size="sm" asChild>
          <a href={src} target="_blank" rel="noreferrer">
            <ExternalLink className="size-4" /> Open in tab
          </a>
        </Button>
      </div>
      <iframe key={generation} src={src} title={title} className="w-full flex-1 bg-background" style={{ height }} />
      <p className="border-t border-border px-2 py-1 text-xs text-muted-foreground">Blank? The page may refuse to be framed: open it in a tab.</p>
    </div>
  );
}
