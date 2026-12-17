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
  EmptyState,
  formatDuration,
  Input,
  SegmentedControl,
  StatusBadge,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TraceWaterfall,
} from "@hakeee/ui";
import { useMemo, useState, type ReactNode } from "react";
import { telemetryContract, type LogRow, type TraceSpan } from "./contract.js";
import { keysOf, parseQueryText, QueryError, type Filter, type Signal } from "./query.js";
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

function RangePicker({ value, onChange }: { value: string; onChange: (last: string) => void }) {
  const t = mod.useT();
  const options: { value: string; label: string }[] = RANGES.map((r) => ({ value: r, label: r }));
  if (!RANGES.includes(value as (typeof RANGES)[number])) options.push({ value, label: value });
  return <SegmentedControl aria-label={t("range")} options={options} value={value} onValueChange={onChange} />;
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
                  <TableCell className="text-right tabular-nums">{host.requests}</TableCell>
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

function SearchPage({ params }: PageProps<typeof telemetryContract.pages.search>) {
  const t = mod.useT();
  const language = useLanguage();
  const navigate = useNavigate();
  const { signal } = params;
  const q = params.q ?? "";
  const last = params.last ?? DEFAULT_RANGE;
  const [text, setText] = useState(q);
  const [shownQ, setShownQ] = useState(q);
  if (shownQ !== q) {
    // The address changed (a link, back): the box follows it.
    setShownQ(q);
    setText(q);
  }
  const go = (next: { signal?: Signal; q?: string; last?: string }) =>
    navigate(telemetryContract.pages.search, { signal: next.signal ?? signal, q: next.q ?? q, last: next.last ?? last });

  const parsed = useMemo((): { where?: Filter[]; error?: unknown } => {
    try {
      return { where: parseQueryText(signal, q) };
    } catch (error) {
      return { error };
    }
  }, [signal, q]);
  const telemetry = mod.useModule(telemetryContract);
  const result = telemetry.queries.search.useQuery(
    { signal, range: { last }, where: parsed.where ?? [], limit: SEARCH_LIMIT },
    { enabled: parsed.where !== undefined },
  );
  const problem = parsed.error ?? result.error;
  const rows = signal === "traces" ? result.data?.spans : result.data?.logs;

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
          <RangePicker value={last} onChange={(next) => go({ last: next })} />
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
      {problem ? (
        <Problem>{problemOf(t, problem)}</Problem>
      ) : !rows ? (
        <p className="text-sm text-muted-foreground">{t("loading")}</p>
      ) : rows.length === 0 ? (
        <EmptyState title={t("search.empty")} />
      ) : (
        <>
          <p className="text-sm text-muted-foreground">{t.plural("search.count", rows.length)}</p>
          {signal === "traces" ? <SpanTable spans={result.data!.spans} language={language} /> : <LogTable logs={result.data!.logs} language={language} />}
        </>
      )}
      {result.data && (
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer">{t("search.sql")}</summary>
          <pre className="mt-2 overflow-x-auto rounded bg-muted p-2 font-mono">{result.data.sql}</pre>
        </details>
      )}
    </main>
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

/** The telemetry web module: hosts, search and trace pages, and a nav entry. */
export const telemetryWeb = mod.define({
  pages: { hosts: HostsPage, search: SearchPage, trace: TracePage },
  nav: [{ label: (t) => t("nav"), to: telemetryContract.pages.hosts, order: 95 }],
});
