/**
 * The search web part: `CommandPalette`, a search button for the app's
 * header that also opens with Ctrl+K (⌘K): the app's pages (from its nav) and
 * the modules' records, chosen with the arrow keys and opened with Enter.
 *
 * ```tsx
 * <mod.Component of={searchContract.components.CommandPalette} hrefOf={(ref) => (ref.startsWith("client:") ? `/clients/${ref.slice(7)}` : null)} />
 * ```
 */
import { useLanguage } from "@hakeee/i18n/react";
import { useNav, useNavigateHref, webModule } from "@hakeee/module-host/web";
import { fold } from "@hakeee/module-kit/records";
import { Button, cn, Dialog, DialogContent, DialogTitle, Input } from "@hakeee/ui";
import { useEffect, useState } from "react";
import { searchContract, type CommandPaletteProps } from "./contract.js";
import { searchStrings } from "./strings.js";

export { searchStrings } from "./strings.js";

const mod = webModule({ contract: searchContract, strings: searchStrings });

/** The value, once it has stayed the same for `ms`. */
function useSettled<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

interface Choice {
  key: string;
  group: "pages" | "records";
  label: string;
  hint?: string;
  href: string | null;
}

export function CommandPalette({ hrefOf, label }: CommandPaletteProps) {
  const t = mod.useT();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const mac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
  return (
    <>
      <Button variant="secondary" size="sm" className="gap-3 text-muted-foreground" onClick={() => setOpen(true)} aria-keyshortcuts="Control+K Meta+K">
        {label ?? t("button")}
        <kbd className="hidden rounded border bg-background px-1 text-[10px] sm:inline">{mac ? "⌘K" : "Ctrl K"}</kbd>
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="top-[20%] max-w-lg translate-y-0 gap-0 p-0">
          <DialogTitle className="sr-only">{t("title")}</DialogTitle>
          {open && <Palette hrefOf={hrefOf} onDone={() => setOpen(false)} />}
        </DialogContent>
      </Dialog>
    </>
  );
}

function Palette({ hrefOf, onDone }: { hrefOf: CommandPaletteProps["hrefOf"]; onDone: () => void }) {
  const t = mod.useT();
  const language = useLanguage();
  const nav = useNav();
  const go = useNavigateHref();
  const api = mod.useModule(searchContract);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const settled = useSettled(query.trim(), 200);
  const records = api.queries.search.useQuery({ query: settled || "-", language, limit: 12 }, { enabled: settled.length >= 2 });

  const q = fold(query.trim());
  const pages: Choice[] = nav
    .filter((n) => !q || fold(n.label).includes(q))
    .slice(0, q ? 6 : 8)
    .map((n) => ({ key: `page:${n.href}`, group: "pages", label: n.label, href: n.href }));
  const found: Choice[] =
    settled.length >= 2 && settled === query.trim()
      ? (records.data ?? []).map((r) => ({
          key: r.ref,
          group: "records",
          label: r.label,
          hint: [r.typeLabel, r.hint].filter(Boolean).join(" · "),
          href: hrefOf?.(r.ref) ?? null,
        }))
      : [];
  const choices = [...pages, ...found];
  const current = Math.min(index, Math.max(0, choices.length - 1));
  const open = (c: Choice | undefined) => {
    if (!c?.href) return;
    go(c.href)();
    onDone();
  };

  return (
    <div
      onKeyDown={(e) => {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          setIndex((current + 1) % Math.max(1, choices.length));
        } else if (e.key === "ArrowUp") {
          e.preventDefault();
          setIndex((current - 1 + choices.length) % Math.max(1, choices.length));
        } else if (e.key === "Enter") {
          e.preventDefault();
          open(choices[current]);
        }
      }}
    >
      <Input
        autoFocus
        aria-label={t("title")}
        placeholder={t("placeholder")}
        className="h-12 rounded-none border-0 border-b text-base focus-visible:ring-0 focus-visible:ring-offset-0"
        value={query}
        role="combobox"
        aria-expanded
        aria-controls="search-results"
        aria-activedescendant={choices[current] ? `search-${current}` : undefined}
        onChange={(e) => {
          setQuery(e.target.value);
          setIndex(0);
        }}
      />
      <div id="search-results" role="listbox" aria-label={t("title")} className="max-h-80 overflow-y-auto p-2">
        {(["pages", "records"] as const).map((group) => {
          const items = choices.map((c, i) => ({ c, i })).filter(({ c }) => c.group === group);
          if (!items.length) return null;
          return (
            <div key={group} role="group" aria-label={t(group)} className="pb-2">
              <p className="px-2 py-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t(group)}</p>
              {items.map(({ c, i }) => (
                <div
                  key={c.key}
                  id={`search-${i}`}
                  role="option"
                  aria-selected={i === current}
                  aria-disabled={!c.href || undefined}
                  onMouseEnter={() => setIndex(i)}
                  onClick={() => open(c)}
                  className={cn(
                    "flex cursor-pointer items-baseline gap-2 rounded-md px-2 py-1.5 text-sm",
                    i === current && "bg-muted",
                    !c.href && "cursor-default opacity-60",
                  )}
                >
                  <span className="font-medium">{c.label}</span>
                  {c.hint && <span className="truncate text-xs text-muted-foreground">{c.hint}</span>}
                  {!c.href && <span className="ml-auto text-xs text-muted-foreground">{t("noPage")}</span>}
                </div>
              ))}
            </div>
          );
        })}
        {settled.length >= 2 && records.isFetching && !found.length && <p className="px-2 py-1 text-sm text-muted-foreground">{t("searching")}</p>}
        {!choices.length && !records.isFetching && <p className="px-2 py-1 text-sm text-muted-foreground">{t("nothing")}</p>}
      </div>
      <p className="border-t px-3 py-2 text-xs text-muted-foreground">{t("hint")}</p>
    </div>
  );
}

/** The search web module: `CommandPalette`. */
export const searchWeb = mod.define({ components: { CommandPalette } });
export default searchWeb;
