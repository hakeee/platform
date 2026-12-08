/**
 * The time web part: the week page (the caller's time, the timer, and the
 * team's totals with a CSV for `time:manageAll`) and `RecordTime` for a
 * record's page:
 *
 * ```tsx
 * <mod.Component of={timeContract.components.RecordTime} about={`client:${id}`} />
 * ```
 */
import { formatDate } from "@hakeee/i18n";
import { useLanguage } from "@hakeee/i18n/react";
import { ModuleRpcError, PersonName, useCan, webModule } from "@hakeee/module-host/web";
import { addDays, Alert, AlertDescription, Button, Checkbox, DateNavigator, downloadBlob, Input, Label, startOfWeek, StatTile, todayIso } from "@hakeee/ui";
import { useEffect, useId, useState } from "react";
import { timeContract, type Entry, type RecordTimeProps } from "./contract.js";
import { timeStrings } from "./strings.js";

export { timeStrings } from "./strings.js";

const mod = webModule({ contract: timeContract, strings: timeStrings });
type T = ReturnType<typeof mod.useT>;

const problemText = (t: T, error: unknown) => (error instanceof ModuleRpcError && error.status === 403 ? t("error.forbidden") : t("error.other"));

/** Minutes as `1:05`. */
export const formatMinutes = (minutes: number) => `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;

/** `1:30`, `1.5` / `1,5` / `2h` (hours) or `90m` / `90 min` → minutes; null when it isn't a time. */
export function parseDuration(text: string): number | null {
  const s = text.trim().toLowerCase().replace(",", ".");
  let m: RegExpMatchArray | null;
  let minutes: number;
  if ((m = s.match(/^(\d+):([0-5]\d)$/))) minutes = Number(m[1]) * 60 + Number(m[2]);
  else if ((m = s.match(/^(\d+)\s*(m|min)$/))) minutes = Number(m[1]);
  else if ((m = s.match(/^(\d+(?:\.\d+)?)\s*h?$/))) minutes = Math.round(Number(m[1]) * 60);
  else return null;
  return minutes >= 1 && minutes <= 24 * 60 ? minutes : null;
}

function Problem({ text }: { text: string | null }) {
  return text ? (
    <Alert variant="destructive">
      <AlertDescription>{text}</AlertDescription>
    </Alert>
  ) : null;
}

const sum = (entries: readonly Entry[]) => entries.reduce((n, e) => n + e.minutes, 0);

/** The form for logging time: a day, how long, a note, billable. */
function LogForm({ about, defaultDate }: { about?: string; defaultDate?: string }) {
  const t = mod.useT();
  const api = mod.useModule(timeContract);
  const id = useId();
  const [date, setDate] = useState(defaultDate ?? todayIso());
  const [duration, setDuration] = useState("");
  const [note, setNote] = useState("");
  const [billable, setBillable] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => setDate(defaultDate ?? todayIso()), [defaultDate]);
  const submit = async () => {
    const minutes = parseDuration(duration);
    if (minutes === null) return setProblem(t("badDuration"));
    setProblem(null);
    try {
      await api.commands.log.call({ date, minutes, note, billable, ...(about && { about }) });
      await api.invalidateAll();
      setDuration("");
      setNote("");
    } catch (error) {
      setProblem(problemText(t, error));
    }
  };
  return (
    <form
      className="space-y-2"
      aria-label={t("log")}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <div className="flex flex-wrap items-end gap-2">
        <div className="space-y-1">
          <Label htmlFor={`${id}-date`}>{t("date")}</Label>
          <Input id={`${id}-date`} type="date" required value={date} onChange={(e) => setDate(e.target.value)} className="w-40" />
        </div>
        <div className="space-y-1">
          <Label htmlFor={`${id}-duration`}>{t("duration")}</Label>
          <Input
            id={`${id}-duration`}
            required
            value={duration}
            placeholder={t("durationHint")}
            onChange={(e) => setDuration(e.target.value)}
            className="w-32"
          />
        </div>
        <div className="min-w-48 flex-1 space-y-1">
          <Label htmlFor={`${id}-note`}>{t("note")}</Label>
          <Input id={`${id}-note`} value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
        </div>
        <label className="flex items-center gap-2 pb-2 text-sm">
          <Checkbox checked={billable} onCheckedChange={(v) => setBillable(v === true)} />
          {t("billable")}
        </label>
        <Button type="submit">{t("add")}</Button>
      </div>
      <Problem text={problem} />
    </form>
  );
}

/** The running timer, ticking, with Stop; or Start (on `about`, when given). */
function TimerBar({ about }: { about?: string }) {
  const t = mod.useT();
  const api = mod.useModule(timeContract);
  const timer = api.queries.timer.useQuery({});
  const [, tick] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);
  const running = timer.data;
  useEffect(() => {
    if (!running) return;
    const i = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(i);
  }, [running]);
  if (timer.data === undefined) return null;
  const act = async (what: "start" | "stop") => {
    setProblem(null);
    try {
      if (what === "start") await api.commands.start.call(about ? { about } : {});
      else await api.commands.stop.call({});
      await api.invalidateAll();
    } catch (error) {
      setProblem(problemText(t, error));
    }
  };
  const here = running && (about === undefined || running.about === about);
  const seconds = running ? Math.max(0, Math.floor((Date.now() - running.startedAt) / 1000)) : 0;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-3">
        {here ? (
          <>
            <span className="text-sm font-medium" role="timer" aria-label={t("running")}>
              {t("running")}: {formatMinutes(Math.floor(seconds / 60))}:{String(seconds % 60).padStart(2, "0")}
            </span>
            <Button size="sm" variant="secondary" onClick={() => void act("stop")}>
              {t("stop")}
            </Button>
          </>
        ) : (
          <>
            <Button size="sm" variant="secondary" onClick={() => void act("start")}>
              {t("start")}
            </Button>
            {running && <span className="text-sm text-muted-foreground">{t("runningElsewhere")}</span>}
          </>
        )}
      </div>
      <Problem text={problem} />
    </div>
  );
}

function EntryList({ entries, showPerson }: { entries: readonly Entry[]; showPerson?: boolean }) {
  const t = mod.useT();
  const language = useLanguage();
  const api = mod.useModule(timeContract);
  const remove = async (id: number) => {
    await api.commands.remove.call({ id });
    await api.invalidateAll();
  };
  if (!entries.length) return <p className="text-sm text-muted-foreground">{t("nothing")}</p>;
  return (
    <ul className="divide-y rounded-lg border text-sm">
      {entries.map((e) => (
        <li key={e.id} className="flex flex-wrap items-center gap-3 px-3 py-2" aria-label={`${e.date} ${formatMinutes(e.minutes)}`}>
          <span className="w-28 text-muted-foreground">{formatDate(e.date, language)}</span>
          {showPerson && <PersonName id={e.userId} className="w-32" />}
          <span className="w-14 font-medium tabular-nums">{formatMinutes(e.minutes)}</span>
          <span className="min-w-0 flex-1 truncate">{e.note}</span>
          {e.billable && <span className="text-xs text-muted-foreground">{t("billable")}</span>}
          <Button size="sm" variant="ghost" aria-label={`${t("remove")} ${e.date} ${formatMinutes(e.minutes)}`} onClick={() => void remove(e.id)}>
            {t("remove")}
          </Button>
        </li>
      ))}
    </ul>
  );
}

function WeekPage() {
  const t = mod.useT();
  const language = useLanguage();
  const api = mod.useModule(timeContract);
  const manager = useCan("time:manageAll");
  const [start, setStart] = useState(() => startOfWeek(todayIso()));
  const range = { from: start, to: addDays(start, 6) };
  const entries = api.queries.entries.useQuery(range);
  const list = entries.data ?? [];
  const today = todayIso();
  const inWeek = today >= range.from && today <= range.to;
  return (
    <main className="space-y-6">
      <header className="flex flex-wrap items-center gap-4">
        <h1 className="text-2xl font-semibold">{t("title")}</h1>
        <DateNavigator value={start} onChange={setStart} locale={language} labels={{ previous: t("previous"), next: t("next"), current: t("week") }} />
      </header>
      <TimerBar />
      <div className="grid max-w-md grid-cols-2 gap-3">
        <StatTile label={t("total")} value={formatMinutes(sum(list))} />
        <StatTile label={t("billable")} value={formatMinutes(sum(list.filter((e) => e.billable)))} />
      </div>
      <LogForm defaultDate={inWeek ? today : range.from} />
      <EntryList entries={list} />
      {manager && <TeamReport from={range.from} to={range.to} />}
    </main>
  );
}

/** Everyone's totals for the period, and the CSV. */
function TeamReport({ from, to }: { from: string; to: string }) {
  const t = mod.useT();
  const api = mod.useModule(timeContract);
  const report = api.queries.report.useQuery({ from, to, by: "person" });
  const download = async () => {
    const { filename, text } = await api.queries.csv.fetch({ from, to });
    downloadBlob(new Blob([text], { type: "text/csv;charset=utf-8" }), filename);
  };
  return (
    <section className="space-y-3" aria-label={t("team")}>
      <div className="flex items-center gap-3">
        <h2 className="text-lg font-semibold">{t("team")}</h2>
        <Button size="sm" variant="secondary" className="ml-auto" onClick={() => void download()}>
          {t("csv")}
        </Button>
      </div>
      {!report.data?.length ? (
        <p className="text-sm text-muted-foreground">{t("nothing")}</p>
      ) : (
        <table className="w-full max-w-xl text-sm">
          <thead className="text-left text-muted-foreground">
            <tr>
              <th className="py-1 font-normal">{t("person")}</th>
              <th className="py-1 text-right font-normal">{t("total")}</th>
              <th className="py-1 text-right font-normal">{t("billable")}</th>
              <th className="py-1 text-right font-normal">{t("entries")}</th>
            </tr>
          </thead>
          <tbody>
            {report.data.map((r) => (
              <tr key={r.key} className="border-t">
                <td className="py-1">
                  <PersonName id={Number(r.key)} />
                </td>
                <td className="py-1 text-right tabular-nums">{formatMinutes(r.minutes)}</td>
                <td className="py-1 text-right tabular-nums">{formatMinutes(r.billable)}</td>
                <td className="py-1 text-right tabular-nums">{r.entries}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

/** Time on a record: its total, everyone's entries, logging and the timer. */
export function RecordTime({ about, title }: RecordTimeProps) {
  const t = mod.useT();
  const api = mod.useModule(timeContract);
  // A record's time over the last year.
  const today = todayIso();
  const entries = api.queries.entries.useQuery({ from: addDays(today, -365), to: addDays(today, 1), about });
  const list = [...(entries.data ?? [])].reverse();
  return (
    <section className="space-y-3" aria-label={title ?? t("time")}>
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-lg font-semibold">{title ?? t("time")}</h2>
        <span className="text-sm text-muted-foreground" aria-label={t("total")}>
          {t("total")} {formatMinutes(sum(list))} · {t("billable")} {formatMinutes(sum(list.filter((e) => e.billable)))}
        </span>
      </div>
      <TimerBar about={about} />
      <LogForm about={about} />
      <EntryList entries={list} showPerson />
    </section>
  );
}

/** The time web module: the week page, a nav entry and `RecordTime`. */
export const timeWeb = mod.define({
  pages: { week: WeekPage },
  components: { RecordTime },
  nav: [{ label: (t) => t("nav"), to: timeContract.pages.week, order: 35 }],
});
export default timeWeb;
