/**
 * The reports web part: the dashboards page (each org's dashboards, arranged
 * by `reports:manage`) and `MetricTile`, one metric for any page:
 *
 * ```tsx
 * <mod.Component of={reportsContract.components.MetricTile} source="billing" metric="invoiced" period="thisMonth" />
 * ```
 */
import { useLanguage } from "@hakeee/i18n/react";
import { ModuleRpcError, useCan, webModule } from "@hakeee/module-host/web";
import { Alert, AlertDescription, Button, downloadBlob, Field, formatHours, formatMoney, Input, SegmentedControl } from "@hakeee/ui";
import { useState, type ReactNode } from "react";
import { PERIODS, reportsContract, type CatalogItem, type Dashboard, type MetricTileProps, type Period, type Tile } from "./contract.js";
import { reportsStrings } from "./strings.js";

export { reportsStrings } from "./strings.js";

const mod = webModule({ contract: reportsContract, strings: reportsStrings });
type T = ReturnType<typeof mod.useT>;

const problemText = (t: T, error: unknown) => (error instanceof ModuleRpcError && error.status === 403 ? t("error.forbidden") : t("error.other"));
const selectClass = "h-9 rounded-md border bg-background px-2 text-sm";

/** A metric's value as people read it. */
export function formatValue(value: number, unit: CatalogItem["unit"], language: string, currency?: string): string {
  if (unit === "money") return currency ? formatMoney(value, currency, language) : String(Math.round(value * 100) / 100);
  if (unit === "hours") return formatHours(value);
  if (unit === "percent") return `${Math.round(value * 10) / 10} %`;
  return new Intl.NumberFormat(language).format(Math.round(value * 100) / 100);
}

/** One metric over a period: the number, its change against the span before, and bars of the series. */
function TileView({ tile, info, actions }: { tile: Omit<Tile, "id">; info: CatalogItem | undefined; actions?: ReactNode }) {
  const t = mod.useT();
  const language = useLanguage();
  const api = mod.useModule(reportsContract);
  const m = api.queries.measure.useQuery({ source: tile.source, metric: tile.metric, period: tile.period, ...(tile.by && { by: tile.by }) });
  const title = tile.title ?? info?.label ?? tile.metric;
  const current = info?.kind === "current";
  const download = async () => {
    const { filename, text } = await api.queries.csv.fetch({
      source: tile.source,
      metric: tile.metric,
      period: tile.period,
      language,
      ...(tile.by && { by: tile.by }),
    });
    downloadBlob(new Blob([text], { type: "text/csv;charset=utf-8" }), filename);
  };
  const d = m.data;
  const unit = info?.unit ?? "count";
  const change = d && d.previous !== null ? (d.previous === 0 ? null : (d.total - d.previous) / Math.abs(d.previous)) : undefined;
  const max = d ? Math.max(0, ...d.series.map((p) => p.value)) : 0;
  return (
    <article className="flex flex-col gap-2 rounded-lg border p-4" aria-label={title}>
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-sm font-medium">{title}</h3>
          <p className="text-xs text-muted-foreground">{current ? t("now") : t(`period.${tile.period}`)}</p>
        </div>
        {actions}
      </div>
      {m.isError ? (
        <p className="text-sm text-muted-foreground">{t("unavailable")}</p>
      ) : d ? (
        <>
          <p className="text-2xl font-semibold tabular-nums" data-value={d.total}>
            {formatValue(d.total, unit, language, d.currency)}
          </p>
          {change !== undefined && (
            <p
              className={`text-xs ${change === null ? "text-muted-foreground" : change >= 0 ? "text-green-700 dark:text-green-400" : "text-red-700 dark:text-red-400"}`}
            >
              {change === null
                ? t("noBefore")
                : t("vsBefore", {
                    change: `${change >= 0 ? "▲" : "▼"} ${new Intl.NumberFormat(language, { style: "percent", maximumFractionDigits: 0 }).format(Math.abs(change))}`,
                  })}
            </p>
          )}
          {tile.chart === "bars" && d.series.length > 0 && (
            <div
              className="flex h-24 items-end gap-px"
              role="img"
              aria-label={d.series.map((p) => `${p.key}: ${formatValue(p.value, unit, language, d.currency)}`).join(", ")}
            >
              {d.series.map((p) => (
                <div
                  key={p.key}
                  className="min-w-0 flex-1 rounded-t-sm bg-primary/70"
                  style={{ height: `${max ? Math.max(2, (p.value / max) * 100) : 2}%` }}
                  title={`${p.key}: ${formatValue(p.value, unit, language, d.currency)}`}
                />
              ))}
            </div>
          )}
          {!current && (
            <Button size="sm" variant="ghost" className="self-start px-0 text-xs" onClick={() => void download()}>
              {t("csv")}
            </Button>
          )}
        </>
      ) : null}
    </article>
  );
}

/** One metric for any page. */
export function MetricTile({ source, metric, period = "30d", chart = "number", title }: MetricTileProps) {
  const language = useLanguage();
  const api = mod.useModule(reportsContract);
  const catalog = api.queries.catalog.useQuery({ language });
  const info = catalog.data?.find((m) => m.source === source && m.key === metric);
  return <TileView tile={{ source, metric, period, chart, ...(title && { title }) }} info={info} />;
}

let counter = 0;
const newId = () => `t${Date.now().toString(36)}${(counter++).toString(36)}`;

/** Arranging a dashboard: its name, tiles in order, adding and removing them. */
function Editor({ dashboard, catalog, onDone }: { dashboard: Dashboard | null; catalog: readonly CatalogItem[]; onDone(saved?: Dashboard): void }) {
  const t = mod.useT();
  const api = mod.useModule(reportsContract);
  const [name, setName] = useState(dashboard?.name ?? t("newName"));
  const [tiles, setTiles] = useState<Tile[]>(dashboard?.tiles ?? []);
  const [pick, setPick] = useState(catalog[0] ? `${catalog[0].source}/${catalog[0].key}` : "");
  const [period, setPeriod] = useState<Period>("thisMonth");
  const [chart, setChart] = useState<Tile["chart"]>("number");
  const [problem, setProblem] = useState<string | null>(null);
  const label = (tile: Tile) => catalog.find((m) => m.source === tile.source && m.key === tile.metric)?.label ?? tile.metric;
  const move = (i: number, by: number) => {
    const next = [...tiles];
    const [x] = next.splice(i, 1);
    next.splice(i + by, 0, x!);
    setTiles(next);
  };
  const add = () => {
    const [source, metric] = pick.split("/") as [string, string];
    // What there is now has no series to draw.
    const current = catalog.find((m) => m.source === source && m.key === metric)?.kind === "current";
    setTiles([...tiles, { id: newId(), source, metric, period, chart: current ? "number" : chart }]);
  };
  const save = async () => {
    setProblem(null);
    try {
      const saved = await api.commands.saveDashboard.call({ ...(dashboard && { id: dashboard.id }), name, tiles });
      await api.invalidateAll();
      onDone(saved);
    } catch (error) {
      setProblem(problemText(t, error));
    }
  };
  const remove = async () => {
    if (!dashboard) return onDone();
    await api.commands.removeDashboard.call({ id: dashboard.id });
    await api.invalidateAll();
    onDone();
  };
  return (
    <section className="max-w-2xl space-y-4 rounded-lg border p-4" aria-label={t("edit")}>
      <Field label={t("name")}>
        <Input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
      </Field>
      {tiles.length ? (
        <ol className="divide-y rounded-md border text-sm">
          {tiles.map((tile, i) => (
            <li key={tile.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
              <span className="flex-1">
                {label(tile)}{" "}
                <span className="text-muted-foreground">
                  · {t(`period.${tile.period}`)} · {t(`chart.${tile.chart}`)}
                </span>
              </span>
              <Button size="sm" variant="ghost" disabled={i === 0} aria-label={`${t("earlier")}: ${label(tile)}`} onClick={() => move(i, -1)}>
                ↑
              </Button>
              <Button size="sm" variant="ghost" disabled={i === tiles.length - 1} aria-label={`${t("later")}: ${label(tile)}`} onClick={() => move(i, 1)}>
                ↓
              </Button>
              <Button size="sm" variant="ghost" aria-label={`${t("remove")}: ${label(tile)}`} onClick={() => setTiles(tiles.filter((x) => x.id !== tile.id))}>
                {t("remove")}
              </Button>
            </li>
          ))}
        </ol>
      ) : (
        <p className="text-sm text-muted-foreground">{t("empty")}</p>
      )}
      <fieldset className="flex flex-wrap items-end gap-2">
        <legend className="mb-1 text-sm font-medium">{t("addTile")}</legend>
        <Field label={t("metric")}>
          <select className={selectClass} value={pick} onChange={(e) => setPick(e.target.value)}>
            {catalog.map((m) => (
              <option key={`${m.source}/${m.key}`} value={`${m.source}/${m.key}`}>
                {m.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t("period")}>
          <select className={selectClass} value={period} onChange={(e) => setPeriod(e.target.value as Period)}>
            {PERIODS.map((p) => (
              <option key={p} value={p}>
                {t(`period.${p}`)}
              </option>
            ))}
          </select>
        </Field>
        <SegmentedControl
          aria-label={t("chart")}
          value={chart}
          onValueChange={setChart}
          options={[
            { value: "number", label: t("chart.number") },
            { value: "bars", label: t("chart.bars") },
          ]}
        />
        <Button type="button" variant="secondary" disabled={!pick} onClick={add}>
          {t("addTile")}
        </Button>
      </fieldset>
      {problem && (
        <Alert variant="destructive">
          <AlertDescription>{problem}</AlertDescription>
        </Alert>
      )}
      <div className="flex flex-wrap gap-2">
        <Button disabled={!name.trim()} onClick={() => void save()}>
          {t("save")}
        </Button>
        <Button variant="ghost" onClick={() => onDone()}>
          {t("cancel")}
        </Button>
        {dashboard && (
          <Button variant="ghost" className="ml-auto text-destructive" onClick={() => void remove()}>
            {t("removeDashboard")}
          </Button>
        )}
      </div>
    </section>
  );
}

function DashboardsPage() {
  const t = mod.useT();
  const language = useLanguage();
  const api = mod.useModule(reportsContract);
  const manager = useCan("reports:manage");
  const dashboards = api.queries.dashboards.useQuery({});
  const catalog = api.queries.catalog.useQuery({ language });
  const [chosen, setChosen] = useState<number | null>(null);
  const [editing, setEditing] = useState<"new" | "current" | null>(null);
  const list = dashboards.data ?? [];
  const current = list.find((d) => d.id === chosen) ?? list[0] ?? null;
  return (
    <main className="space-y-6">
      <header className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">{t("title")}</h1>
        {list.length > 1 && (
          <SegmentedControl
            aria-label={t("title")}
            value={String(current?.id)}
            onValueChange={(v) => setChosen(Number(v))}
            options={list.map((d) => ({ value: String(d.id), label: d.name }))}
          />
        )}
        {manager && !editing && (
          <div className="ml-auto flex gap-2">
            {current && (
              <Button size="sm" variant="secondary" onClick={() => setEditing("current")}>
                {t("edit")}
              </Button>
            )}
            <Button size="sm" onClick={() => setEditing("new")}>
              {t("newDashboard")}
            </Button>
          </div>
        )}
      </header>
      {editing && catalog.data && (
        <Editor
          key={editing === "new" ? "new" : current?.id}
          dashboard={editing === "new" ? null : current}
          catalog={catalog.data}
          onDone={(saved) => {
            if (saved) setChosen(saved.id);
            setEditing(null);
          }}
        />
      )}
      {dashboards.isSuccess && !list.length && !editing && (
        <p className="text-sm text-muted-foreground">
          {t("none")} {!manager && t("noneHint")}
        </p>
      )}
      {current && (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {current.tiles.map((tile) => (
            <TileView key={tile.id} tile={tile} info={catalog.data?.find((m) => m.source === tile.source && m.key === tile.metric)} />
          ))}
        </div>
      )}
    </main>
  );
}

/** The reports web module: the dashboards page, a nav entry and `MetricTile`. */
export const reportsWeb = mod.define({
  pages: { dashboards: DashboardsPage },
  components: { MetricTile },
  nav: [{ label: (t) => t("nav"), to: reportsContract.pages.dashboards, order: 20 }],
});
export default reportsWeb;
