/**
 * The snippets web part: the team's pages, Notion-style, and `SnippetPicker`
 * for other modules' editors. Install `snippetsWeb` with the app's web
 * modules; others show the picker through the contract:
 *
 * ```tsx
 * <mod.Component of={snippetsContract.components.SnippetPicker} tag="topic" onInsert={(text) => setBody((b) => b + text)} />
 * ```
 *
 * Pages are written in the user's language, its fallbacks
 * (`<LanguageProvider fallbacks>`) and any language a page already has; each
 * language has its own title and blocks. They save as people type.
 */
import { formatDateTime, languages as languageInfo, pick } from "@hakeee/i18n";
import { useLanguage, useLanguageSettings } from "@hakeee/i18n/react";
import { Link, ModuleRpcError, PersonName, useCan, useMe, useNavigate, useWebHost, webModule, type PageProps } from "@hakeee/module-host/web";
import {
  Alert,
  AlertDescription,
  Badge,
  BlockEditor,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Input,
  matchesSearch,
  Popover,
  PopoverContent,
  PopoverTrigger,
  SegmentedControl,
  type BlockEditorLabels,
  type EditorBlock,
} from "@hakeee/ui";
import { ChevronRight, Ellipsis, FileText, Plus, Search, Star } from "lucide-react";
import { useEffect, useRef, useState, type DragEvent, type ReactNode } from "react";
import { linkedPages, mergeContent, sameContent, textToBlocks, type Block } from "./blocks.js";
import { snippetsContract, type Snippet, type SnippetPickerProps } from "./contract.js";
import { snippetsStrings } from "./strings.js";

export { snippetsStrings } from "./strings.js";

const mod = webModule({ contract: snippetsContract, strings: snippetsStrings });
type T = ReturnType<typeof mod.useT>;
type Text = Record<string, string>;
type Content = Record<string, Block[]>;

const ICONS = [
  "📄",
  "📝",
  "📚",
  "📌",
  "💡",
  "✅",
  "⭐",
  "🐕",
  "🐾",
  "🦴",
  "🎾",
  "🏃",
  "🎯",
  "🧠",
  "❤️",
  "⚠️",
  "📅",
  "🗂️",
  "🔖",
  "🧩",
  "🛠️",
  "🎓",
  "📣",
  "💬",
  "🏠",
  "🌳",
  "☀️",
  "🔥",
  "💰",
  "📦",
];

function problemText(t: T, error: unknown): string {
  if (error instanceof ModuleRpcError) {
    if (error.status === 403) return t("error.forbidden");
    if (error.status === 404) return t("error.notFound");
    if (error.status === 400) return /under itself|same library/.test(error.message) ? t("error.place") : t("error.invalid");
  }
  return t("error.other");
}

function Problem({ children }: { children: ReactNode }) {
  return children ? (
    <Alert variant="destructive">
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  ) : null;
}

/** A page's title in the user's language (or another it has), or "Untitled". */
/** The divisions pages can be kept for (none without the app's `divisions`). */
function useDivisions() {
  const language = useLanguage();
  return mod.useModule(snippetsContract).queries.divisions.useQuery({ language }).data ?? [];
}

function useTitle() {
  const t = mod.useT();
  const { language, fallbacks } = useLanguageSettings();
  return (s: Pick<Snippet, "title">) => pick(s.title, language, fallbacks) || t("untitled");
}

/** Runs a command, refreshes the list and keeps the last refusal to show. */
function useRun() {
  const t = mod.useT();
  const snippets = mod.useModule(snippetsContract);
  const [problem, setProblem] = useState<string | null>(null);
  const run = async <R,>(action: () => Promise<R>): Promise<R | undefined> => {
    setProblem(null);
    try {
      return await action();
    } catch (error) {
      setProblem(problemText(t, error));
      return undefined;
    } finally {
      await snippets.queries.list.invalidate();
    }
  };
  return { run, problem };
}
type Run = ReturnType<typeof useRun>["run"];

// --- the tree --------------------------------------------------------------------------

/** The library a page is in: the org's, the caller's private pages, or the shared one. */
type Library = "org" | "private" | "shared";
const libraryOf = (p: Pick<Snippet, "shared" | "private">): Library => (p.shared ? "shared" : p.private ? "private" : "org");

/** Pages under each page (null = top), per library, in order. Pages whose parent isn't shown go to the top. */
function childrenOf(pages: readonly Snippet[]) {
  const ids = new Set(pages.map((p) => p.id));
  const map = new Map<string, Snippet[]>();
  for (const p of [...pages].sort((a, b) => a.sort - b.sort || a.id - b.id)) {
    const key = `${libraryOf(p)}:${p.parentId !== null && ids.has(p.parentId) ? p.parentId : "top"}`;
    map.set(key, [...(map.get(key) ?? []), p]);
  }
  return (library: Library, parentId: number | "top") => map.get(`${library}:${parentId}`) ?? [];
}

/** The page and the pages above it, top first. */
function trail(pages: readonly Snippet[], page: Snippet): Snippet[] {
  const byId = new Map(pages.map((p) => [p.id, p]));
  const out = [page];
  for (let p = page; p.parentId !== null && byId.has(p.parentId) && out.length < 20;) out.unshift((p = byId.get(p.parentId)!));
  return out;
}

function Sidebar({ pages, current, run, manageShared }: { pages: readonly Snippet[]; current?: number; run: Run; manageShared: boolean }) {
  const t = mod.useT();
  const titleOf = useTitle();
  const snippets = mod.useModule(snippetsContract);
  const navigate = useNavigate();
  const [search, setSearch] = useState("");
  const kids = childrenOf(pages.filter((p) => !p.archived));
  const favorites = pages.filter((p) => p.favorite && !p.archived);
  const found = search.trim()
    ? pages.filter((p) => !p.archived && matchesSearch(search, ...Object.values(p.title), ...Object.values(p.body), ...p.tags)).slice(0, 30)
    : null;
  /** A page at the top of a library, or under a page (it joins that page's library). */
  const create = async (library: Library, parentId: number | null = null) => {
    const page = await run(() =>
      snippets.commands.create.call(
        parentId !== null ? { parentId } : library === "shared" ? { shared: true } : library === "private" ? { private: true } : {},
      ),
    );
    if (page) navigate(snippetsContract.pages.page, { id: page.id });
  };
  const archived = pages.filter((p) => p.archived).length;

  return (
    <nav aria-label={t("pages")} className="flex flex-col gap-4 text-sm">
      <div className="relative">
        <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
        <Input
          type="search"
          aria-label={t("search")}
          placeholder={t("search")}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="h-9 pl-8"
        />
      </div>
      {found ? (
        <ul className="space-y-0.5" aria-label={t("results")}>
          {found.length === 0 && <li className="px-2 text-muted-foreground">{t("noMatch")}</li>}
          {found.map((p) => (
            <li key={p.id}>
              <Link to={snippetsContract.pages.page} params={{ id: p.id }} className="block rounded px-2 py-1 hover:bg-accent">
                <span className="mr-1.5">{p.icon ?? "📄"}</span>
                {titleOf(p)}
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <>
          {favorites.length > 0 && (
            <Group title={t("favorites")}>
              {favorites.map((p) => (
                <li key={p.id}>
                  <Link
                    to={snippetsContract.pages.page}
                    params={{ id: p.id }}
                    className={`flex items-center gap-1.5 rounded px-2 py-1 hover:bg-accent ${p.id === current ? "bg-accent font-medium" : ""}`}
                  >
                    <span>{p.icon ?? "📄"}</span>
                    <span className="truncate">{titleOf(p)}</span>
                  </Link>
                </li>
              ))}
            </Group>
          )}
          {(["org", "private", "shared"] as const).map((library) => (
            <Group
              key={library}
              title={library === "shared" ? t("shared") : library === "private" ? t("private") : t("own")}
              hint={library === "shared" ? t("sharedHint") : library === "private" ? t("privateHint") : undefined}
              action={
                (library !== "shared" || manageShared) && (
                  <button
                    type="button"
                    aria-label={library === "shared" ? t("newShared") : library === "private" ? t("newPrivate") : t("new")}
                    title={library === "shared" ? t("newShared") : library === "private" ? t("newPrivate") : t("new")}
                    className="rounded bg-transparent p-0.5 text-muted-foreground hover:bg-accent"
                    onClick={() => void create(library)}
                  >
                    <Plus className="h-4 w-4" />
                  </button>
                )
              }
            >
              {kids(library, "top").length === 0 && <li className="px-2 text-muted-foreground">{t("noPages")}</li>}
              {kids(library, "top").map((p) => (
                <TreeItem
                  key={p.id}
                  page={p}
                  depth={0}
                  kids={kids}
                  current={current}
                  run={run}
                  mayWrite={library !== "shared" || manageShared}
                  manageShared={manageShared}
                  onCreate={create}
                />
              ))}
            </Group>
          ))}
          {archived > 0 && (
            <Link to={snippetsContract.pages.library} className="px-2 text-muted-foreground hover:underline">
              {t.plural("archivedCount", archived)}
            </Link>
          )}
        </>
      )}
    </nav>
  );
}

function Group({ title, hint, action, children }: { title: string; hint?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={title} className="space-y-1">
      <h2 className="flex items-center justify-between px-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground" title={hint}>
        {title}
        {action}
      </h2>
      <ul className="space-y-0.5">{children}</ul>
    </section>
  );
}

function TreeItem({
  page,
  depth,
  kids,
  current,
  run,
  mayWrite,
  manageShared,
  onCreate,
}: {
  page: Snippet;
  depth: number;
  kids: ReturnType<typeof childrenOf>;
  current?: number;
  run: Run;
  mayWrite: boolean;
  manageShared: boolean;
  onCreate(library: Library, parentId: number): Promise<void>;
}) {
  const t = mod.useT();
  const titleOf = useTitle();
  const snippets = mod.useModule(snippetsContract);
  const children = kids(libraryOf(page), page.id);
  const division = useDivisions().find((d) => d.id === page.divisionId)?.name;
  const [open, setOpen] = useState(depth === 0 && children.some((c) => c.id === current));
  const [drop, setDrop] = useState<"before" | "inside" | "after" | null>(null);
  // The page shown and the pages above it are open.
  const isOpen = open || page.id === current || (current !== undefined && contains(kids, page, current));

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    const id = Number(e.dataTransfer.getData("text/x-page"));
    const where = drop;
    setDrop(null);
    if (!id || id === page.id || !where) return;
    if (where === "inside") {
      setOpen(true);
      void run(() => snippets.commands.place.call({ id, parentId: page.id, index: children.length }));
    } else {
      const siblings = kids(libraryOf(page), page.parentId ?? "top").filter((p) => p.id !== id);
      const index = siblings.findIndex((p) => p.id === page.id) + (where === "after" ? 1 : 0);
      void run(() => snippets.commands.place.call({ id, parentId: page.parentId, index }));
    }
  };

  return (
    <li data-page={page.id}>
      <div
        className={`group/item flex items-center gap-0.5 rounded pr-1 ${page.id === current ? "bg-accent font-medium" : "hover:bg-accent/60"} ${drop === "inside" ? "ring-2 ring-primary" : ""} ${drop === "before" ? "shadow-[0_-2px_0_var(--primary)]" : ""} ${drop === "after" ? "shadow-[0_2px_0_var(--primary)]" : ""}`}
        style={{ paddingLeft: `${depth * 0.75}rem` }}
        draggable={mayWrite}
        onDragStart={(e) => {
          e.dataTransfer.setData("text/x-page", String(page.id));
          e.dataTransfer.effectAllowed = "move";
        }}
        onDragOver={(e) => {
          if (!mayWrite || !e.dataTransfer.types.includes("text/x-page")) return;
          e.preventDefault();
          const box = e.currentTarget.getBoundingClientRect();
          const y = (e.clientY - box.top) / (box.height || 1);
          setDrop(y < 0.25 ? "before" : y > 0.75 ? "after" : "inside");
        }}
        onDragLeave={() => setDrop(null)}
        onDrop={onDrop}
      >
        <button
          type="button"
          aria-label={isOpen ? t("collapse", { title: titleOf(page) }) : t("expand", { title: titleOf(page) })}
          aria-expanded={isOpen}
          className={`flex h-6 w-5 shrink-0 items-center justify-center rounded bg-transparent p-0 text-muted-foreground hover:bg-accent ${children.length ? "" : "invisible"}`}
          onClick={() => setOpen(!isOpen)}
        >
          <ChevronRight className={`h-3.5 w-3.5 transition-transform ${isOpen ? "rotate-90" : ""}`} />
        </button>
        <Link to={snippetsContract.pages.page} params={{ id: page.id }} className="flex min-w-0 flex-1 items-center gap-1.5 py-1">
          <span>{page.icon ?? "📄"}</span>
          <span className="truncate">{titleOf(page)}</span>
          {page.parentId === null && division && (
            <span className="shrink-0 rounded bg-muted px-1 text-[10px] text-muted-foreground" data-division={page.divisionId}>
              {division}
            </span>
          )}
        </Link>
        {mayWrite && (
          <span className="flex opacity-0 focus-within:opacity-100 group-hover/item:opacity-100">
            <button
              type="button"
              aria-label={t("newSubpage", { title: titleOf(page) })}
              title={t("newSubpageShort")}
              className="rounded bg-transparent p-0.5 text-muted-foreground hover:bg-background"
              onClick={() => (setOpen(true), void onCreate(libraryOf(page), page.id))}
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
            <PageMenu page={page} run={run} manageShared={manageShared} small />
          </span>
        )}
      </div>
      {isOpen && children.length > 0 && (
        <ul className="space-y-0.5">
          {children.map((c) => (
            <TreeItem
              key={c.id}
              page={c}
              depth={depth + 1}
              kids={kids}
              current={current}
              run={run}
              mayWrite={mayWrite}
              manageShared={manageShared}
              onCreate={onCreate}
            />
          ))}
        </ul>
      )}
    </li>
  );
}

function contains(kids: ReturnType<typeof childrenOf>, page: Snippet, id: number): boolean {
  return kids(libraryOf(page), page.id).some((c) => c.id === id || contains(kids, c, id));
}

/** Favourite, duplicate, move between libraries, archive. */
function PageMenu({ page, run, manageShared, small = false }: { page: Snippet; run: Run; manageShared: boolean; small?: boolean }) {
  const t = mod.useT();
  const snippets = mod.useModule(snippetsContract);
  const navigate = useNavigate();
  const mayWrite = !page.shared || manageShared;
  const me = useMe();
  const divisions = useDivisions();
  const orgPage = !page.shared && !page.private;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={t("pageMenu")}
          title={t("pageMenu")}
          className={`rounded bg-transparent p-0.5 text-muted-foreground hover:bg-accent ${small ? "" : "h-8 w-8"}`}
        >
          <Ellipsis className={small ? "h-3.5 w-3.5" : "mx-auto h-4 w-4"} />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuItem onSelect={() => void run(() => snippets.commands.setFavorite.call({ id: page.id, favorite: !page.favorite }))}>
          <Star />
          {page.favorite ? t("unfavorite") : t("favorite")}
        </DropdownMenuItem>
        {mayWrite && (
          <DropdownMenuItem
            onSelect={() =>
              void run(() => snippets.commands.duplicate.call({ id: page.id })).then((copy) => copy && navigate(snippetsContract.pages.page, { id: copy.id }))
            }
          >
            {t("duplicate")}
          </DropdownMenuItem>
        )}
        {manageShared && !page.private && (
          <DropdownMenuItem onSelect={() => void run(() => snippets.commands.move.call({ id: page.id, shared: !page.shared }))}>
            {page.shared ? t("toOwn") : t("toShared")}
          </DropdownMenuItem>
        )}
        {!page.shared && (page.private || page.createdBy === me) && (
          <DropdownMenuItem onSelect={() => void run(() => snippets.commands.setPrivate.call({ id: page.id, private: !page.private }))}>
            {page.private ? t("toTeam") : t("toPrivate")}
          </DropdownMenuItem>
        )}
        {orgPage && divisions.length > 0 && (
          <>
            <DropdownMenuSeparator />
            {divisions
              .filter((d) => d.mine && d.id !== page.divisionId)
              .map((d) => (
                <DropdownMenuItem key={d.id} onSelect={() => void run(() => snippets.commands.setDivision.call({ id: page.id, divisionId: d.id }))}>
                  {t("toDivision", { name: d.name })}
                </DropdownMenuItem>
              ))}
            {page.divisionId !== null && (
              <DropdownMenuItem onSelect={() => void run(() => snippets.commands.setDivision.call({ id: page.id, divisionId: null }))}>
                {t("toWholeOrg")}
              </DropdownMenuItem>
            )}
          </>
        )}
        {mayWrite && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              destructive={!page.archived}
              onSelect={() => void run(() => snippets.commands.setArchived.call({ id: page.id, archived: !page.archived }))}
            >
              {page.archived ? t("restore") : t("archive")}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// --- layout ---------------------------------------------------------------------------

function Layout({ current, children }: { current?: number; children(pages: readonly Snippet[], run: Run, manageShared: boolean): ReactNode }) {
  const t = mod.useT();
  const snippets = mod.useModule(snippetsContract);
  const manageShared = useCan("snippets:manageShared");
  const list = snippets.queries.list.useQuery({ includeArchived: true });
  const { run, problem } = useRun();
  return (
    <div className="grid gap-6 md:grid-cols-[15rem_minmax(0,1fr)]">
      <aside className={current === undefined ? "" : "max-md:hidden"}>
        {list.data ? (
          <Sidebar pages={list.data} current={current} run={run} manageShared={manageShared} />
        ) : (
          <p className="text-sm text-muted-foreground">{t("loading")}</p>
        )}
      </aside>
      <div className="min-w-0 space-y-4">
        <Problem>{problem}</Problem>
        {list.isError ? <Problem>{problemText(t, list.error)}</Problem> : list.data ? children(list.data, run, manageShared) : null}
      </div>
    </div>
  );
}

function LibraryPage() {
  return <Layout>{(pages, run) => <Home pages={pages} run={run} />}</Layout>;
}

/** Recently changed pages, the tags, and what's archived. */
function Home({ pages, run }: { pages: readonly Snippet[]; run: Run }) {
  const t = mod.useT();
  const language = useLanguage();
  const titleOf = useTitle();
  const snippets = mod.useModule(snippetsContract);
  const navigate = useNavigate();
  const live = pages.filter((p) => !p.archived);
  const recent = [...live].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 8);
  const tags = [...new Set(live.flatMap((p) => p.tags))].sort((a, b) => a.localeCompare(b));
  const archived = pages.filter((p) => p.archived);
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return (
    <main className="space-y-8">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold">{t("title")}</h1>
          <p className="max-w-2xl text-sm text-muted-foreground">{t("intro")}</p>
        </div>
        <Button onClick={() => void run(() => snippets.commands.create.call({})).then((p) => p && navigate(snippetsContract.pages.page, { id: p.id }))}>
          <Plus className="h-4 w-4" />
          {t("new")}
        </Button>
      </header>
      {live.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("empty")}</p>
      ) : (
        <section className="space-y-2" aria-label={t("recent")}>
          <h2 className="font-semibold">{t("recent")}</h2>
          <ul className="grid gap-2 sm:grid-cols-2">
            {recent.map((p) => (
              <li key={p.id}>
                <Link
                  to={snippetsContract.pages.page}
                  params={{ id: p.id }}
                  className="block h-full space-y-1 rounded-lg border bg-card p-3 hover:bg-accent/50"
                >
                  <span className="flex items-center gap-1.5 font-medium">
                    <span>{p.icon ?? "📄"}</span>
                    {titleOf(p)}
                  </span>
                  <span className="line-clamp-2 text-sm text-muted-foreground">{pick(p.body, language, []) || Object.values(p.body)[0] || ""}</span>
                  <span className="block text-xs text-muted-foreground">
                    {p.updatedBy !== null && <PersonName id={p.updatedBy} you={t("you")} />} · {formatDateTime(p.updatedAt, language, zone)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
      {tags.length > 0 && (
        <section className="space-y-2" aria-label={t("tags")}>
          <h2 className="font-semibold">{t("tags")}</h2>
          <div className="flex flex-wrap gap-2">
            {tags.map((tag) => (
              <span key={tag} className="space-x-1">
                <Badge variant="secondary">{tag}</Badge>
                <span className="text-xs text-muted-foreground">{live.filter((p) => p.tags.includes(tag)).length}</span>
              </span>
            ))}
          </div>
        </section>
      )}
      {archived.length > 0 && (
        <section className="space-y-2" aria-label={t("archive.title")}>
          <h2 className="font-semibold">{t("archive.title")}</h2>
          <ul className="divide-y rounded-lg border text-sm">
            {archived.map((p) => (
              <li key={p.id} className="flex items-center gap-2 px-3 py-2" data-snippet={p.id}>
                <span>{p.icon ?? "📄"}</span>
                <Link to={snippetsContract.pages.page} params={{ id: p.id }} className="flex-1 hover:underline">
                  {titleOf(p)}
                </Link>
                <Button size="sm" variant="ghost" onClick={() => void run(() => snippets.commands.setArchived.call({ id: p.id, archived: false }))}>
                  {t("restore")}
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}

// --- a page ----------------------------------------------------------------------------

function PagePage({ params }: PageProps<typeof snippetsContract.pages.page>) {
  return (
    <Layout current={params.id}>
      {(pages, run, manageShared) => {
        const page = pages.find((p) => p.id === params.id);
        return page ? <PageView key={page.id} page={page} pages={pages} run={run} manageShared={manageShared} /> : <NotFound />;
      }}
    </Layout>
  );
}

function NotFound() {
  const t = mod.useT();
  return (
    <main className="space-y-2">
      <p className="text-sm text-muted-foreground">{t("error.notFound")}</p>
      <Link to={snippetsContract.pages.library} className="text-sm underline">
        {t("allPages")}
      </Link>
    </main>
  );
}

/** The languages to write in: the user's, its fallbacks, then whatever the page has. */
function useEditLanguages(page: Snippet): string[] {
  const { language, fallbacks } = useLanguageSettings();
  return [...new Set([language, ...fallbacks, ...Object.keys(page.title), ...Object.keys(page.content)])];
}

interface Draft {
  title: Text;
  content: Content;
  tags: string[];
  icon: string | null;
}
type Field = keyof Draft;

/**
 * Saves a page as it's edited: what changed, 0.7 s after the last keystroke,
 * and right away when leaving it. Several people can write at once: a save
 * says which version it started from and the server merges it with others'
 * (`mergeContent`); what others saved shows up here merged with what's
 * being written, block by block.
 */
function useAutosave(page: Snippet, run: Run) {
  const snippets = mod.useModule(snippetsContract);
  const fromPage = (p: Snippet): Draft => ({ title: { ...p.title }, content: { ...p.content }, tags: [...p.tags], icon: p.icon });
  const [draft, setDraft] = useState<Draft>(() => fromPage(page));
  const [status, setStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const dirty = useRef(new Set<Field>());
  const latest = useRef(draft);
  /** The content as the server last had it, and its version: what an edit here starts from. */
  const synced = useRef({ version: page.version, content: page.content });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const schedule = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), 700);
  };
  /** Takes a newer version from the server, keeping what's written here and not saved yet. */
  const takeServer = (p: Pick<Snippet, "version" | "content">, sent?: Content) => {
    const base = sent ?? synced.current.content;
    synced.current = { version: p.version, content: p.content };
    const local = dirty.current.has("content") || sent ? mergeContent(base, latest.current.content, p.content) : p.content;
    latest.current = { ...latest.current, content: local };
    if (!sameContent(local, p.content)) {
      dirty.current.add("content");
      if (!timer.current) schedule();
    }
  };
  const flush = async () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (!dirty.current.size) return;
    const fields = [...dirty.current];
    dirty.current.clear();
    const d = latest.current;
    const content = fields.includes("content") ? Object.fromEntries(Object.entries(d.content).filter(([, v]) => v.length)) : undefined;
    const patch = {
      ...(fields.includes("title") ? { title: Object.fromEntries(Object.entries(d.title).filter(([, v]) => v.trim())) } : {}),
      ...(content ? { content, base: synced.current } : {}),
      ...(fields.includes("tags") ? { tags: d.tags } : {}),
      ...(fields.includes("icon") ? { icon: d.icon } : {}),
    };
    setStatus("saving");
    const saved = await run(() => snippets.commands.update.call({ id: page.id, ...patch }));
    if (!saved) fields.forEach((f) => dirty.current.add(f));
    else if (content) {
      // Others' blocks merged in by the server, and whatever was typed here meanwhile.
      takeServer(saved, content);
      setDraft(latest.current);
    } else synced.current = { version: saved.version, content: saved.content };
    setStatus(saved ? "saved" : "error");
  };
  const change = <F extends Field>(field: F, value: Draft[F]) => {
    latest.current = { ...latest.current, [field]: value };
    setDraft(latest.current);
    dirty.current.add(field);
    setStatus("idle");
    schedule();
  };
  // Leaving the page saves what's left.
  useEffect(() => () => void flush(), []); // eslint-disable-line react-hooks/exhaustive-deps
  // Someone else's change (or our own, saved).
  useEffect(() => {
    if (page.version !== synced.current.version) takeServer(page);
    const remote = fromPage(page);
    for (const f of ["title", "tags", "icon"] as const) if (!dirty.current.has(f)) latest.current = { ...latest.current, [f]: remote[f] };
    setDraft(latest.current);
  }, [page.updatedAt, page.version]); // eslint-disable-line react-hooks/exhaustive-deps
  return { draft, change, status, flush };
}

/**
 * Who else is on the page and where: tells the others where the caller is
 * (every 10 s, and when they move to another block) and that they've left.
 */
function usePresence(pageId: number) {
  const snippets = mod.useModule(snippetsContract);
  const [blockId, setBlockId] = useState<string | null>(null);
  const others = snippets.queries.presence.useQuery({ pageId }, { refetchInterval: 15_000 }).data ?? [];
  useEffect(() => {
    const tell = () => void snippets.commands.here.call({ pageId, blockId }).catch(() => undefined);
    tell();
    const beat = setInterval(tell, 10_000);
    return () => clearInterval(beat);
  }, [pageId, blockId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => void snippets.commands.here.call({ pageId, blockId: null, away: true }).catch(() => undefined), [pageId]); // eslint-disable-line react-hooks/exhaustive-deps
  return { others, setBlockId };
}

function PageView({ page, pages, run, manageShared }: { page: Snippet; pages: readonly Snippet[]; run: Run; manageShared: boolean }) {
  const t = mod.useT();
  const division = useDivisions().find((d) => d.id === page.divisionId)?.name;
  const userLanguage = useLanguage();
  const titleOf = useTitle();
  const snippets = mod.useModule(snippetsContract);
  const navigate = useNavigate();
  const host = useWebHost();
  const editLanguages = useEditLanguages(page);
  const [language, setLanguage] = useState(() =>
    page.content[userLanguage]?.length || page.title[userLanguage] || !Object.keys(page.title).length ? userLanguage : Object.keys(page.title)[0]!,
  );
  const { draft, change, status, flush } = useAutosave(page, run);
  const { others, setBlockId } = usePresence(page.id);
  const marks = Object.fromEntries(others.filter((o) => o.blockId).map((o) => [o.blockId!, <PersonName key={o.userId} id={o.userId} />]));
  const editor = useRef<HTMLDivElement>(null);
  const readOnly = page.archived || (page.shared && !manageShared);
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const blocks = draft.content[language] ?? [];
  const other = editLanguages.find((l) => l !== language && draft.content[l]?.length);
  const live = pages.filter((p) => !p.archived);
  const subpages = live.filter((p) => p.parentId === page.id).sort((a, b) => a.sort - b.sort);
  const backlinks = live.filter((p) => p.id !== page.id && Object.values(p.content).some((b) => linkedPages(b).includes(page.id)));
  const editorPages = live.map((p) => ({ id: p.id, title: titleOf(p), icon: p.icon }));
  const languageNames = new Map(languageInfo(editLanguages).map((l) => [l.code, l.name]));

  const labels: Partial<BlockEditorLabels> = {
    editor: t("editor.label"),
    placeholder: t("editor.placeholder"),
    types: {
      paragraph: t("block.paragraph"),
      heading1: t("block.heading1"),
      heading2: t("block.heading2"),
      heading3: t("block.heading3"),
      bullet: t("block.bullet"),
      numbered: t("block.numbered"),
      todo: t("block.todo"),
      toggle: t("block.toggle"),
      quote: t("block.quote"),
      callout: t("block.callout"),
      code: t("block.code"),
      divider: t("block.divider"),
      page: t("block.page"),
    },
    handle: t("editor.handle"),
    turnInto: t("editor.turnInto"),
    duplicate: t("duplicate"),
    remove: t("editor.remove"),
    moveUp: t("editor.moveUp"),
    moveDown: t("editor.moveDown"),
    expand: t("editor.expand"),
    collapse: t("editor.collapse"),
    noMatches: t("editor.noMatches"),
    linkToPage: t("block.page"),
    newPage: (title) => (title ? t("editor.newPageNamed", { title }) : t("editor.newPage")),
    untitled: t("untitled"),
    missingPage: t("editor.missingPage"),
    changeIcon: t("changeIcon"),
    addBelow: t("editor.addBelow"),
  };

  return (
    <main className="mx-auto max-w-3xl space-y-4" data-page-view={page.id}>
      <div className="flex flex-wrap items-center gap-1 text-sm text-muted-foreground">
        <Link to={snippetsContract.pages.library} className="hover:underline">
          {page.shared ? t("shared") : page.private ? t("private") : t("own")}
        </Link>
        {trail(pages, page).map((p) => (
          <span key={p.id} className="flex items-center gap-1">
            <ChevronRight className="h-3.5 w-3.5" />
            {p.id === page.id ? (
              <span className="text-foreground">{titleOf(p)}</span>
            ) : (
              <Link to={snippetsContract.pages.page} params={{ id: p.id }} className="hover:underline">
                {titleOf(p)}
              </Link>
            )}
          </span>
        ))}
        <span className="ml-auto flex items-center gap-2">
          {others.length > 0 && (
            <span className="flex items-center gap-1 text-xs" data-presence>
              {t("alsoHere")}
              {others.map((o) => (
                <span key={o.userId} className="rounded-full bg-primary/10 px-1.5 text-foreground">
                  <PersonName id={o.userId} />
                </span>
              ))}
            </span>
          )}
          <span aria-live="polite" className="text-xs">
            {status === "saving" ? t("saving") : status === "saved" ? t("saved") : status === "error" ? t("notSaved") : ""}
          </span>
          <button
            type="button"
            aria-label={page.favorite ? t("unfavorite") : t("favorite")}
            aria-pressed={page.favorite}
            className="rounded bg-transparent p-1 hover:bg-accent"
            onClick={() => void run(() => snippets.commands.setFavorite.call({ id: page.id, favorite: !page.favorite }))}
          >
            <Star className={`h-4 w-4 ${page.favorite ? "fill-warning text-warning" : ""}`} />
          </button>
          <PageMenu page={page} run={run} manageShared={manageShared} />
        </span>
      </div>

      {page.archived && (
        <Alert>
          <AlertDescription className="flex flex-wrap items-center gap-2">
            {t("archivedPage")}
            {(!page.shared || manageShared) && (
              <Button size="sm" variant="secondary" onClick={() => void run(() => snippets.commands.setArchived.call({ id: page.id, archived: false }))}>
                {t("restore")}
              </Button>
            )}
          </AlertDescription>
        </Alert>
      )}
      {page.shared && !manageShared && !page.archived && <p className="text-xs text-muted-foreground">{t("sharedReadOnly")}</p>}
      {page.private && <p className="text-xs text-muted-foreground">{t("privateNote")}</p>}
      {division && <p className="text-xs text-muted-foreground">{t("divisionNote", { name: division })}</p>}

      <div className="space-y-2">
        <Popover>
          <PopoverTrigger asChild>
            <button
              type="button"
              aria-label={t("changeIcon")}
              disabled={readOnly}
              className="rounded bg-transparent p-1 text-5xl leading-none hover:bg-accent disabled:hover:bg-transparent"
            >
              {draft.icon ?? "📄"}
            </button>
          </PopoverTrigger>
          <PopoverContent className="w-auto">
            <div className="grid grid-cols-6 gap-1" role="group" aria-label={t("changeIcon")}>
              {ICONS.map((icon) => (
                <button
                  key={icon}
                  type="button"
                  aria-label={icon}
                  className="rounded bg-transparent p-1 text-2xl hover:bg-accent"
                  onClick={() => change("icon", icon)}
                >
                  {icon}
                </button>
              ))}
            </div>
            {draft.icon && (
              <Button size="sm" variant="ghost" className="mt-2 w-full" onClick={() => change("icon", null)}>
                {t("removeIcon")}
              </Button>
            )}
          </PopoverContent>
        </Popover>
        <input
          aria-label={t("pageTitle")}
          placeholder={t("untitled")}
          value={draft.title[language] ?? ""}
          readOnly={readOnly}
          maxLength={200}
          autoFocus={!readOnly && !Object.values(page.title).some((v) => v.trim()) && !Object.keys(page.content).length}
          className="w-full bg-transparent text-4xl font-bold outline-none placeholder:text-muted-foreground/50"
          onChange={(e) => change("title", { ...draft.title, [language]: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              editor.current?.querySelector<HTMLElement>("[role=textbox], textarea")?.focus();
            }
          }}
        />
        <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <Tags tags={draft.tags} readOnly={readOnly} onChange={(tags) => change("tags", tags)} />
          {editLanguages.length > 1 && (
            <SegmentedControl
              aria-label={t("language")}
              value={language}
              onValueChange={(l) => {
                void flush();
                setLanguage(l);
              }}
              options={editLanguages.map((l) => ({ value: l, label: l.toUpperCase() }))}
            />
          )}
          <span className="text-xs">
            {page.updatedBy !== null && (
              <>
                {t("editedBy")} <PersonName id={page.updatedBy} you={t("you")} />,{" "}
              </>
            )}
            {formatDateTime(page.updatedAt, userLanguage, zone)}
          </span>
        </div>
      </div>

      {!blocks.length && other && !readOnly && (
        <p className="text-sm text-muted-foreground">
          {t("emptyLanguage", { language: languageNames.get(language) ?? language })}{" "}
          <button
            type="button"
            className="bg-transparent p-0 text-primary underline-offset-4 hover:underline"
            onClick={() => change("content", { ...draft.content, [language]: draft.content[other]!.map((b) => ({ ...b })) })}
          >
            {t("copyFrom", { language: languageNames.get(other) ?? other })}
          </button>
        </p>
      )}

      <div ref={editor} className="-ml-12">
        <BlockEditor
          key={language}
          value={blocks as EditorBlock[]}
          onChange={(next) => change("content", { ...draft.content, [language]: next as Block[] })}
          readOnly={readOnly}
          marks={marks}
          onActiveChange={setBlockId}
          pages={editorPages}
          pageHref={(id) => host.href(snippetsContract.pages.page, { id })}
          onOpenPage={(id) => {
            void flush();
            navigate(snippetsContract.pages.page, { id });
          }}
          onCreatePage={async (title) => {
            const created = await run(() =>
              snippets.commands.create.call({
                parentId: page.id,
                ...(title ? { title: { [language]: title } } : {}),
              }),
            );
            return created?.id;
          }}
          parseText={(text) => textToBlocks(text) as EditorBlock[]}
          labels={labels}
        />
      </div>

      {subpages.length > 0 && (
        <section className="space-y-1 border-t pt-4" aria-label={t("subpages")}>
          <h2 className="text-sm font-semibold text-muted-foreground">{t("subpages")}</h2>
          <ul className="space-y-0.5">
            {subpages.map((p) => (
              <li key={p.id}>
                <Link to={snippetsContract.pages.page} params={{ id: p.id }} className="flex items-center gap-1.5 rounded px-2 py-1 text-sm hover:bg-accent">
                  <span>{p.icon ?? <FileText className="h-4 w-4" />}</span>
                  {titleOf(p)}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
      {backlinks.length > 0 && (
        <section className="space-y-1 border-t pt-4" aria-label={t("backlinks")}>
          <h2 className="text-sm font-semibold text-muted-foreground">{t("backlinks")}</h2>
          <ul className="space-y-0.5">
            {backlinks.map((p) => (
              <li key={p.id}>
                <Link to={snippetsContract.pages.page} params={{ id: p.id }} className="flex items-center gap-1.5 rounded px-2 py-1 text-sm hover:bg-accent">
                  <span>{p.icon ?? "📄"}</span>
                  {titleOf(p)}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}

function Tags({ tags, readOnly, onChange }: { tags: readonly string[]; readOnly: boolean; onChange(tags: string[]): void }) {
  const t = mod.useT();
  const [text, setText] = useState("");
  const add = () => {
    const tag = text.trim().slice(0, 40);
    if (tag && !tags.includes(tag)) onChange([...tags, tag]);
    setText("");
  };
  return (
    <span className="flex flex-wrap items-center gap-1" role="group" aria-label={t("tags")}>
      {tags.map((tag) => (
        <Badge key={tag} variant="secondary" className="gap-1">
          {tag}
          {!readOnly && (
            <button
              type="button"
              aria-label={t("removeTag", { tag })}
              className="bg-transparent p-0 leading-none"
              onClick={() => onChange(tags.filter((x) => x !== tag))}
            >
              ×
            </button>
          )}
        </Badge>
      ))}
      {!readOnly && (
        <input
          aria-label={t("addTag")}
          placeholder={t("addTag")}
          value={text}
          className="w-24 bg-transparent text-xs outline-none placeholder:text-muted-foreground/70"
          onChange={(e) => setText(e.target.value)}
          onBlur={add}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === ",") {
              e.preventDefault();
              add();
            }
          }}
        />
      )}
    </span>
  );
}

// --- picker ---------------------------------------------------------------------------

/** A button that opens a searchable list of pages; choosing one inserts its text. */
export function SnippetPicker({ onInsert, tag, label }: SnippetPickerProps) {
  const t = mod.useT();
  const { language, fallbacks } = useLanguageSettings();
  const snippets = mod.useModule(snippetsContract);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const list = snippets.queries.list.useQuery({ ...(tag ? { tag } : {}) }, { enabled: open });
  const shown = (list.data ?? []).filter(
    (s) =>
      pick(s.body, language, fallbacks).trim() && (!search.trim() || matchesSearch(search, ...Object.values(s.title), ...Object.values(s.body), ...s.tags)),
  );

  if (!open)
    return (
      <Button type="button" size="sm" variant="secondary" onClick={() => setOpen(true)}>
        {label ?? t("insert")}
      </Button>
    );
  return (
    <div className="space-y-2 rounded-lg border p-3" role="group" aria-label={label ?? t("insert")}>
      <div className="flex gap-2">
        <Input aria-label={t("search")} placeholder={t("search")} value={search} autoFocus onChange={(e) => setSearch(e.target.value)} className="h-9" />
        <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>
          {t("close")}
        </Button>
      </div>
      {list.isPending ? (
        <p className="text-sm text-muted-foreground">{t("loading")}</p>
      ) : list.isError ? (
        <Problem>{problemText(t, list.error)}</Problem>
      ) : shown.length === 0 ? (
        <p className="text-sm text-muted-foreground">{list.data.length ? t("noMatch") : t("empty")}</p>
      ) : (
        <ul className="max-h-64 space-y-1 overflow-y-auto">
          {shown.map((s) => {
            const title = pick(s.title, language, fallbacks) || t("untitled");
            return (
              <li key={s.id}>
                <button
                  type="button"
                  className="w-full rounded-md px-2 py-1 text-left text-sm hover:bg-muted"
                  aria-label={t("insertThis", { title })}
                  onClick={() => {
                    onInsert(pick(s.body, language, fallbacks), s);
                    setOpen(false);
                  }}
                >
                  <span className="font-medium">
                    {s.icon && <span className="mr-1">{s.icon}</span>}
                    {title}
                  </span>
                  <span className="line-clamp-1 text-muted-foreground">{pick(s.body, language, fallbacks)}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** The snippets web module: the pages, a nav entry and `SnippetPicker`. */
export const snippetsWeb = mod.define({
  pages: { library: LibraryPage, page: PagePage },
  components: { SnippetPicker },
  nav: [{ label: (t) => t("nav"), to: snippetsContract.pages.library, activeOn: [snippetsContract.pages.page], order: 60 }],
});
export default snippetsWeb;
