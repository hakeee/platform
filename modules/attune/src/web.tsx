/**
 * The attune web part. The app mounts `AttuneProvider` once, inside `ModuleHostProvider`, around its pages:
 * it learns from what this browser opens (module-host's `observe`: page names and command names, never
 * contents), reports counts once a minute while the vault is unlocked, and gives modules their knob values
 * (`useKnob`). Pages show the rest through the contract:
 *
 * ```tsx
 * <AttuneProvider><Shell /></AttuneProvider>                                   // the app, once
 * <mod.Component of={attuneContract.components.ResumeCard} />                   // a home page
 * <mod.Component of={attuneContract.components.Suggestion} surface="home" />
 * <mod.Component of={attuneContract.components.Pinned} surface="home" />
 * const { visible, hidden } = useAttunedNav();                                  // the app's menu
 * ```
 */
import { formatDate } from "@hakeee/i18n";
import { useLanguage } from "@hakeee/i18n/react";
import {
  KnobsProvider,
  ModuleRpcError,
  useCan,
  useNav,
  useNavigateHref,
  useObservations,
  useRoute,
  useVaultUnlocked,
  useWebHost,
  webModule,
  type KnobSource,
  type NavEntry,
  type Observation,
} from "@hakeee/module-host/web";
import { Badge, Button, Card, CardContent, useConfirm } from "@hakeee/ui";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  attuneContract,
  partOf,
  type Item,
  type Place,
  type PinnedProps,
  type Reason,
  type ResumeCardProps,
  type SuggestionProps,
  type Target,
} from "./contract.js";
import { attuneStrings } from "./strings.js";

export { attuneStrings } from "./strings.js";

const mod = webModule({ contract: attuneContract, strings: attuneStrings });
type T = ReturnType<typeof mod.useT>;

/** When this page load started: "where you left off" is the last place from before it. */
const SESSION_START = Date.now();
const pad = (n: number) => String(n).padStart(2, "0");
const localDay = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

interface Count {
  day: string;
  part: number;
  kind: "page" | "command" | "choice";
  place?: Place;
  ref?: string;
  count: number;
}

/** The counts this browser hasn't reported yet. */
function createBuffer() {
  const counts = new Map<string, Count>();
  let places: (Place & { at: string })[] = [];
  const add = (kind: Count["kind"], id: string, extra: Pick<Count, "place" | "ref">, at = new Date()) => {
    const day = localDay(at);
    const part = partOf(at.getHours());
    const key = `${day}|${part}|${kind}|${id}`;
    const c = counts.get(key);
    if (c) c.count = Math.min(c.count + 1, 10_000);
    else if (counts.size < 500) counts.set(key, { day, part, kind, ...extra, count: 1 });
  };
  return {
    observe(o: Observation) {
      if (o.contractId === attuneContract.id) return;
      if (o.type === "page") {
        const place = { href: o.href, contractId: o.contractId, page: o.page };
        add("page", o.href, { place }, new Date(o.at));
        places = [...places, { ...place, at: new Date(o.at).toISOString() }].slice(-20);
      } else if (o.kind === "command" && o.ok) add("command", `${o.contractId}.${o.op}`, { ref: `${o.contractId}.${o.op}` }, new Date(o.at));
    },
    chose: (contractId: string, key: string, value: string) => add("choice", `${contractId}.${key}=${value}`, { ref: `${contractId}.${key}=${value}` }),
    empty: () => counts.size === 0 && places.length === 0,
    /** Takes everything out, to send; `putBack` if sending fails. */
    take() {
      const out = { counts: [...counts.values()], places };
      counts.clear();
      places = [];
      return out;
    },
    putBack(taken: { counts: Count[]; places: (Place & { at: string })[] }) {
      for (const c of taken.counts) {
        const key = `${c.day}|${c.part}|${c.kind}|${c.place?.href ?? c.ref}`;
        const have = counts.get(key);
        if (have) have.count = Math.min(have.count + c.count, 10_000);
        else counts.set(key, c);
      }
      places = [...taken.places, ...places].slice(-20);
    },
  };
}

function useAttuneState() {
  return mod.useModule(attuneContract).queries.state.useQuery({}).data;
}

export interface AttuneProviderProps {
  children: ReactNode;
  /** How often counts are reported while the vault is unlocked; default a minute. Also when the tab is hidden. */
  flushMs?: number;
}

/**
 * Learns from this browser and gives modules their knob values. Put it inside `ModuleHostProvider` (and the
 * access provider, if any), around the app's pages. Records nothing while learning is paused.
 */
export function AttuneProvider({ children, flushMs = 60_000 }: AttuneProviderProps) {
  const api = mod.useModule(attuneContract);
  const state = api.queries.state.useQuery({});
  const unlocked = useVaultUnlocked();
  const allowed = useCan("attune:record");
  const nav = useNav();
  const language = useLanguage();
  const buffer = useRef(createBuffer()).current;
  const navHrefs = useRef<string[]>([]);
  navHrefs.current = nav.map((n) => n.href);
  const paused = state.data?.paused ?? false;

  useObservations(buffer.observe);

  const sending = useRef(false);
  const flush = useCallback(async () => {
    if (sending.current || buffer.empty() || !unlocked || !allowed || paused) return;
    sending.current = true;
    const taken = buffer.take();
    try {
      const { suggested } = await api.commands.record.call({ ...taken, nav: navHrefs.current.slice(0, 100), today: localDay(new Date()), language });
      if (suggested) await api.queries.state.invalidate();
    } catch (error) {
      // Paused elsewhere, locked meanwhile, offline: keep the counts for the next try (bad input is dropped).
      if (!(error instanceof ModuleRpcError && error.status === 400)) buffer.putBack(taken);
    } finally {
      sending.current = false;
    }
  }, [api, buffer, unlocked, allowed, paused, language]);

  useEffect(() => {
    if (paused) buffer.take();
  }, [paused, buffer]);
  useEffect(() => {
    const timer = setInterval(() => void flush(), flushMs);
    const onHide = () => document.visibilityState === "hidden" && void flush();
    document.addEventListener("visibilitychange", onHide);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onHide);
    };
  }, [flush, flushMs]);

  const knobs = state.data?.knobs;
  const source = useMemo<KnobSource>(() => {
    const values = new Map((knobs ?? []).map((k) => [`${k.contractId}.${k.key}`, k.value]));
    return { value: (contractId, key) => values.get(`${contractId}.${key}`), chose: buffer.chose };
  }, [knobs, buffer]);
  return <KnobsProvider source={source}>{children}</KnobsProvider>;
}

/** The app's nav without what the person hid (`hidden`, for a "more" menu). The page they're on always shows. */
export function useAttunedNav(): { visible: readonly NavEntry[]; hidden: readonly NavEntry[] } {
  const nav = useNav();
  const hidden = new Set(useAttuneState()?.hidden ?? []);
  return { visible: nav.filter((n) => n.active || !hidden.has(n.href)), hidden: nav.filter((n) => !n.active && hidden.has(n.href)) };
}

// --- naming things ----------------------------------------------------------------------

/** The id in an href, by the page's path (`/clients/:id`). */
function paramOf(path: string, href: string, name: string): string | undefined {
  const keys: string[] = [];
  const source = path
    .split("/")
    .filter(Boolean)
    .map((s) => (s.startsWith(":") ? (keys.push(s.slice(1)), "([^/]+)") : s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
    .join("/");
  const m = new RegExp(`^/${source}/?$`).exec(href.split("?")[0]!);
  const i = keys.indexOf(name);
  return m && i >= 0 ? decodeURIComponent(m[i + 1]!) : undefined;
}

/** What to call a page: its nav entry, its record's label (`<EntityLink>`'s), or its module's nav entry. */
function usePlaceLabel(place: Pick<Place, "href"> & Partial<Place>): string {
  const host = useWebHost();
  const nav = useNav();
  const contract = place.contractId ? host.contracts.get(place.contractId) : undefined;
  const entity = contract
    ? Object.values(contract.entities as Record<string, { page: { name: string; path: string }; labels: unknown }>).find((e) => e.page.name === place.page)
    : undefined;
  const id = entity ? Number(paramOf(entity.page.path, place.href, "id")) : NaN;
  const label = useQuery({
    queryKey: [place.contractId, "_attuneLabel", place.href],
    queryFn: () => host.label(entity as never, id),
    enabled: !!entity && Number.isInteger(id),
  });
  return nav.find((n) => n.href === place.href)?.label ?? label.data ?? nav.find((n) => n.module === place.contractId)?.label ?? place.href;
}

function useKnobLabel(target: Extract<Target, { kind: "knob" }>) {
  const language = useLanguage();
  const catalog = mod.useModule(attuneContract).queries.knobCatalog.useQuery({ language }).data;
  const knob = catalog?.find((k) => k.contractId === target.contractId && k.key === target.key);
  return { label: knob?.label ?? target.key, value: knob?.choices.find((c) => c.value === target.value)?.label ?? target.value };
}

function useTargetLabel(target: Target): { label: string; value?: string } {
  const place = target.kind === "pin" ? target.place : target.kind === "hide" ? { href: target.href } : { href: "/" };
  const placeLabel = usePlaceLabel(place);
  const knob = useKnobLabel(target.kind === "knob" ? target : { kind: "knob", contractId: "", key: "", value: "" });
  return target.kind === "knob" ? knob : target.kind === "source" ? { label: target.title } : { label: placeLabel };
}

/** What kind of change it is: a source's change is named after its module's nav entry. */
function useKindLabel(item: Item): string {
  const t = mod.useT();
  const nav = useNav();
  if (item.target.kind !== "source") return t(`kind.${item.target.kind}`);
  const contractId = item.target.contractId;
  return nav.find((n) => n.module === contractId)?.label ?? t("kind.source");
}

function reasonText(t: T, r: Reason): string {
  const when =
    r.weekday !== undefined && r.part !== undefined ? t("when", { weekday: t(`weekday.${r.weekday}` as never), part: t(`part.${r.part}` as never) }) : "";
  return t(`reason.${r.code}`, { hits: r.hits, of: r.of, days: r.days ?? 0, when });
}

// --- components -------------------------------------------------------------------------

/** The open suggestion for a surface: what, why, and accept / not now / never. Nothing when there's none. */
export function Suggestion({ surface = "home" }: SuggestionProps) {
  const open = useAttuneState()?.open.find((i) => i.surface === surface);
  return open ? <SuggestionCard item={open} /> : null;
}

function SuggestionCard({ item }: { item: Item }) {
  const t = mod.useT();
  const api = mod.useModule(attuneContract);
  const host = useWebHost();
  const decide = api.commands.decide.useMutation({ onSettled: () => api.queries.state.invalidate() });
  const { label, value } = useTargetLabel(item.target);
  const target = item.target;
  const question = target.kind === "source" ? target.title : t(`ask.${target.kind}`, { label, value: value ?? "" });
  const why = target.kind === "source" ? target.why : item.reason ? reasonText(t, item.reason) : "";
  const accept = () =>
    decide.mutate(
      { id: item.id, decision: "accept" },
      // A source's suggestion may take the person somewhere: a preview of what it made.
      { onSuccess: () => target.kind === "source" && target.href && host.history.push(target.href) },
    );
  return (
    <Card role="region" aria-label={question}>
      <CardContent className="space-y-3 pt-6">
        <p className="font-medium">{question}</p>
        {why && <p className="text-sm text-muted-foreground">{why}</p>}
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" disabled={decide.isPending} onClick={accept}>
            {target.kind === "source" ? (target.action ?? t("yes.source")) : t(`yes.${target.kind}`)}
          </Button>
          <Button size="sm" variant="secondary" disabled={decide.isPending} onClick={() => decide.mutate({ id: item.id, decision: "later" })}>
            {t("later")}
          </Button>
          <Button size="sm" variant="ghost" disabled={decide.isPending} onClick={() => decide.mutate({ id: item.id, decision: "never" })}>
            {t("never")}
          </Button>
          <span className="text-xs text-muted-foreground">{t("undoAnyTime")}</span>
        </div>
        {decide.isError && (
          <p role="alert" className="text-sm text-destructive">
            {t("error.other")}
          </p>
        )}
      </CardContent>
    </Card>
  );
}

/** The person's pins on a surface; the ones that fit this weekday and part of the day first. Nothing when there are none. */
export function Pinned({ surface = "home", title }: PinnedProps) {
  const t = mod.useT();
  const pins = useAttuneState()?.pins.filter((p) => p.surface === surface) ?? [];
  if (!pins.length) return null;
  const now = new Date();
  const fits = (p: Item) => p.when?.weekday === now.getDay() && p.when.part === partOf(now.getHours());
  const ordered = [...pins.filter(fits), ...pins.filter((p) => !fits(p))];
  return (
    <section aria-label={title ?? t("pinned")} className="space-y-2">
      <h2 className="text-sm font-medium text-muted-foreground">{title ?? t("pinned")}</h2>
      <ul className="flex flex-wrap gap-2">
        {ordered.map((p) => (
          <PinChip key={p.id} item={p} now={fits(p)} />
        ))}
      </ul>
    </section>
  );
}

function PinChip({ item, now }: { item: Item; now: boolean }) {
  const t = mod.useT();
  const api = mod.useModule(attuneContract);
  const undo = api.commands.undo.useMutation({ onSettled: () => api.queries.state.invalidate() });
  const go = useNavigateHref();
  const place = item.target.kind === "pin" ? item.target.place : { href: "/" };
  const label = usePlaceLabel(place);
  return (
    <li className="flex items-center gap-1 rounded-md border bg-card px-2 py-1">
      <a href={place.href} onClick={go(place.href)} className="text-sm font-medium hover:underline">
        {label}
      </a>
      {now && <Badge variant="secondary">{t("usuallyNow")}</Badge>}
      <Button size="sm" variant="ghost" aria-label={t("unpin", { label })} disabled={undo.isPending} onClick={() => undo.mutate({ id: item.id })}>
        ×
      </Button>
    </li>
  );
}

/** Where the person was before this visit, to pick up from. Nothing when that's here, or dismissed. */
export function ResumeCard({ except = [] }: ResumeCardProps) {
  const t = mod.useT();
  const go = useNavigateHref();
  const route = useRoute();
  const host = useWebHost();
  const current = route ? host.history.location().split("#")[0] : undefined;
  const [dismissed, setDismissed] = useState(false);
  const last = useAttuneState()?.recent.find((p) => Date.parse(p.at) < SESSION_START && p.href !== current && !except.includes(p.href));
  const label = usePlaceLabel(last ?? { href: "/" });
  if (!last || dismissed) return null;
  return (
    <Card role="region" aria-label={t("resume")}>
      <CardContent className="flex items-center justify-between gap-3 pt-6">
        <div>
          <p className="text-sm text-muted-foreground">{t("resume")}</p>
          <a href={last.href} onClick={go(last.href)} className="font-medium hover:underline">
            {label}
          </a>
        </div>
        <Button size="sm" variant="ghost" onClick={() => setDismissed(true)}>
          {t("dismiss")}
        </Button>
      </CardContent>
    </Card>
  );
}

function ItemRow({ item, action }: { item: Item; action?: ReactNode }) {
  const t = mod.useT();
  const { label, value } = useTargetLabel(item.target);
  const kind = useKindLabel(item);
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 border-b py-2 last:border-0">
      <div className="space-y-0.5">
        <p className="text-sm font-medium">
          {label}
          {value ? `: ${value}` : ""}
        </p>
        <p className="text-xs text-muted-foreground">
          {kind}
          {item.origin === "manual" ? ` · ${t(item.target.kind === "source" ? "manual.source" : "manual")}` : ""}
          {item.status !== "accepted" ? ` · ${t(`status.${item.status}` as never)}` : ""}
          {item.reason ? ` · ${reasonText(t, item.reason)}` : ""}
        </p>
      </div>
      {action}
    </li>
  );
}

/** The page: what the app learned, every change (undo, suggest again), pause, forget. */
function LearnedPage() {
  const t = mod.useT();
  const language = useLanguage();
  const confirm = useConfirm();
  const api = mod.useModule(attuneContract);
  const learned = api.queries.learned.useQuery({});
  const refresh = () => api.invalidateAll();
  const undo = api.commands.undo.useMutation({ onSettled: refresh });
  const reconsider = api.commands.reconsider.useMutation({ onSettled: refresh });
  const setPaused = api.commands.setPaused.useMutation({ onSettled: refresh });
  const forget = api.commands.forget.useMutation({ onSettled: refresh });
  const [notice, setNotice] = useState<string | null>(null);
  const data = learned.data;
  const items = data?.items ?? [];
  const inPlace = items.filter((i) => i.status === "accepted");
  const waiting = items.filter((i) => i.status === "proposed" || i.status === "later");
  const declined = items.filter((i) => i.status === "never" || i.status === "undone");
  const ask = async (everything: boolean) => {
    if (!(await confirm({ title: t(everything ? "confirmForgetAll" : "confirmForget"), confirmLabel: t("confirmYes"), destructive: true }))) return;
    forget.mutate({ everything }, { onSuccess: () => setNotice(t("forgotten")) });
  };
  const failed = [undo, reconsider, setPaused, forget].some((m) => m.isError);

  return (
    <div className="mx-auto max-w-2xl space-y-6 p-4">
      <header className="space-y-2">
        <h1 className="text-xl font-semibold">{t("title")}</h1>
        <p className="text-sm text-muted-foreground">{t("intro")}</p>
      </header>
      {data && (
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-sm">{data.paused ? t("learningPaused") : t("learningOn")}</p>
          <Button size="sm" variant="secondary" disabled={setPaused.isPending} onClick={() => setPaused.mutate({ paused: !data.paused })}>
            {data.paused ? t("resumeLearning") : t("pause")}
          </Button>
        </div>
      )}
      {(failed || notice) && (
        <p role={failed ? "alert" : "status"} className={failed ? "text-sm text-destructive" : "text-sm"}>
          {failed ? t("error.other") : notice}
        </p>
      )}

      <section aria-label={t("inPlace")} className="space-y-2">
        <h2 className="font-medium">{t("inPlace")}</h2>
        {inPlace.length ? (
          <ul>
            {inPlace.map((i) => (
              <ItemRow
                key={i.id}
                item={i}
                action={
                  <Button size="sm" variant="secondary" disabled={undo.isPending} onClick={() => undo.mutate({ id: i.id })}>
                    {t("undo")}
                  </Button>
                }
              />
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">{t("noChanges")}</p>
        )}
      </section>

      {waiting.length > 0 && (
        <section aria-label={t("waiting")} className="space-y-2">
          <h2 className="font-medium">{t("waiting")}</h2>
          <ul>
            {waiting.map((i) => (
              <ItemRow key={i.id} item={i} />
            ))}
          </ul>
        </section>
      )}

      {declined.length > 0 && (
        <section aria-label={t("declined")} className="space-y-2">
          <h2 className="font-medium">{t("declined")}</h2>
          <ul>
            {declined.map((i) => (
              <ItemRow
                key={i.id}
                item={i}
                action={
                  i.origin === "suggested" ? (
                    <Button size="sm" variant="ghost" disabled={reconsider.isPending} onClick={() => reconsider.mutate({ id: i.id })}>
                      {t("reconsider")}
                    </Button>
                  ) : undefined
                }
              />
            ))}
          </ul>
        </section>
      )}

      <section aria-label={t("noticed")} className="space-y-2">
        <h2 className="font-medium">{t("noticed")}</h2>
        {data?.since ? (
          <>
            <p className="text-sm text-muted-foreground">{t.plural("since", data.activeDays, { date: formatDate(data.since, language) })}</p>
            <ul className="space-y-1">
              {data.places.map((p) => (
                <NoticedPlace key={p.href} place={p} days={p.days} />
              ))}
            </ul>
          </>
        ) : (
          <p className="text-sm text-muted-foreground">{t("nothingYet")}</p>
        )}
      </section>

      <section className="space-y-3 border-t pt-4">
        <div className="space-y-1">
          <Button size="sm" variant="secondary" disabled={forget.isPending} onClick={() => void ask(false)}>
            {t("forget")}
          </Button>
          <p className="text-xs text-muted-foreground">{t("forgetHint")}</p>
        </div>
        <div className="space-y-1">
          <Button size="sm" variant="destructive" disabled={forget.isPending} onClick={() => void ask(true)}>
            {t("forgetAll")}
          </Button>
          <p className="text-xs text-muted-foreground">{t("forgetAllHint")}</p>
        </div>
      </section>
    </div>
  );
}

function NoticedPlace({ place, days }: { place: Place; days: number }) {
  const t = mod.useT();
  const label = usePlaceLabel(place);
  return (
    <li className="flex justify-between text-sm">
      <span>{label}</span>
      <span className="text-muted-foreground">{t.plural("placeDays", days)}</span>
    </li>
  );
}

/** The attune web module: the learned page and its nav entry, `Suggestion`, `Pinned`, `ResumeCard`. */
export const attuneWeb = mod.define({
  pages: { learned: LearnedPage },
  nav: [{ label: (t) => t("nav"), to: attuneContract.pages.learned, order: 900 }],
  components: { Suggestion, Pinned, ResumeCard },
});
export default attuneWeb;
