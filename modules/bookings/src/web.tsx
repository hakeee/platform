/**
 * The bookings web part: the week calendar by resource, the resources page,
 * and components for other pages. Others show them through the contract:
 *
 * ```tsx
 * <mod.Component of={bookingsContract.components.RecordBookings} about={`client:${id}`} defaultTitle="Private lesson" />
 * <mod.Component of={bookingsContract.components.MyBookings} limit={5} />
 * ```
 */
import { formatDate } from "@hakeee/i18n";
import { useLanguage } from "@hakeee/i18n/react";
import { ModuleRpcError, PersonName, useCan, useMe, usePeople, webModule } from "@hakeee/module-host/web";
import {
  AgendaList,
  Alert,
  AlertDescription,
  Badge,
  Button,
  Checkbox,
  DateNavigator,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  EmptyState,
  Field,
  Input,
  NumberInput,
  startOfWeek,
  SWATCHES,
  SWATCH_FOREGROUND,
  SwatchPicker,
  swatchVar,
  autoSwatch,
  Textarea,
  todayIso,
  addDays,
  WeekGrid,
  type SwatchColor,
  type WeekGridEvent,
} from "@hakeee/ui";
import { useState, type SubmitEvent } from "react";
import { bookingsContract, type Booking, type MyBookingsProps, type OpenHours, type RecordBookingsProps, type Resource } from "./contract.js";
import { bookingsStrings } from "./strings.js";

export { bookingsStrings } from "./strings.js";

const mod = webModule({ contract: bookingsContract, strings: bookingsStrings });
type T = ReturnType<typeof mod.useT>;

const endOf = (b: { time: string; durationMinutes: number }) => {
  const m = Number(b.time.slice(0, 2)) * 60 + Number(b.time.slice(3, 5)) + b.durationMinutes;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};
const colorOf = (r: Resource | undefined) =>
  r ? swatchVar(r.color && (SWATCHES as readonly string[]).includes(r.color) ? (r.color as SwatchColor) : autoSwatch(r.id)) : undefined;

function problemText(t: T, error: unknown): string {
  if (error instanceof ModuleRpcError && error.status === 403) return t("error.forbidden");
  if (error instanceof ModuleRpcError && error.status === 409) return t("error.conflict");
  return t("error.other");
}

function useRefresh() {
  const api = mod.useModule(bookingsContract);
  return () => api.invalidateAll();
}

// --- the calendar -----------------------------------------------------------------------

/** A week of bookings, every resource or one; clicking a free spot books it, a booking opens it. */
function CalendarPage() {
  const t = mod.useT();
  const language = useLanguage();
  const api = mod.useModule(bookingsContract);
  const [week, setWeek] = useState(() => startOfWeek(todayIso()));
  const [resourceId, setResourceId] = useState<number | "all">("all");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const resources = api.queries.resources.useQuery({});
  const days = Array.from({ length: 7 }, (_, i) => addDays(week, i));
  const schedule = api.queries.schedule.useQuery({
    from: days[0]!,
    to: days[6]!,
    ...(resourceId === "all" ? {} : { resourceIds: [resourceId] }),
  });
  const list = resources.data ?? [];
  const byId = new Map(list.map((r) => [r.id, r]));
  const clashed = new Set((schedule.data?.clashes ?? []).map((c) => c.bookingId));
  const events: (WeekGridEvent & { booking: Booking })[] = (schedule.data?.bookings ?? []).map((b) => ({
    id: String(b.id),
    booking: b,
    date: b.date,
    time: b.time,
    durationMinutes: b.durationMinutes,
    title: b.title || t("busy"),
    subtitle: resourceId === "all" ? byId.get(b.resourceId)?.name : b.status === "waitlisted" ? t("status.waitlisted") : undefined,
    tone: b.status === "waitlisted" ? "muted" : undefined,
    warning: clashed.has(b.id),
    ...(b.status === "confirmed" ? { color: colorOf(byId.get(b.resourceId)), colorForeground: SWATCH_FOREGROUND } : {}),
  }));
  const startDraft = (date: string, time: string) =>
    setDraft({ resourceId: resourceId === "all" ? (list[0]?.id ?? 0) : resourceId, date, time, durationMinutes: 60, title: "" });

  return (
    <main className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">{t("title")}</h1>
        <select
          aria-label={t("resource")}
          className="h-9 rounded-md border border-input bg-background px-2 text-sm"
          value={resourceId}
          onChange={(e) => setResourceId(e.target.value === "all" ? "all" : Number(e.target.value))}
        >
          <option value="all">{t("allResources")}</option>
          {list.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </select>
        <DateNavigator
          value={week}
          onChange={setWeek}
          locale={language}
          labels={{ previous: t("week.previous"), next: t("week.next"), current: t("week.current") }}
        />
        <Button className="ml-auto" size="sm" disabled={!list.length} onClick={() => startDraft(todayIso(), "09:00")}>
          {t("book")}
        </Button>
      </div>
      {resources.isSuccess && !list.length ? (
        <EmptyState title={t("noResources")}>{t("noResourcesHint")}</EmptyState>
      ) : (
        <>
          <WeekGrid
            className="hidden md:block"
            days={days}
            events={events}
            locale={language}
            onSelect={(e) => setOpen(e.booking.id)}
            onSlotClick={list.length ? startDraft : undefined}
          />
          <AgendaList
            className="md:hidden"
            days={days}
            events={events}
            locale={language}
            emptyText={t("nothing")}
            todayLabel={t("today")}
            onSelect={(e) => setOpen(e.booking.id)}
          />
        </>
      )}
      <BookDialog draft={draft} resources={list} onClose={() => setDraft(null)} />
      <BookingDialog
        booking={(schedule.data?.bookings ?? []).find((b) => b.id === open) ?? null}
        resources={list}
        clashes={(schedule.data?.clashes ?? []).filter((c) => c.bookingId === open).map((c) => c.personId)}
        onClose={() => setOpen(null)}
      />
    </main>
  );
}

type Draft = { resourceId: number; date: string; time: string; durationMinutes: number; title: string; about?: string };

/** Making a booking: what, where, when, who; weekly if wanted; the free times of that day to pick from. */
function BookDialog({ draft, resources, onClose }: { draft: Draft | null; resources: readonly Resource[]; onClose: () => void }) {
  return (
    <Dialog open={draft !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        {draft && <BookForm key={`${draft.resourceId}-${draft.date}-${draft.time}`} initial={draft} resources={resources} onDone={onClose} />}
      </DialogContent>
    </Dialog>
  );
}

function BookForm({ initial, resources, onDone }: { initial: Draft; resources: readonly Resource[]; onDone: () => void }) {
  const t = mod.useT();
  const language = useLanguage();
  const api = mod.useModule(bookingsContract);
  const refresh = useRefresh();
  const people = usePeople();
  const [form, setForm] = useState(initial);
  const [notes, setNotes] = useState("");
  const [who, setWho] = useState<number[]>([]);
  const [repeat, setRepeat] = useState(false);
  const [until, setUntil] = useState(addDays(initial.date, 7 * 11));
  const [waitlist, setWaitlist] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [result, setResult] = useState<{ made: number; skipped: { date: string; reason: "full" | "closed" | "past" }[] } | null>(null);
  const free = api.queries.free.useQuery(
    { resourceId: form.resourceId, from: form.date, to: form.date, durationMinutes: Math.max(5, form.durationMinutes) },
    { enabled: form.resourceId > 0 && /^\d{4}-\d{2}-\d{2}$/.test(form.date) },
  );
  const times = free.data?.[0]?.times ?? [];

  const submit = async (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    setBusy(true);
    setProblem(null);
    try {
      const out = await api.commands.book.call({
        resourceId: form.resourceId,
        date: form.date,
        time: form.time,
        durationMinutes: form.durationMinutes,
        title: form.title,
        ...(notes ? { notes } : {}),
        ...(form.about ? { about: form.about } : {}),
        ...(who.length ? { people: who } : {}),
        ...(repeat ? { repeat: { everyWeeks: 1, until } } : {}),
        waitlist,
      });
      await refresh();
      if (!out.skipped.length) return onDone();
      setResult({ made: out.bookings.length, skipped: out.skipped });
    } catch (error) {
      setProblem(problemText(t, error));
    } finally {
      setBusy(false);
    }
  };

  if (result)
    return (
      <div className="space-y-3">
        <DialogHeader>
          <DialogTitle>{t("newBooking")}</DialogTitle>
        </DialogHeader>
        {result.made > 0 && <p className="text-sm">{t.plural("made", result.made)}</p>}
        <ul className="space-y-1 text-sm text-muted-foreground">
          {result.skipped.map((s) => (
            <li key={s.date}>{t("skipped", { date: formatDate(s.date, language), reason: t(`reason.${s.reason}`) })}</li>
          ))}
        </ul>
        <DialogFooter>
          <Button onClick={onDone}>{t("cancel")}</Button>
        </DialogFooter>
      </div>
    );

  return (
    <form className="space-y-3" onSubmit={(e) => void submit(e)}>
      <DialogHeader>
        <DialogTitle>{t("newBooking")}</DialogTitle>
        <DialogDescription>{t("newBookingHint")}</DialogDescription>
      </DialogHeader>
      <Field label={t("what")}>
        <Input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} required maxLength={200} />
      </Field>
      <Field label={t("resource")}>
        <select
          className="h-10 rounded-md border border-input bg-background px-2 text-sm"
          value={form.resourceId}
          onChange={(e) => setForm({ ...form, resourceId: Number(e.target.value) })}
        >
          {resources.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </select>
      </Field>
      <div className="grid grid-cols-3 gap-2">
        <Field label={t("date")}>
          <Input type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} required />
        </Field>
        <Field label={t("time")}>
          <Input type="time" value={form.time} onChange={(e) => setForm({ ...form, time: e.target.value })} required />
        </Field>
        <Field label={t("minutes")}>
          <NumberInput value={form.durationMinutes} onValueChange={(v) => setForm({ ...form, durationMinutes: v })} min={5} max={1440} step={15} />
        </Field>
      </div>
      <div className="space-y-1">
        <p className="text-sm font-medium">{t("freeTimes")}</p>
        {times.length ? (
          <div className="flex flex-wrap gap-1" role="list" aria-label={t("freeTimes")}>
            {times.map((time) => (
              <Button
                key={time}
                type="button"
                role="listitem"
                size="sm"
                variant={time === form.time ? "default" : "secondary"}
                className="h-7 px-2 tabular-nums"
                onClick={() => setForm({ ...form, time })}
              >
                {time}
              </Button>
            ))}
          </div>
        ) : (
          free.isSuccess && <p className="text-sm text-muted-foreground">{t("noFreeTimes")}</p>
        )}
      </div>
      {people && people.length > 0 && (
        <fieldset className="space-y-1">
          <legend className="text-sm font-medium">{t("people")}</legend>
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            {people.map((p) => (
              <label key={p.id} className="flex items-center gap-2 text-sm">
                <Checkbox checked={who.includes(p.id)} onCheckedChange={(v) => setWho(v === true ? [...who, p.id] : who.filter((x) => x !== p.id))} />
                {p.name}
              </label>
            ))}
          </div>
        </fieldset>
      )}
      <Field label={t("notes")}>
        <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={5000} />
      </Field>
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={repeat} onCheckedChange={(v) => setRepeat(v === true)} />
          {t("repeat")}
        </label>
        {repeat && (
          <label className="flex items-center gap-2 text-sm">
            {t("until")}
            <Input type="date" className="h-8 w-40" value={until} onChange={(e) => setUntil(e.target.value)} aria-label={t("until")} />
          </label>
        )}
      </div>
      <label className="flex items-center gap-2 text-sm">
        <Checkbox checked={waitlist} onCheckedChange={(v) => setWaitlist(v === true)} />
        {t("waitlist")}
      </label>
      {problem && (
        <Alert variant="destructive">
          <AlertDescription>{problem}</AlertDescription>
        </Alert>
      )}
      <DialogFooter>
        <Button type="submit" disabled={busy || !form.title.trim() || !form.resourceId}>
          {t("book")}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** One booking: its details, editable by who made it, the people on it and managers; cancel it or the rest of its series. */
function BookingDialog({
  booking,
  resources,
  clashes,
  onClose,
}: {
  booking: Booking | null;
  resources: readonly Resource[];
  clashes: readonly number[];
  onClose: () => void;
}) {
  return (
    <Dialog open={booking !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        {booking && <BookingDetails key={booking.id} booking={booking} resources={resources} clashes={clashes} onDone={onClose} />}
      </DialogContent>
    </Dialog>
  );
}

function BookingDetails({
  booking,
  resources,
  clashes,
  onDone,
}: {
  booking: Booking;
  resources: readonly Resource[];
  clashes: readonly number[];
  onDone: () => void;
}) {
  const t = mod.useT();
  const language = useLanguage();
  const api = mod.useModule(bookingsContract);
  const refresh = useRefresh();
  const me = useMe();
  const manager = useCan("bookings:manageAll");
  const may = me === undefined || manager || booking.bookedBy === me || booking.people.includes(me);
  const [form, setForm] = useState({
    title: booking.title,
    date: booking.date,
    time: booking.time,
    durationMinutes: booking.durationMinutes,
    notes: booking.notes,
  });
  const [problem, setProblem] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const resource = resources.find((r) => r.id === booking.resourceId);
  const dirty =
    form.title !== booking.title ||
    form.date !== booking.date ||
    form.time !== booking.time ||
    form.durationMinutes !== booking.durationMinutes ||
    form.notes !== booking.notes;

  const run = async (action: () => Promise<unknown>) => {
    setProblem(null);
    try {
      await action();
      await refresh();
      onDone();
    } catch (error) {
      setProblem(problemText(t, error));
    }
  };

  return (
    <div className="space-y-3">
      <DialogHeader>
        <DialogTitle>{booking.title || t("busy")}</DialogTitle>
        <DialogDescription>
          {resource?.name} · {formatDate(booking.date, language)} {booking.time}–{endOf(booking)}
        </DialogDescription>
      </DialogHeader>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Badge variant={booking.status === "confirmed" ? "default" : "outline"}>{t(`status.${booking.status}`)}</Badge>
        {booking.seriesId !== null && <Badge variant="secondary">{t("series")}</Badge>}
        {booking.bookedBy !== null && (
          <span className="text-muted-foreground">
            {t("bookedBy")} <PersonName id={booking.bookedBy} className="text-foreground" />
          </span>
        )}
      </div>
      {booking.people.length > 0 && (
        <p className="text-sm">
          {t("people")}:{" "}
          {booking.people.map((id, i) => (
            <span key={id}>
              {i > 0 && ", "}
              <PersonName id={id} />
            </span>
          ))}
        </p>
      )}
      {clashes.map((id) => (
        <Alert key={id} variant="warning">
          <AlertDescription>
            <PersonName id={id} />: {t("clash")}
          </AlertDescription>
        </Alert>
      ))}
      {may && booking.status !== "cancelled" && booking.title !== "" ? (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void run(() => api.commands.update.call({ id: booking.id, ...form }));
          }}
        >
          <Field label={t("what")}>
            <Input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} required maxLength={200} />
          </Field>
          <div className="grid grid-cols-3 gap-2">
            <Field label={t("date")}>
              <Input type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} required />
            </Field>
            <Field label={t("time")}>
              <Input type="time" value={form.time} onChange={(e) => setForm({ ...form, time: e.target.value })} required />
            </Field>
            <Field label={t("minutes")}>
              <NumberInput value={form.durationMinutes} onValueChange={(v) => setForm({ ...form, durationMinutes: v })} min={5} max={1440} step={15} />
            </Field>
          </div>
          <Field label={t("notes")}>
            <Textarea rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} maxLength={5000} />
          </Field>
          {problem && (
            <Alert variant="destructive">
              <AlertDescription>{problem}</AlertDescription>
            </Alert>
          )}
          <DialogFooter className="flex-wrap gap-2">
            {confirming ? (
              <>
                <span className="self-center text-sm">{t("confirmCancel")}</span>
                <Button type="button" variant="destructive" onClick={() => void run(() => api.commands.cancel.call({ id: booking.id }))}>
                  {t("cancelBooking")}
                </Button>
                {booking.seriesId !== null && (
                  <Button type="button" variant="destructive" onClick={() => void run(() => api.commands.cancel.call({ id: booking.id, following: true }))}>
                    {t("cancelFollowing")}
                  </Button>
                )}
              </>
            ) : (
              <Button type="button" variant="ghost" onClick={() => setConfirming(true)}>
                {t("cancelBooking")}
              </Button>
            )}
            <Button type="submit" disabled={!dirty || !form.title.trim()}>
              {t("save")}
            </Button>
          </DialogFooter>
        </form>
      ) : (
        booking.notes && <p className="whitespace-pre-wrap text-sm">{booking.notes}</p>
      )}
    </div>
  );
}

// --- resources --------------------------------------------------------------------------

function ResourcesPage() {
  const t = mod.useT();
  const api = mod.useModule(bookingsContract);
  const may = useCan("bookings:manageResources");
  const resources = api.queries.resources.useQuery({ includeArchived: true });
  const [editing, setEditing] = useState<Resource | "new" | null>(null);
  const list = resources.data ?? [];
  return (
    <main className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">{t("resources.title")}</h1>
        {may && (
          <Button className="ml-auto" size="sm" onClick={() => setEditing("new")}>
            {t("resources.add")}
          </Button>
        )}
      </div>
      {!may && <p className="text-sm text-muted-foreground">{t("resources.readOnly")}</p>}
      {resources.isSuccess && !list.length ? (
        <EmptyState title={t("noResources")} />
      ) : (
        <ul className="divide-y rounded-lg border">
          {list.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-3 p-3">
              <span aria-hidden className="size-3 rounded-full" style={{ background: colorOf(r) }} />
              <span className={r.archived ? "font-medium text-muted-foreground line-through" : "font-medium"}>{r.name}</span>
              {r.kind && <Badge variant="secondary">{r.kind}</Badge>}
              <span className="text-sm text-muted-foreground">{t.plural("resources.capacityOf", r.capacity)}</span>
              <span className="text-sm text-muted-foreground">
                {r.open.days.map((d) => t(`weekday.${d}` as "weekday.0")).join(" ")} {r.open.from}–{r.open.to}
              </span>
              {may && (
                <Button className="ml-auto" size="sm" variant="ghost" onClick={() => setEditing(r)}>
                  {t("resources.edit")}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      <Dialog open={editing !== null} onOpenChange={(o) => !o && setEditing(null)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          {editing !== null && (
            <ResourceForm key={editing === "new" ? "new" : editing.id} resource={editing === "new" ? null : editing} onDone={() => setEditing(null)} />
          )}
        </DialogContent>
      </Dialog>
    </main>
  );
}

function ResourceForm({ resource, onDone }: { resource: Resource | null; onDone: () => void }) {
  const t = mod.useT();
  const api = mod.useModule(bookingsContract);
  const refresh = useRefresh();
  const [form, setForm] = useState({
    name: resource?.name ?? "",
    kind: resource?.kind ?? "",
    description: resource?.description ?? "",
    capacity: resource?.capacity ?? 1,
    open: resource?.open ?? ({ from: "08:00", to: "20:00", days: [0, 1, 2, 3, 4] } satisfies OpenHours),
    color: (resource?.color ?? null) as SwatchColor | null,
    archived: resource?.archived ?? false,
  });
  const [problem, setProblem] = useState<string | null>(null);
  const toggleDay = (d: number) =>
    setForm({ ...form, open: { ...form.open, days: form.open.days.includes(d) ? form.open.days.filter((x) => x !== d) : [...form.open.days, d].sort() } });
  const submit = async (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    try {
      await api.commands.saveResource.call({ ...(resource ? { id: resource.id } : {}), ...form });
      await refresh();
      onDone();
    } catch (error) {
      setProblem(problemText(t, error));
    }
  };
  return (
    <form className="space-y-3" onSubmit={(e) => void submit(e)}>
      <DialogHeader>
        <DialogTitle>{resource ? resource.name : t("resources.add")}</DialogTitle>
      </DialogHeader>
      <Field label={t("resources.name")}>
        <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required maxLength={100} />
      </Field>
      <div className="grid grid-cols-2 gap-2">
        <Field label={t("resources.kind")} hint={t("resources.kindHint")}>
          <Input value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })} maxLength={40} />
        </Field>
        <Field label={t("resources.capacity")} hint={t("resources.capacityHint")}>
          <NumberInput value={form.capacity} onValueChange={(v) => setForm({ ...form, capacity: v })} min={1} max={1000} />
        </Field>
      </div>
      <Field label={t("resources.description")}>
        <Textarea rows={2} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} maxLength={2000} />
      </Field>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">{t("resources.open")}</legend>
        <div className="grid grid-cols-2 gap-2">
          <Field label={t("resources.from")}>
            <Input type="time" value={form.open.from} onChange={(e) => setForm({ ...form, open: { ...form.open, from: e.target.value } })} required />
          </Field>
          <Field label={t("resources.to")}>
            <Input type="time" value={form.open.to} onChange={(e) => setForm({ ...form, open: { ...form.open, to: e.target.value } })} required />
          </Field>
        </div>
        <div className="flex flex-wrap gap-3" role="group" aria-label={t("resources.days")}>
          {[0, 1, 2, 3, 4, 5, 6].map((d) => (
            <label key={d} className="flex items-center gap-1 text-sm">
              <Checkbox checked={form.open.days.includes(d)} onCheckedChange={() => toggleDay(d)} />
              {t(`weekday.${d}` as "weekday.0")}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="space-y-1">
        <p className="text-sm font-medium">{t("resources.color")}</p>
        <SwatchPicker value={form.color} onChange={(color) => setForm({ ...form, color })} aria-label={t("resources.color")} />
      </div>
      {resource && (
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={form.archived} onCheckedChange={(v) => setForm({ ...form, archived: v === true })} />
          {t("resources.archived")}
        </label>
      )}
      {problem && (
        <Alert variant="destructive">
          <AlertDescription>{problem}</AlertDescription>
        </Alert>
      )}
      <DialogFooter>
        <Button type="submit" disabled={!form.name.trim() || !form.open.days.length || form.open.from >= form.open.to}>
          {t("save")}
        </Button>
      </DialogFooter>
    </form>
  );
}

// --- components for other pages -----------------------------------------------------------

function BookingRow({ booking, resource }: { booking: Booking; resource: Resource | undefined }) {
  const t = mod.useT();
  const language = useLanguage();
  return (
    <li className="flex flex-wrap items-center gap-2 py-2 text-sm">
      <span aria-hidden className="size-2.5 rounded-full" style={{ background: colorOf(resource) }} />
      <span className="tabular-nums">
        {formatDate(booking.date, language)} {booking.time}–{endOf(booking)}
      </span>
      <span className="font-medium">{booking.title || t("busy")}</span>
      <span className="text-muted-foreground">{resource?.name}</span>
      {booking.status === "waitlisted" && <Badge variant="outline">{t("status.waitlisted")}</Badge>}
    </li>
  );
}

/** Upcoming bookings about one record, and booking one for it. */
export function RecordBookings({ about, defaultTitle, title }: RecordBookingsProps) {
  const t = mod.useT();
  const api = mod.useModule(bookingsContract);
  const resources = api.queries.resources.useQuery({});
  const list = api.queries.about.useQuery({ about });
  const [draft, setDraft] = useState<Draft | null>(null);
  const byId = new Map((resources.data ?? []).map((r) => [r.id, r]));
  const items = list.data ?? [];
  return (
    <section className="space-y-3" aria-label={title ?? t("title")}>
      <div className="flex items-center gap-3">
        <h2 className="text-lg font-semibold">{title ?? t("title")}</h2>
        <Button
          size="sm"
          variant="secondary"
          className="ml-auto"
          disabled={!resources.data?.length}
          onClick={() =>
            setDraft({ resourceId: resources.data![0]!.id, date: todayIso(), time: "09:00", durationMinutes: 60, title: defaultTitle ?? "", about })
          }
        >
          {t("book")}
        </Button>
      </div>
      {list.isSuccess && !items.length ? (
        <p className="text-sm text-muted-foreground">{t("nothing")}</p>
      ) : (
        <ul className="divide-y">
          {items.map((b) => (
            <BookingRow key={b.id} booking={b} resource={byId.get(b.resourceId)} />
          ))}
        </ul>
      )}
      <BookDialog draft={draft} resources={resources.data ?? []} onClose={() => setDraft(null)} />
    </section>
  );
}

/** The caller's upcoming bookings, soonest first. */
export function MyBookings({ limit = 5 }: MyBookingsProps) {
  const t = mod.useT();
  const api = mod.useModule(bookingsContract);
  const resources = api.queries.resources.useQuery({});
  const mine = api.queries.mine.useQuery({ limit });
  const byId = new Map((resources.data ?? []).map((r) => [r.id, r]));
  const items = mine.data ?? [];
  if (mine.isSuccess && !items.length) return <p className="text-sm text-muted-foreground">{t("nothing")}</p>;
  return (
    <ul className="divide-y" aria-label={t("upcoming")}>
      {items.map((b) => (
        <BookingRow key={b.id} booking={b} resource={byId.get(b.resourceId)} />
      ))}
    </ul>
  );
}

/** The bookings web module: the calendar and resources pages, nav entries, `RecordBookings` and `MyBookings`. */
export const bookingsWeb = mod.define({
  pages: { calendar: CalendarPage, resources: ResourcesPage },
  components: { RecordBookings, MyBookings },
  nav: [
    { label: (t) => t("nav"), to: bookingsContract.pages.calendar, order: 30 },
    { label: (t) => t("nav.resources"), to: bookingsContract.pages.resources, order: 31 },
  ],
});
export default bookingsWeb;
