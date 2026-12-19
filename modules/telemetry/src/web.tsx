/**
 * The telemetry web part: what sent telemetry lately (hosts), a search over spans and log
 * lines with the query in the address, and one trace as a waterfall with a span's attributes
 * and the trace's log lines. Every page reads through the contract as the caller.
 *
 * Links between them are plain pages, so a host, a search or a trace can be shared (and an
 * agent can be handed one): `/telemetry/search?signal=logs&q=host%3Ddemo+severity~err&last=1h`.
 */
import { useLanguage } from "@hakeee/i18n/react";
import { Link, ModuleRpcError, useNavigate, webModule, type PageProps } from "@hakeee/module-host/web";
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Card,
  CardContent,
  EmptyState,
  Field,
  FilterChips,
  formatDuration,
  Input,
  SegmentedControl,
  ServiceMap,
  Sparkline,
  StatusBadge,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TimeSeriesChart,
  TraceWaterfall,
} from "@hakeee/ui";
import { useMemo, useRef, useState, type ReactNode } from "react";
import { telemetryContract, type AggregateRow, type AlertDto, type LogRow, type SavedDto, type TraceSpan } from "./contract.js";
import {
  aggregateOrders,
  alertMeasures,
  alertWindows,
  conditionsOf,
  formatQueryText,
  isGroup,
  keysOf,
  parseDurationMs,
  parseQueryText,
  pruneEmptyExpr,
  QueryError,
  replaceRootFilter,
  type Expr,
  type ExprGroup,
  type Filter,
  type Range,
  type Signal,
} from "./query.js";
import { telemetryStrings } from "./strings.js";

export { telemetryStrings } from "./strings.js";

const mod = webModule({ contract: telemetryContract, strings: telemetryStrings });
type T = ReturnType<typeof mod.useT>;

const RANGES = ["15m", "1h", "6h", "1d", "7d"] as const;
const DEFAULT_RANGE = "1h";
const SEARCH_LIMIT = 200;

/** `HH:MM:SS.mmm` in the browser's time zone, with the day before it when it isn't today. */
function timeOf(iso: string, language: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  const today = new Date().toDateString() === at.toDateString();
  return new Intl.DateTimeFormat(language, {
    ...(today ? {} : { month: "short", day: "numeric" }),
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    fractionalSecondDigits: 3,
    hour12: false,
  }).format(at);
}

/** `14:05` in the browser's time zone, with the day before it when it isn't today. */
function clockOf(iso: string, language: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  const today = new Date().toDateString() === at.toDateString();
  return new Intl.DateTimeFormat(language, { ...(today ? {} : { month: "short", day: "numeric" }), hour: "2-digit", minute: "2-digit", hour12: false }).format(
    at,
  );
}

/** `5 min`, `30 s`, `1 h`: a bucket's length. */
function stepText(ms: number): string {
  if (ms < 60_000) return `${ms / 1000} s`;
  if (ms < 3_600_000) return `${ms / 60_000} min`;
  if (ms < 86_400_000) return `${ms / 3_600_000} h`;
  return `${ms / 86_400_000} d`;
}

/** The last data a query had, so a refetch with new input keeps the frame (dimmed) instead of flashing empty. */
function useLatest<D>(data: D | undefined): { data: D | undefined; stale: boolean } {
  const last = useRef(data);
  if (data !== undefined) last.current = data;
  return { data: last.current, stale: data === undefined && last.current !== undefined };
}

function problemOf(t: T, error: unknown): string {
  if (error instanceof QueryError || (error instanceof ModuleRpcError && error.status === 400)) return t("error.query", { message: error.message });
  if (error instanceof ModuleRpcError && (error.status === 502 || error.status === 503)) return t("error.store", { message: error.message });
  return t("error.other");
}

function Problem({ children }: { children: ReactNode }) {
  return (
    <Alert variant="destructive">
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  );
}

/** The presets, plus the current range when it's none of them (a zoomed-in window, a `last` from a link). */
function RangePicker({ value, window, onChange }: { value: string; window?: string | undefined; onChange: (last: string) => void }) {
  const t = mod.useT();
  const options: { value: string; label: string }[] = RANGES.map((r) => ({ value: r, label: r }));
  const current = window ? "window" : value;
  if (window) options.push({ value: "window", label: window });
  else if (!RANGES.includes(value as (typeof RANGES)[number])) options.push({ value, label: value });
  return <SegmentedControl aria-label={t("range")} options={options} value={current} onValueChange={(next) => next !== "window" && onChange(next)} />;
}

const isError = (status: string) => status === "Error";
const isErrorLevel = (severity: string) => /^(error|fatal|critical|crit|emerg|alert)/i.test(severity);

// --- hosts --------------------------------------------------------------------------------

function HostsPage({ params }: PageProps<typeof telemetryContract.pages.hosts>) {
  const t = mod.useT();
  const language = useLanguage();
  const navigate = useNavigate();
  const last = params.last ?? DEFAULT_RANGE;
  const telemetry = mod.useModule(telemetryContract);
  const hosts = telemetry.queries.hosts.useQuery({ range: { last } });
  const search = (signal: Signal, q: string) => ({ to: telemetryContract.pages.search, params: { signal, q, last } }) as const;

  return (
    <main className="space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold">{t("hosts.title")}</h1>
          <p className="text-sm text-muted-foreground">{t("hosts.intro")}</p>
        </div>
        <RangePicker value={last} onChange={(next) => navigate(telemetryContract.pages.hosts, { last: next })} />
      </header>
      {hosts.error ? (
        <Problem>{problemOf(t, hosts.error)}</Problem>
      ) : !hosts.data ? (
        <p className="text-sm text-muted-foreground">{t("loading")}</p>
      ) : hosts.data.hosts.length === 0 ? (
        <EmptyState title={t("hosts.empty")} />
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("hosts.host")}</TableHead>
              <TableHead>{t("hosts.services")}</TableHead>
              <TableHead className="text-right">{t("hosts.requests")}</TableHead>
              <TableHead className="text-right">{t("hosts.errors")}</TableHead>
              <TableHead className="text-right">{t("hosts.p95")}</TableHead>
              <TableHead className="text-right">{t("hosts.logs")}</TableHead>
              <TableHead className="text-right">{t("hosts.logErrors")}</TableHead>
              <TableHead className="text-right">{t("hosts.lastSeen")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {hosts.data.hosts.map((host) => {
              const q = `host=${host.name}`;
              return (
                <TableRow key={host.name}>
                  <TableCell className="font-medium">
                    <Link {...search(host.spans > 0 ? "traces" : "logs", q)} className="underline-offset-4 hover:underline">
                      {host.name}
                    </Link>
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-wrap gap-1">
                      {host.services
                        .filter((s) => s !== host.name)
                        .map((s) => (
                          <Badge key={s} variant="outline">
                            {s}
                          </Badge>
                        ))}
                    </div>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    <span className="inline-flex items-center gap-3">
                      <Sparkline
                        values={host.trend}
                        label={t("hosts.trend", { step: stepText(hosts.data!.trendStepMs) })}
                        titleOf={(count, i) => {
                          const step = hosts.data!.trendStepMs;
                          const start = (Math.floor(Date.now() / step) - (host.trend.length - 1 - i)) * step;
                          return t("hosts.trendPoint", { count, time: timeOf(new Date(start).toISOString(), language) });
                        }}
                      />
                      <span className="w-14 text-right">{host.requests}</span>
                    </span>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {host.errors > 0 ? (
                      <Link {...search("traces", `${q} status=Error`)}>
                        <StatusBadge tone="error">{host.errors}</StatusBadge>
                      </Link>
                    ) : (
                      0
                    )}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{host.p95Ms === null ? "–" : formatDuration(host.p95Ms)}</TableCell>
                  <TableCell className="text-right tabular-nums">{host.logLines > 0 ? <Link {...search("logs", q)}>{host.logLines}</Link> : 0}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {host.logErrors > 0 ? (
                      <Link {...search("logs", `${q} severity~err`)}>
                        <StatusBadge tone="error">{host.logErrors}</StatusBadge>
                      </Link>
                    ) : (
                      0
                    )}
                  </TableCell>
                  <TableCell className="text-right text-muted-foreground tabular-nums">{timeOf(host.lastSeen, language)}</TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
    </main>
  );
}

// --- search -------------------------------------------------------------------------------

const GROUP_KEYS: Record<Signal, readonly string[]> = {
  traces: ["name", "service", "host", "kind", "status", "attr.http.route", "attr.peer.service", "attr.db.system.name"],
  logs: ["severity", "service", "host", "attr.exception.type"],
};
const DEFAULT_BY: Record<Signal, string> = { traces: "name", logs: "severity" };
type SearchParams = PageProps<typeof telemetryContract.pages.search>["params"];

// --- filter builder ---------------------------------------------------------------------
// The search as a structure, layered as nested groups: pick a property (searchable list of
// keys), an operator and a value per row; a group matches all or any of its rows, groups nest.
// Edits rewrite the query text in the address, so the builder, the text box, links and the CLI
// stay one syntax; the server compiles the same tree (query.ts).

const PROPERTY_KEYS: Record<Signal, readonly string[]> = {
  traces: [
    ...keysOf("traces"),
    "attr.http.route",
    "attr.http.response.status_code",
    "attr.hakeee.outcome",
    "attr.peer.service",
    "attr.db.system.name",
    "attr.error.type",
    "attr.exception.type",
    "resource.deployment.environment.name",
  ],
  logs: [...keysOf("logs"), "attr.exception.type", "resource.deployment.environment.name"],
};
const EMPTY_EXPR: Expr = { and: [] };
const defaultCondition = (signal: Signal): Filter => ({ key: signal === "traces" ? "service" : "severity", op: "=", value: "" });

type ExprPath = readonly number[];
function getAt(root: Expr, path: ExprPath): Expr {
  let node: Expr = root;
  for (const i of path) {
    if (!isGroup(node)) return node;
    node = ("and" in node ? node.and : node.or)[i]!;
  }
  return node;
}
function setAt(root: Expr, path: ExprPath, next: Expr): Expr {
  if (path.length === 0) return next;
  if (!isGroup(root)) return root;
  const [head, ...rest] = path as [number, ...ExprPath];
  if ("and" in root) {
    const and = [...root.and];
    and[head] = setAt(and[head]!, rest, next);
    return { and };
  }
  const or = [...root.or];
  or[head] = setAt(or[head]!, rest, next);
  return { or };
}
function removeAt(root: Expr, path: ExprPath): Expr {
  if (path.length === 0) return { and: [] };
  const parentPath = path.slice(0, -1);
  const parent = getAt(root, parentPath);
  if (!isGroup(parent)) return root;
  const idx = path[path.length - 1]!;
  const nextParent: ExprGroup = "and" in parent ? { and: parent.and.filter((_, i) => i !== idx) } : { or: parent.or.filter((_, i) => i !== idx) };
  return setAt(root, parentPath, nextParent);
}
const normalizeRoot = (e: Expr): ExprGroup => (isGroup(e) ? e : { and: [e] });

/** An input that applies its edit on Enter or blur, not per keystroke (each edit re-runs the search). */
function CommitInput({
  value,
  onCommit,
  list,
  placeholder,
  ariaLabel,
  className,
}: {
  value: string;
  onCommit(v: string): void;
  list?: string;
  placeholder?: string;
  ariaLabel: string;
  className?: string;
}) {
  const [draft, setDraft] = useState(value);
  const [focused, setFocused] = useState(false);
  const [shown, setShown] = useState(value);
  if (shown !== value) {
    // The address changed under this row (a link, a facet, another row): follow it, unless editing.
    setShown(value);
    if (!focused) setDraft(value);
  }
  // Enter commits straight away (and its blur must not commit the same edit again).
  const committed = useRef<string | undefined>(undefined);
  const commit = (v: string) => {
    if (committed.current !== v && v !== value) {
      committed.current = v;
      onCommit(v);
    }
  };
  return (
    <Input
      aria-label={ariaLabel}
      list={list}
      placeholder={placeholder}
      className={className}
      value={draft}
      spellCheck={false}
      onFocus={() => setFocused(true)}
      onBlur={() => {
        setFocused(false);
        commit(draft);
      }}
      onChange={(e) => setDraft(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          commit(e.currentTarget.value);
          e.currentTarget.blur();
        }
      }}
    />
  );
}

function ConditionRow({
  signal,
  filter,
  facetValues,
  onChange,
  onRemove,
}: {
  signal: Signal;
  filter: Filter;
  facetValues: Record<string, readonly string[]>;
  onChange(f: Filter): void;
  onRemove(): void;
}) {
  const t = mod.useT();
  const allowed = filter.key === "duration" ? ["=", "!=", ">", "<", "exists"] : ["=", "!=", "~", "!~", ">", "<", "exists"];
  const setKey = (raw: string) => {
    const key = raw.trim();
    if (!key || key === filter.key) return;
    const ops = key === "duration" ? ["=", "!=", ">", "<", "exists"] : ["=", "!=", "~", "!~", ">", "<", "exists"];
    const op = ops.includes(filter.op) ? filter.op : "=";
    const value = key === "duration" ? (typeof filter.value === "number" ? filter.value : (parseDurationMs(String(filter.value ?? "")) ?? 250)) : filter.value;
    onChange({ key, op, value });
  };
  const setValue = (raw: string) => {
    if (filter.key === "duration") {
      const ms = parseDurationMs(raw);
      if (ms === undefined) return;
      onChange({ ...filter, value: ms });
    } else onChange({ ...filter, value: raw });
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      <CommitInput ariaLabel={t("builder.property")} className="w-52 font-mono" list={`telemetry-keys-${signal}`} value={filter.key} onCommit={setKey} />
      <select
        aria-label={t("builder.operator")}
        className="h-10 rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        value={filter.op}
        onChange={(e) => {
          const op = e.target.value as Filter["op"];
          onChange(op === "exists" ? { key: filter.key, op } : { ...filter, op, value: filter.value ?? "" });
        }}
      >
        {allowed.map((op) => (
          <option key={op} value={op}>
            {op}
          </option>
        ))}
      </select>
      {filter.op !== "exists" && (
        <CommitInput
          ariaLabel={t("builder.value")}
          className="w-44 font-mono"
          list={`telemetry-values-${filter.key}`}
          placeholder={filter.key === "duration" ? "250ms" : undefined}
          value={String(filter.value ?? "")}
          onCommit={setValue}
        />
      )}
      <Button type="button" variant="ghost" size="icon" aria-label={t("builder.removeCondition")} title={t("builder.removeCondition")} onClick={onRemove}>
        ×
      </Button>
      <datalist id={`telemetry-values-${filter.key}`}>
        {(facetValues[filter.key] ?? []).map((v) => (
          <option key={v} value={v} />
        ))}
      </datalist>
    </div>
  );
}

function GroupEditor({
  signal,
  group,
  path,
  depth,
  facetValues,
  onUpdate,
  onRemove,
}: {
  signal: Signal;
  group: ExprGroup;
  path: ExprPath;
  depth: number;
  facetValues: Record<string, readonly string[]>;
  onUpdate(path: ExprPath, next: Expr): void;
  onRemove(path: ExprPath): void;
}) {
  const t = mod.useT();
  const join = "and" in group ? "and" : "or";
  const children = "and" in group ? group.and : group.or;
  const withChild = (child: Expr): ExprGroup => (join === "and" ? { and: [...children, child] } : { or: [...children, child] });
  return (
    <div className={depth > 0 ? "ml-4 space-y-2 rounded-lg border border-border bg-muted/30 p-3" : "space-y-2"}>
      <div className="flex items-center gap-2">
        <SegmentedControl
          aria-label={t("builder.groupJoin")}
          options={[
            { value: "and", label: t("builder.all") },
            { value: "or", label: t("builder.any") },
          ]}
          value={join}
          onValueChange={(next) => onUpdate(path, next === "and" ? { and: children } : { or: children })}
        />
        {depth > 0 && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={t("builder.removeGroup")}
            title={t("builder.removeGroup")}
            onClick={() => onRemove(path)}
          >
            ×
          </Button>
        )}
      </div>
      {children.map((child, i) => (
        <div key={i} className="space-y-2">
          {i > 0 && (
            <div className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{join === "and" ? t("builder.and") : t("builder.or")}</div>
          )}
          {isGroup(child) ? (
            <GroupEditor
              signal={signal}
              group={child}
              path={[...path, i]}
              depth={depth + 1}
              facetValues={facetValues}
              onUpdate={onUpdate}
              onRemove={onRemove}
            />
          ) : (
            <ConditionRow
              signal={signal}
              filter={child}
              facetValues={facetValues}
              onChange={(f) => onUpdate([...path, i], f)}
              onRemove={() => onRemove([...path, i])}
            />
          )}
        </div>
      ))}
      <div className="flex gap-2">
        <Button type="button" variant="secondary" size="sm" onClick={() => onUpdate(path, withChild(defaultCondition(signal)))}>
          {t("builder.addCondition")}
        </Button>
        {depth < 2 && (
          <Button type="button" variant="secondary" size="sm" onClick={() => onUpdate(path, withChild({ and: [defaultCondition(signal)] }))}>
            {t("builder.addGroup")}
          </Button>
        )}
      </div>
    </div>
  );
}

/** The layered filter builder over one search expression; every edit rewrites the query in the address. */
function FilterBuilder({
  signal,
  expr,
  facetValues,
  onChange,
}: {
  signal: Signal;
  expr: Expr;
  facetValues: Record<string, readonly string[]>;
  onChange(next: Expr): void;
}) {
  const t = mod.useT();
  const root = normalizeRoot(expr);
  return (
    <section aria-label={t("builder.title")} className="space-y-2">
      <GroupEditor
        signal={signal}
        group={root}
        path={[]}
        depth={0}
        facetValues={facetValues}
        onUpdate={(path, next) => onChange(setAt(root, path, next))}
        onRemove={(path) => onChange(removeAt(root, path))}
      />
      <datalist id={`telemetry-keys-${signal}`}>
        {[...new Set([...PROPERTY_KEYS[signal], ...Object.keys(facetValues)])].map((k) => (
          <option key={k} value={k} />
        ))}
      </datalist>
    </section>
  );
}

function SearchPage({ params }: PageProps<typeof telemetryContract.pages.search>) {
  const t = mod.useT();
  const language = useLanguage();
  const navigate = useNavigate();
  const { signal } = params;
  const q = params.q ?? "";
  const last = params.last ?? DEFAULT_RANGE;
  const range: Range = params.from ? { from: params.from, ...(params.to ? { to: params.to } : {}) } : { last };
  const window = params.from ? t("range.window", { from: timeOf(params.from, language), to: params.to ? timeOf(params.to, language) : "…" }) : undefined;
  const [text, setText] = useState(q);
  const [shownQ, setShownQ] = useState(q);
  if (shownQ !== q) {
    // The address changed (a link, back): the box follows it.
    setShownQ(q);
    setText(q);
  }
  // Grouped when `by` is in the address; an unknown key (the other signal's, say) falls back to the default.
  const byKnown = params.by !== undefined && (keysOf(signal).includes(params.by) || params.by.startsWith("attr.") || params.by.startsWith("resource."));
  const effectiveBy = byKnown ? params.by! : DEFAULT_BY[signal];
  const grouped = params.by !== undefined;
  const order = params.order ?? "count";

  // A new range replaces the window; anything else keeps it. A new signal groups by its own keys.
  const go = (next: { signal?: Signal; q?: string; last?: string; from?: string; to?: string; by?: string | null; order?: string }) => {
    const target: SearchParams = { signal: next.signal ?? signal, q: next.q ?? q };
    if (next.from) {
      target.from = next.from;
      target.to = next.to;
    } else if (next.last) target.last = next.last;
    else if (params.from) {
      target.from = params.from;
      target.to = params.to;
    } else if (params.last) target.last = params.last;
    const by = next.by === null ? undefined : (next.by ?? (next.signal ? undefined : params.by));
    if (by) target.by = by;
    const nextOrder = next.order ?? params.order;
    if (nextOrder) target.order = nextOrder as SearchParams["order"];
    navigate(telemetryContract.pages.search, target);
  };

  const parsed = useMemo((): { where?: Expr; error?: unknown } => {
    try {
      return { where: parseQueryText(signal, q) };
    } catch (error) {
      return { error };
    }
  }, [signal, q]);
  const telemetry = mod.useModule(telemetryContract);
  const enabled = parsed.where !== undefined;
  const result = telemetry.queries.search.useQuery({ signal, range, where: parsed.where ?? EMPTY_EXPR, limit: SEARCH_LIMIT }, { enabled });
  const series = useLatest(telemetry.queries.series.useQuery({ signal, range, where: parsed.where ?? EMPTY_EXPR }, { enabled }).data);
  const facets = useLatest(telemetry.queries.facets.useQuery({ signal, range, where: parsed.where ?? EMPTY_EXPR }, { enabled }).data);
  const aggregateQ = telemetry.queries.aggregate.useQuery(
    { signal, range, where: parsed.where ?? EMPTY_EXPR, by: effectiveBy, order, limit: 100 },
    { enabled: enabled && grouped },
  );
  const aggregate = useLatest(aggregateQ.data);
  const chartSeries = [
    { key: "ok", label: signal === "traces" ? t("chart.ok") : t("chart.other"), color: "var(--chart-1)" },
    { key: "errors", label: t("chart.errors"), color: "var(--chart-critical)" },
  ];
  const problem = parsed.error ?? (grouped ? aggregateQ.error : result.error);
  const rows = signal === "traces" ? result.data?.spans : result.data?.logs;
  const shownSql = grouped ? aggregate.data?.sql : result.data?.sql;

  /** Facet chips work on the root layer: picking a value replaces that key's filter there, `Any` clears it. */
  const setFilter = (key: string, value: string | null) => {
    if (!parsed.where) return;
    go({ q: formatQueryText(replaceRootFilter(parsed.where, key, value)) });
  };
  const facetValue = (key: string): string | null => {
    const f = parsed.where && conditionsOf(parsed.where).find((f) => f.key === key && f.op === "=");
    return f && f.value !== undefined ? String(f.value) : null;
  };
  // The app's state keys the matches carried (`attr.app.*`, `attr.client.app.*`): offered to group by too.
  const stateKeys = (facets.data?.facets ?? []).map((f) => f.key).filter((k) => k.startsWith("attr.app.") || k.startsWith("attr.client.app."));
  const facetValues: Record<string, readonly string[]> = Object.fromEntries((facets.data?.facets ?? []).map((f) => [f.key, f.values.map((v) => v.value)]));
  /** Picking a group drills into its rows: the group key becomes a filter, grouping turns off. */
  const pickGroup = (value: string) =>
    go({
      by: null,
      q: formatQueryText(replaceRootFilter(parsed.where ?? EMPTY_EXPR, effectiveBy, value)),
    });
  const orderOf = (o: (typeof aggregateOrders)[number]) =>
    ({
      count: t("aggregate.order.count"),
      errors: t("aggregate.order.errors"),
      p95: t("aggregate.order.p95"),
      max: t("aggregate.order.max"),
      latest: t("aggregate.order.latest"),
    })[o];

  const submit = (event: { preventDefault(): void }) => {
    event.preventDefault();
    go({ q: text.trim() });
  };

  return (
    <main className="space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <h1 className="text-2xl font-semibold">{t("search.title")}</h1>
        <div className="flex flex-wrap gap-2">
          <SegmentedControl<Signal>
            aria-label={t("search.signal")}
            options={[
              { value: "traces", label: t("search.traces") },
              { value: "logs", label: t("search.logs") },
            ]}
            value={signal}
            onValueChange={(next) => go({ signal: next })}
          />
          <RangePicker value={last} window={window} onChange={(next) => go({ last: next })} />
        </div>
      </header>
      <form onSubmit={submit} className="space-y-1">
        <div className="flex gap-2">
          <Input
            aria-label={t("search.query")}
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder={t("search.placeholder")}
            className="font-mono"
            spellCheck={false}
          />
          <Button type="submit">{t("search.run")}</Button>
        </div>
        <p className="text-xs text-muted-foreground">{t("search.help", { keys: keysOf(signal).join(", ") })}</p>
      </form>
      {parsed.where && <SaveSearch signal={signal} query={q} by={grouped ? effectiveBy : null} />}
      {parsed.where && (
        <FilterBuilder signal={signal} expr={parsed.where} facetValues={facetValues} onChange={(next) => go({ q: formatQueryText(pruneEmptyExpr(next)) })} />
      )}
      {facets.data && !problem && (
        <div className="flex flex-wrap gap-x-6 gap-y-2">
          {facets.data.facets
            .filter((facet) => facet.values.length > 1)
            .map((facet) => (
              <FilterChips
                key={facet.key}
                label={facet.key}
                anyLabel={t("filter.any")}
                value={facetValue(facet.key)}
                options={facet.values.map((v) => ({ value: v.value, label: `${v.value} · ${v.count}` }))}
                onChange={(v) => setFilter(facet.key, v)}
              />
            ))}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
        <SegmentedControl
          aria-label={t("search.view")}
          options={[
            { value: "rows", label: t("search.rows") },
            { value: "grouped", label: t("search.grouped") },
          ]}
          value={grouped ? "grouped" : "rows"}
          onValueChange={(next) => go({ by: next === "grouped" ? effectiveBy : null })}
        />
        {grouped && (
          <>
            <FilterChips
              label={t("aggregate.by")}
              anyLabel={null}
              value={effectiveBy}
              options={[...new Set([...GROUP_KEYS[signal], ...stateKeys])].map((k) => ({ value: k, label: k }))}
              onChange={(v) => v && go({ by: v })}
            />
            <FilterChips
              label={t("aggregate.order")}
              anyLabel={null}
              value={order}
              options={aggregateOrders.filter((o) => signal === "traces" || (o !== "p95" && o !== "max")).map((o) => ({ value: o, label: orderOf(o) }))}
              onChange={(v) => v && go({ order: v })}
            />
          </>
        )}
      </div>
      {series.data && !problem && (
        <section className="space-y-1">
          <TimeSeriesChart
            aria-label={t("chart.label")}
            series={chartSeries}
            stepMs={series.data.stepMs}
            buckets={series.data.buckets.map((b) => ({ start: b.start, values: { ok: b.count - b.errors, errors: b.errors } }))}
            stale={series.stale}
            onSelect={(bucket) => go({ from: new Date(bucket.start).toISOString(), to: new Date(bucket.start + series.data!.stepMs).toISOString() })}
            labels={{ table: t("chart.table"), time: t("time") }}
          />
          <p className="text-xs text-muted-foreground">{t("chart.zoom")}</p>
        </section>
      )}
      {problem ? (
        <Problem>{problemOf(t, problem)}</Problem>
      ) : grouped ? (
        !aggregate.data ? (
          <p className="text-sm text-muted-foreground">{t("loading")}</p>
        ) : aggregate.data.rows.length === 0 ? (
          <EmptyState title={t("search.empty")} />
        ) : (
          <AggregateTable rows={aggregate.data.rows} signal={signal} language={language} onPick={pickGroup} />
        )
      ) : !rows ? (
        <p className="text-sm text-muted-foreground">{t("loading")}</p>
      ) : rows.length === 0 ? (
        <EmptyState title={t("search.empty")} />
      ) : (
        <>
          <p className="text-sm text-muted-foreground">
            {rows.length === SEARCH_LIMIT ? t("search.capped", { count: SEARCH_LIMIT }) : t.plural("search.count", rows.length)}
          </p>
          {signal === "traces" ? <SpanTable spans={result.data!.spans} language={language} /> : <LogTable logs={result.data!.logs} language={language} />}
        </>
      )}
      {shownSql && (
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer">{t("search.sql")}</summary>
          <pre className="mt-2 overflow-x-auto rounded bg-muted p-2 font-mono">{shownSql}</pre>
        </details>
      )}
    </main>
  );
}

/** Matches grouped by a key: how many, how many failed, how long, when first and last seen. Picking a value filters to it. */
function AggregateTable({ rows, signal, language, onPick }: { rows: readonly AggregateRow[]; signal: Signal; language: string; onPick(value: string): void }) {
  const t = mod.useT();
  const num = (n: number) => n.toLocaleString(language);
  const ms = (n: number | null) => (n === null ? "–" : formatDuration(n));
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{t("name")}</TableHead>
          <TableHead className="text-right">{t("aggregate.count")}</TableHead>
          <TableHead className="text-right">{t("aggregate.failed")}</TableHead>
          {signal === "traces" && (
            <>
              <TableHead className="text-right">{t("aggregate.avg")}</TableHead>
              <TableHead className="text-right">p50</TableHead>
              <TableHead className="text-right">p95</TableHead>
              <TableHead className="text-right">max</TableHead>
            </>
          )}
          <TableHead>{t("aggregate.first")}</TableHead>
          <TableHead>{t("aggregate.latest")}</TableHead>
          <TableHead>{t("aggregate.trace")}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={row.value}>
            <TableCell>
              <button type="button" onClick={() => onPick(row.value)} className="font-medium underline-offset-4 hover:underline">
                {row.value || t("aggregate.none")}
              </button>
              {row.sample && (
                <div className="max-w-xl truncate text-xs text-muted-foreground" title={row.sample}>
                  {row.sample}
                </div>
              )}
            </TableCell>
            <TableCell className="text-right tabular-nums">{num(row.count)}</TableCell>
            <TableCell className="text-right tabular-nums">
              {row.errors > 0 ? <StatusBadge tone="error">{num(row.errors)}</StatusBadge> : num(row.errors)}
            </TableCell>
            {signal === "traces" && (
              <>
                <TableCell className="text-right tabular-nums">{ms(row.avgMs)}</TableCell>
                <TableCell className="text-right tabular-nums">{ms(row.p50Ms)}</TableCell>
                <TableCell className="text-right tabular-nums">{ms(row.p95Ms)}</TableCell>
                <TableCell className="text-right tabular-nums">{ms(row.maxMs)}</TableCell>
              </>
            )}
            <TableCell className="whitespace-nowrap text-muted-foreground tabular-nums">{timeOf(row.first, language)}</TableCell>
            <TableCell className="whitespace-nowrap text-muted-foreground tabular-nums">{timeOf(row.latest, language)}</TableCell>
            <TableCell>
              {row.latestTrace && (
                <Link to={telemetryContract.pages.trace} params={{ traceId: row.latestTrace }} className="font-mono text-xs underline-offset-4 hover:underline">
                  {row.latestTrace.slice(0, 8)}
                </Link>
              )}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function SpanTable({
  spans,
  language,
}: {
  spans: readonly { time: string; traceId: string; spanId: string; host: string; service: string; name: string; durationMs: number; status: string }[];
  language: string;
}) {
  const t = mod.useT();
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{t("time")}</TableHead>
          <TableHead>{t("hosts.host")}</TableHead>
          <TableHead>{t("name")}</TableHead>
          <TableHead className="text-right">{t("duration")}</TableHead>
          <TableHead>{t("status")}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {spans.map((span) => (
          <TableRow key={span.spanId}>
            <TableCell className="whitespace-nowrap text-muted-foreground tabular-nums">{timeOf(span.time, language)}</TableCell>
            <TableCell className="whitespace-nowrap">
              {span.host}
              {span.service !== span.host && <span className="text-muted-foreground"> · {span.service}</span>}
            </TableCell>
            <TableCell>
              <Link to={telemetryContract.pages.trace} params={{ traceId: span.traceId }} className="underline-offset-4 hover:underline">
                {span.name}
              </Link>
            </TableCell>
            <TableCell className="text-right tabular-nums">{formatDuration(span.durationMs)}</TableCell>
            <TableCell>
              {isError(span.status) ? <StatusBadge tone="error">{span.status}</StatusBadge> : <span className="text-muted-foreground">{span.status}</span>}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function LogTable({ logs, language }: { logs: readonly LogRow[]; language: string }) {
  const t = mod.useT();
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{t("time")}</TableHead>
          <TableHead>{t("severity")}</TableHead>
          <TableHead>{t("hosts.host")}</TableHead>
          <TableHead className="w-full">{t("message")}</TableHead>
          <TableHead>{t("trace")}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {logs.map((log, i) => (
          <TableRow key={`${log.time}-${i}`}>
            <TableCell className="whitespace-nowrap align-top text-muted-foreground tabular-nums">{timeOf(log.time, language)}</TableCell>
            <TableCell className="align-top">{isErrorLevel(log.severity) ? <StatusBadge tone="error">{log.severity}</StatusBadge> : log.severity}</TableCell>
            <TableCell className="whitespace-nowrap align-top">{log.host}</TableCell>
            <TableCell className="whitespace-pre-wrap break-all align-top font-mono text-xs">{log.body}</TableCell>
            <TableCell className="align-top">
              {log.traceId && (
                <Link to={telemetryContract.pages.trace} params={{ traceId: log.traceId }} className="font-mono text-xs underline-offset-4 hover:underline">
                  {log.traceId.slice(0, 8)}
                </Link>
              )}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

// --- service map --------------------------------------------------------------------------

/** A search that finds a map box's spans: a service's own, or the calls that went to an external peer. */
function queryOfNode(name: string, external: boolean): string {
  if (!external) return `service=${name}`;
  if (name.includes(":")) return `kind=Client attr.server.address=${name.slice(0, name.lastIndexOf(":"))}`;
  return `kind=Client attr.db.system.name=${name}`;
}

function MapPage({ params }: PageProps<typeof telemetryContract.pages.map>) {
  const t = mod.useT();
  const navigate = useNavigate();
  const last = params.last ?? DEFAULT_RANGE;
  const telemetry = mod.useModule(telemetryContract);
  const map = telemetry.queries.serviceMap.useQuery({ range: { last } });
  const num = (n: number) => n.toLocaleString();
  return (
    <main className="space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold">{t("map.title")}</h1>
          <p className="max-w-3xl text-sm text-muted-foreground">{t("map.intro")}</p>
        </div>
        <RangePicker value={last} onChange={(next) => navigate(telemetryContract.pages.map, { last: next })} />
      </header>
      {map.error ? (
        <Problem>{problemOf(t, map.error)}</Problem>
      ) : !map.data ? (
        <p className="text-sm text-muted-foreground">{t("loading")}</p>
      ) : map.data.edges.length === 0 ? (
        <EmptyState title={t("map.empty")} />
      ) : (
        <ServiceMap
          nodes={map.data.nodes}
          edges={map.data.edges}
          onSelect={(name) => {
            const external = map.data!.nodes.find((n) => n.name === name)?.external ?? false;
            navigate(telemetryContract.pages.search, { signal: "traces", q: queryOfNode(name, external), last });
          }}
          labels={{
            map: t("map.title"),
            table: t("chart.table"),
            from: t("map.from"),
            to: t("map.to"),
            calls: t("map.calls"),
            failed: t("map.failed"),
            requests: (n) => t("map.requests", { count: num(n) }),
            errors: (n) => t("map.errors", { count: num(n) }),
            edge: (calls, errors) => (errors ? t("map.edgeFailed", { calls: num(calls), errors: num(errors) }) : t("map.edge", { calls: num(calls) })),
          }}
        />
      )}
    </main>
  );
}

// --- trace --------------------------------------------------------------------------------

function TracePage({ params }: PageProps<typeof telemetryContract.pages.trace>) {
  const t = mod.useT();
  const language = useLanguage();
  const telemetry = mod.useModule(telemetryContract);
  const trace = telemetry.queries.trace.useQuery({ traceId: params.traceId });
  const [picked, setPicked] = useState<string>();

  const spans = useMemo(
    () =>
      (trace.data?.spans ?? []).map((s) => ({
        ...s,
        parentSpanId: s.parentSpanId,
        status: isError(s.status) ? ("error" as const) : s.status === "Ok" ? ("ok" as const) : ("unset" as const),
      })),
    [trace.data],
  );
  const root = spans.find((s) => !s.parentSpanId || !spans.some((p) => p.spanId === s.parentSpanId));
  const span = spans.find((s) => s.spanId === picked) ?? root;
  const services = [...new Set(spans.map((s) => s.service))];
  const errors = spans.filter((s) => s.status === "error").length;
  const durationMs = spans.length ? Math.max(...spans.map((s) => s.startMs + s.durationMs)) - Math.min(...spans.map((s) => s.startMs)) : 0;

  return (
    <main className="space-y-4">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold">{root ? root.name : t("trace.title", { id: params.traceId.slice(0, 8) })}</h1>
        <p className="flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
          <span className="font-mono">{params.traceId}</span>
          {spans.length > 0 && (
            <>
              <span>· {t.plural("trace.spanCount", spans.length)}</span>
              <span>· {services.join(", ")}</span>
              <span>· {formatDuration(durationMs)}</span>
              {root && <span>· {timeOf(root.time, language)}</span>}
              {errors > 0 && <StatusBadge tone="error">{t.plural("trace.errors", errors)}</StatusBadge>}
            </>
          )}
        </p>
      </header>
      {trace.error ? (
        <Problem>{problemOf(t, trace.error)}</Problem>
      ) : !trace.data ? (
        <p className="text-sm text-muted-foreground">{t("loading")}</p>
      ) : spans.length === 0 ? (
        <EmptyState title={t("trace.missing")} />
      ) : (
        <>
          <TraceWaterfall
            spans={spans}
            selectedId={span?.spanId}
            onSelect={(s) => setPicked(s.spanId)}
            detail={(s) => s.attributes["http.response.status_code"] ?? s.attributes["hakeee.outcome"]}
            labels={{
              trace: t("trace.waterfall"),
              spans: (count) => t.plural("trace.spanCount", count),
              empty: t("trace.noSpans"),
              fold: t("trace.fold"),
              unfold: t("trace.unfold"),
            }}
          />
          {span ? <SpanDetails span={span} logs={trace.data.logs.filter((l) => l.spanId === span.spanId)} /> : <p>{t("trace.pick")}</p>}
          <section className="space-y-2">
            <h2 className="text-lg font-semibold">{t("trace.logs")}</h2>
            {trace.data.logs.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("trace.noLogs")}</p>
            ) : (
              <LogTable logs={trace.data.logs} language={language} />
            )}
          </section>
          {trace.data.nearby.length > 0 && (
            <section className="space-y-2">
              <h2 className="text-lg font-semibold">{t("trace.nearby")}</h2>
              <p className="max-w-3xl text-sm text-muted-foreground">{t("trace.nearby.body")}</p>
              <LogTable logs={trace.data.nearby} language={language} />
            </section>
          )}
        </>
      )}
    </main>
  );
}

function SpanDetails({ span, logs }: { span: TraceSpan & { status: string }; logs: readonly LogRow[] }) {
  const t = mod.useT();
  return (
    <section className="space-y-3 rounded-lg border border-border p-4" aria-label={span.name}>
      <header className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 className="text-lg font-semibold">{span.name}</h2>
        <span className="text-sm text-muted-foreground">
          {span.service} · {span.kind} · {formatDuration(span.durationMs)}
        </span>
        {span.status === "error" && <StatusBadge tone="error">{span.statusMessage || "Error"}</StatusBadge>}
      </header>
      <div className="grid gap-4 lg:grid-cols-2">
        <Attributes title={t("trace.attributes")} values={span.attributes} />
        <Attributes title={t("trace.resource")} values={span.resource} />
      </div>
      {logs.length > 0 && (
        <div className="space-y-1">
          <h3 className="text-sm font-medium">{t("trace.spanLogs")}</h3>
          <pre className="overflow-x-auto whitespace-pre-wrap rounded bg-muted p-2 font-mono text-xs">
            {logs.map((l) => `${l.severity} ${l.body}`).join("\n")}
          </pre>
        </div>
      )}
    </section>
  );
}

function Attributes({ title, values }: { title: string; values: Record<string, string> }) {
  const entries = Object.entries(values).sort(([a], [b]) => a.localeCompare(b));
  if (entries.length === 0) return null;
  return (
    <div className="space-y-1">
      <h3 className="text-sm font-medium">{title}</h3>
      <dl className="grid grid-cols-[minmax(8rem,auto)_1fr] gap-x-3 gap-y-0.5 text-xs">
        {entries.map(([key, value]) => (
          <div key={key} className="contents">
            <dt className="font-mono text-muted-foreground">{key}</dt>
            <dd className="break-all font-mono">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

// --- saved searches ----------------------------------------------------------------------

const SELECT_CLASS = "h-10 rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

const measureText = (t: T, measure: AlertDto["measure"]) => ({ count: t("measure.count"), errors: t("measure.errors"), p95: t("measure.p95") })[measure];

/** The name and the alert of a saved search, new (from the search page) or one being changed. */
function SavedForm({
  signal,
  query,
  by,
  saved,
  onDone,
}: {
  signal: Signal;
  query: string;
  by: string | null;
  saved?: SavedDto | undefined;
  onDone: (saved: boolean) => void;
}) {
  const t = mod.useT();
  const telemetry = mod.useModule(telemetryContract);
  const [name, setName] = useState(saved?.name ?? query.slice(0, 120));
  const [measure, setMeasure] = useState<AlertDto["measure"] | "">(saved?.alert?.measure ?? "");
  const [above, setAbove] = useState(String(saved?.alert?.above ?? 0));
  const [window, setWindow] = useState<AlertDto["window"]>(saved?.alert?.window ?? "15m");
  const [problem, setProblem] = useState<string | null>(null);
  const measures = alertMeasures.filter((m) => m !== "p95" || signal === "traces");

  const submit = async (event: { preventDefault(): void }) => {
    event.preventDefault();
    setProblem(null);
    const threshold = Number(above);
    try {
      await telemetry.commands.save.call({
        ...(saved ? { id: saved.id } : {}),
        name: name.trim() || query || "*",
        signal,
        query,
        by,
        alert: measure === "" ? null : { measure, above: Number.isFinite(threshold) && threshold >= 0 ? threshold : 0, window },
      });
      await telemetry.queries.saved.invalidate();
      onDone(true);
    } catch (error) {
      setProblem(problemOf(t, error));
    }
  };

  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-3" aria-label={t("save.title")}>
      <Field label={t("save.name")}>
        <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} required />
      </Field>
      <div className="flex flex-wrap items-end gap-2">
        <Field label={t("save.alert")}>
          <select className={SELECT_CLASS} value={measure} onChange={(e) => setMeasure(e.target.value as AlertDto["measure"] | "")}>
            <option value="">{t("save.alertOff")}</option>
            {measures.map((m) => (
              <option key={m} value={m}>
                {measureText(t, m)}
              </option>
            ))}
          </select>
        </Field>
        {measure !== "" && (
          <>
            <Field label={t("save.above")}>
              <Input type="number" min={0} step="any" value={above} onChange={(e) => setAbove(e.target.value)} className="w-28" />
            </Field>
            <Field label={t("save.window")}>
              <select className={SELECT_CLASS} value={window} onChange={(e) => setWindow(e.target.value as AlertDto["window"])}>
                {alertWindows.map((w) => (
                  <option key={w} value={w}>
                    {w}
                  </option>
                ))}
              </select>
            </Field>
          </>
        )}
      </div>
      {problem && <Problem>{problem}</Problem>}
      <div className="flex gap-2">
        <Button type="submit">{t("save.submit")}</Button>
        <Button type="button" variant="secondary" onClick={() => onDone(false)}>
          {t("save.cancel")}
        </Button>
      </div>
    </form>
  );
}

/** "Save search" under the query: the form opens in place, and says where the search went once saved. */
function SaveSearch({ signal, query, by }: { signal: Signal; query: string; by: string | null }) {
  const t = mod.useT();
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState(false);
  if (!open)
    return (
      <div className="flex flex-wrap items-center gap-3">
        <Button
          variant="secondary"
          size="sm"
          onClick={() => {
            setOpen(true);
            setDone(false);
          }}
        >
          {t("save.button")}
        </Button>
        {done && (
          <span role="status" className="text-sm">
            <Link to={telemetryContract.pages.saved} params={{}} className="underline-offset-4 hover:underline">
              {t("save.saved")}
            </Link>
          </span>
        )}
      </div>
    );
  return (
    <Card>
      <CardContent className="p-4 sm:p-4">
        <SavedForm
          key={`${signal}:${query}`}
          signal={signal}
          query={query}
          by={by}
          onDone={(saved) => {
            setOpen(false);
            setDone(saved);
          }}
        />
      </CardContent>
    </Card>
  );
}

/** A saved search's matches over the page's range, as a sparkline with the total. */
function SavedMatches({ saved, last }: { saved: SavedDto; last: string }) {
  const t = mod.useT();
  const language = useLanguage();
  const telemetry = mod.useModule(telemetryContract);
  const where = useMemo(() => {
    try {
      return parseQueryText(saved.signal, saved.query);
    } catch {
      return undefined;
    }
  }, [saved.signal, saved.query]);
  const series = telemetry.queries.series.useQuery({ signal: saved.signal, range: { last }, where: where ?? EMPTY_EXPR, buckets: 30 }, { enabled: !!where });
  if (!series.data) return null;
  const { stepMs, buckets } = series.data;
  const total = buckets.reduce((sum, b) => sum + b.count, 0);
  const failed = buckets.reduce((sum, b) => sum + b.errors, 0);
  return (
    <span className="inline-flex items-center gap-3 tabular-nums">
      <Sparkline
        values={buckets.map((b) => b.count)}
        label={t("saved.matches")}
        titleOf={(count, i) => t("hosts.trendPoint", { count, time: timeOf(new Date(buckets[i]?.start ?? 0).toISOString(), language) })}
      />
      <span>{total}</span>
      {failed > 0 && <StatusBadge tone="error">{failed}</StatusBadge>}
      <span className="sr-only">{stepText(stepMs)}</span>
    </span>
  );
}

function SavedCard({ saved, last }: { saved: SavedDto; last: string }) {
  const t = mod.useT();
  const language = useLanguage();
  const telemetry = mod.useModule(telemetryContract);
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const remove = async () => {
    await telemetry.commands.remove.call({ id: saved.id });
    await telemetry.queries.saved.invalidate();
  };
  return (
    <Card aria-label={saved.name}>
      <CardContent className="space-y-2 p-4 sm:p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <Link
              to={telemetryContract.pages.search}
              params={{ signal: saved.signal, q: saved.query, last, ...(saved.by ? { by: saved.by } : {}) }}
              className="truncate font-medium underline-offset-4 hover:underline"
            >
              {saved.name}
            </Link>
            {saved.alert &&
              (saved.state === "firing" ? <StatusBadge tone="error">{t("saved.firing")}</StatusBadge> : <StatusBadge tone="ok">{t("saved.ok")}</StatusBadge>)}
          </div>
          <SavedMatches saved={saved} last={last} />
        </div>
        <p className="break-all font-mono text-xs text-muted-foreground">
          {saved.signal === "logs" ? `${t("search.logs")}: ` : ""}
          {saved.query || "*"}
        </p>
        <p className="text-sm">
          {saved.alert
            ? t("saved.alert", { measure: measureText(t, saved.alert.measure), window: saved.alert.window, above: saved.alert.above })
            : t("saved.noAlert")}
          {saved.alert && saved.lastValue !== null && saved.checkedAt && (
            <span className="text-muted-foreground">
              {" · "}
              {t("saved.now", {
                value: saved.alert.measure === "p95" ? formatDuration(saved.lastValue) : Math.round(saved.lastValue * 10) / 10,
                time: clockOf(saved.checkedAt, language),
              })}
              {saved.state === "firing" && saved.firedAt && `, ${t("saved.firedAt", { time: clockOf(saved.firedAt, language) })}`}
            </span>
          )}
        </p>
        {editing ? (
          <SavedForm signal={saved.signal} query={saved.query} by={saved.by} saved={saved} onDone={() => setEditing(false)} />
        ) : (
          <div className="flex gap-2">
            <Button size="sm" variant="secondary" onClick={() => setEditing(true)}>
              {t("saved.edit")}
            </Button>
            {removing ? (
              <Button size="sm" variant="destructive" onClick={() => void remove()} onBlur={() => setRemoving(false)}>
                {t("saved.remove")}?
              </Button>
            ) : (
              <Button size="sm" variant="ghost" onClick={() => setRemoving(true)}>
                {t("saved.remove")}
              </Button>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function SavedPage({ params }: PageProps<typeof telemetryContract.pages.saved>) {
  const t = mod.useT();
  const navigate = useNavigate();
  const last = params.last ?? DEFAULT_RANGE;
  const telemetry = mod.useModule(telemetryContract);
  const saved = telemetry.queries.saved.useQuery({});
  const list = [...(saved.data?.saved ?? [])].sort((a, b) => Number(b.state === "firing") - Number(a.state === "firing"));
  return (
    <main className="space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold">{t("saved.title")}</h1>
          <p className="text-sm text-muted-foreground">{t("saved.intro")}</p>
        </div>
        <RangePicker value={last} onChange={(next) => navigate(telemetryContract.pages.saved, { last: next })} />
      </header>
      {saved.error ? (
        <Problem>{problemOf(t, saved.error)}</Problem>
      ) : !saved.data ? (
        <p className="text-sm text-muted-foreground">{t("loading")}</p>
      ) : list.length === 0 ? (
        <EmptyState title={t("saved.empty")} />
      ) : (
        <div className="space-y-3">
          {list.map((s) => (
            <SavedCard key={s.id} saved={s} last={last} />
          ))}
        </div>
      )}
    </main>
  );
}

/** The telemetry web module: hosts, search, service map, saved searches and trace pages, and nav entries. */
export const telemetryWeb = mod.define({
  pages: { hosts: HostsPage, search: SearchPage, map: MapPage, saved: SavedPage, trace: TracePage },
  nav: [
    { label: (t) => t("nav"), to: telemetryContract.pages.hosts, order: 95 },
    { label: (t) => t("nav.map"), to: telemetryContract.pages.map, order: 96 },
    { label: (t) => t("nav.saved"), to: telemetryContract.pages.saved, order: 97 },
  ],
});
