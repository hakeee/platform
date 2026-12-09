/**
 * The tasks web part: the projects page, a kanban board per project with task
 * details, and `MyTasks` for an app's home page. Install `tasksWeb` with the
 * app's web modules; others show `MyTasks` through the contract:
 *
 * ```tsx
 * <mod.Component of={tasksContract.components.MyTasks} limit={5} />
 * ```
 */
import { formatDate, formatDateTime } from "@hakeee/i18n";
import { useLanguage } from "@hakeee/i18n/react";
import { Link, ModuleRpcError, PersonName, useCan, useMe, useNavigate, usePeople, usePersonName, webModule, type PageProps } from "@hakeee/module-host/web";
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  Input,
  SegmentedControl,
  Sheet,
  Timeline,
  TimelineLegendItem,
  type TimelineBar,
  type TimelineChange,
  type TimelineRow,
  autoSwatch,
  swatchVar,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  Textarea,
} from "@hakeee/ui";
import { useState, type DragEvent, type ReactNode, type SubmitEvent } from "react";
import { DEFAULT_COLUMNS, tasksContract, type MyTasksProps, type Project, type Task } from "./contract.js";
import { tasksStrings } from "./strings.js";

export { tasksStrings } from "./strings.js";

const mod = webModule({ contract: tasksContract, strings: tasksStrings });
type T = ReturnType<typeof mod.useT>;
type Priority = Task["priority"];
const PRIORITIES: readonly Priority[] = ["low", "normal", "high", "urgent"];

/** Today as `YYYY-MM-DD` in the browser's time zone, for "overdue". */
const today = () => new Date().toLocaleDateString("sv-SE");
const isOverdue = (task: Pick<Task, "dueDate" | "completedAt">) => task.completedAt === null && task.dueDate !== null && task.dueDate < today();

type Column = Project["columns"][number];
/**
 * A column's name in the user's language while it's still one of the default
 * columns' stored names (projects made by the API or an import get those in
 * English); renamed columns are the team's own words.
 */
function columnName(t: T, column: Column): string {
  const standard = DEFAULT_COLUMNS.find((c) => c.id === column.id);
  return standard && standard.name === column.name ? t(`column.${standard.id}`) : column.name;
}

function problemText(t: T, error: unknown): string {
  if (error instanceof ModuleRpcError) {
    if (error.status === 403) return t("error.forbidden");
    if (error.status === 404) return t("error.notFound");
    if (error.status === 409) return t("error.conflict");
    if (error.status === 400 && /start date/.test(error.message)) return t("error.dates");
    if (error.status === 400 && /each other/.test(error.message)) return t("deps.loop");
  }
  return t("error.other");
}

/** Runs a command, refreshes the module's queries and keeps the last refusal to show. */
function useRunner() {
  const t = mod.useT();
  const tasks = mod.useModule(tasksContract);
  const [problem, setProblem] = useState<string | null>(null);
  const run = async (action: () => Promise<unknown>): Promise<boolean> => {
    setProblem(null);
    try {
      await action();
      return true;
    } catch (error) {
      setProblem(problemText(t, error));
      return false;
    } finally {
      await Promise.all([
        tasks.queries.board.invalidate(),
        tasks.queries.projects.invalidate(),
        tasks.queries.mine.invalidate(),
        tasks.queries.comments.invalidate(),
      ]);
    }
  };
  return { run, problem };
}
type Run = ReturnType<typeof useRunner>["run"];

function Problem({ children }: { children: ReactNode }) {
  return children ? (
    <Alert variant="destructive">
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  ) : null;
}

/** A one-line form: text input and a button. Clears itself after a successful submit. */
function QuickAdd({
  label,
  button,
  onAdd,
  size = "sm",
}: {
  label: string;
  button: string;
  onAdd: (text: string) => Promise<boolean>;
  size?: "sm" | "default";
}) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    if (!text.trim() || busy) return;
    setBusy(true);
    if (await onAdd(text.trim())) setText("");
    setBusy(false);
  };
  return (
    <form className="flex gap-2" onSubmit={(e) => void submit(e)}>
      <Input aria-label={label} placeholder={label} value={text} onChange={(e) => setText(e.target.value)} className={size === "sm" ? "h-9" : undefined} />
      <Button type="submit" size={size} variant="secondary" disabled={busy || !text.trim()}>
        {button}
      </Button>
    </form>
  );
}

// --- projects ------------------------------------------------------------------------

function ProjectsPage() {
  const t = mod.useT();
  const language = useLanguage();
  const tasks = mod.useModule(tasksContract);
  const [includeArchived, setIncludeArchived] = useState(false);
  const projects = tasks.queries.projects.useQuery({ includeArchived });
  const { run, problem } = useRunner();
  const columns = (["todo", "doing", "done"] as const).map((id) => ({ id, name: t(`column.${id}`) }));
  const [view, setView] = useStored<"list" | "timeline">("tasks.projects.view", "list", ["list", "timeline"]);

  return (
    <main className="space-y-6">
      <h1 className="text-2xl font-semibold">{t("projects")}</h1>
      <QuickAdd
        label={t("projectName")}
        button={t("newProject")}
        size="default"
        onAdd={(name) => run(() => tasks.commands.saveProject.call({ name, columns }))}
      />
      <Problem>{problem}</Problem>
      <label className="flex items-center gap-2 text-sm">
        <Checkbox aria-label={t("showArchived")} checked={includeArchived} onCheckedChange={(v) => setIncludeArchived(v === true)} />
        {t("showArchived")}
      </label>
      <SegmentedControl
        aria-label={t("view.label")}
        value={view}
        onValueChange={setView}
        options={[
          { value: "list", label: t("view.list") },
          { value: "timeline", label: t("view.timeline") },
        ]}
      />
      {projects.isPending ? (
        <p className="text-sm text-muted-foreground">{t("loading")}</p>
      ) : projects.isError ? (
        <Problem>{problemText(t, projects.error)}</Problem>
      ) : projects.data.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("noProjects")}</p>
      ) : view === "timeline" ? (
        <ProjectTimeline projects={projects.data} run={run} />
      ) : (
        <ul className="divide-y rounded-lg border">
          {projects.data.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 p-3" data-project={p.id}>
              <Link to={tasksContract.pages.board} params={{ projectId: p.id }} className="font-medium hover:underline">
                {p.name}
              </Link>
              {p.archived && <Badge variant="outline">{t("archived")}</Badge>}
              <span className="text-sm text-muted-foreground">{t.plural("open", p.open)}</span>
              {p.overdue > 0 && <span className="text-sm text-destructive">{t.plural("overdue", p.overdue)}</span>}
              {p.dueDate && <span className="text-sm text-muted-foreground">{t("due", { date: formatDate(p.dueDate, language) })}</span>}
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}

/**
 * Projects over the weeks, from start to due date; a bar opens the board.
 * Owners (and managers) drag their projects to new dates, or across an
 * undated project's row to give it some.
 */
function ProjectTimeline({ projects, run }: { projects: readonly Project[]; run: Run }) {
  const t = mod.useT();
  const language = useLanguage();
  const me = useMe();
  const manager = useCan("tasks:manageAll");
  const api = mod.useModule(tasksContract);
  const navigate = useNavigate();
  const mayChange = (p: Project) => manager || (me !== undefined && p.ownerId === me);
  const rows: TimelineRow[] = projects.map((p) => {
    const dated = !!(p.startDate || p.dueDate);
    return {
      id: p.id,
      label: (
        <Link to={tasksContract.pages.board} params={{ projectId: p.id }} className="hover:underline">
          {p.name}
        </Link>
      ),
      detail: dated ? t.plural("open", p.open) : t("timeline.noDates"),
      locked: dated || !mayChange(p),
      bars: dated
        ? [
            {
              id: p.id,
              start: p.startDate ?? p.dueDate!,
              end: p.dueDate ?? p.startDate!,
              text: p.name,
              color: swatchVar(autoSwatch(p.id)),
              muted: p.archived,
              editable: mayChange(p),
              ...(p.overdue > 0 ? { tag: t.plural("overdue", p.overdue), tagTone: "destructive" as const } : {}),
              onClick: () => navigate(tasksContract.pages.board, { projectId: p.id }),
            },
          ]
        : [],
    };
  });
  const save = (p: Project, range: { start: string; end: string }) =>
    run(() => api.commands.saveProject.call({ id: p.id, name: p.name, startDate: range.start, dueDate: range.end }));
  return (
    <Timeline
      locale={language}
      rows={rows}
      labels={{ earlier: t("timeline.earlier"), later: t("timeline.later"), today: t("timeline.today") }}
      onBarChange={(bar, to) =>
        save(
          projects.find((p) => p.id === bar.id)!,
          to,
        )
      }
      onCreate={(id, range) =>
        void save(
          projects.find((p) => p.id === id)!,
          range,
        )
      }
      legend={<span>{t("projects.legend")}</span>}
    />
  );
}

// --- timeline -----------------------------------------------------------------------

type Grouping = "person" | "status" | "task";
type Scale = "day" | "week";

/** A choice remembered in the browser (per device), falling back to `initial`. */
function useStored<V extends string>(key: string, initial: V, allowed: readonly V[]): [V, (value: V) => void] {
  const [value, setValue] = useState<V>(() => {
    try {
      const stored = (typeof window === "undefined" ? undefined : window.localStorage)?.getItem(key) as V | null;
      return stored && allowed.includes(stored) ? stored : initial;
    } catch {
      return initial;
    }
  });
  const set = (next: V) => {
    setValue(next);
    try {
      (typeof window === "undefined" ? undefined : window.localStorage)?.setItem(key, next);
    } catch {
      // Private mode: remembered for this page only.
    }
  };
  return [value, set];
}

/** Whether the user may change a task (the server checks again): its creator, assignees, the project's owner or a manager. */
function useMayChange(project: Project) {
  const me = useMe();
  const manager = useCan("tasks:manageAll");
  return {
    project: manager || (me !== undefined && project.ownerId === me),
    task: (task: Task) => manager || (me !== undefined && (project.ownerId === me || task.createdBy === me || task.assigneeIds.includes(me))),
  };
}

type NewTask = { start: string; end: string; column?: string; assigneeId?: number };

/**
 * The project's tasks over time, from each task's start to its due date, a
 * row per person, per column or per task (a Gantt chart). Like a calendar,
 * bars are dragged to new dates, resized by their ends and dropped on another
 * person or column; dragging across empty space adds a task there. Tasks
 * without a due date are counted (or, per task, planned by dragging on their row).
 */
function TaskTimeline({ project, tasks, onOpen, run }: { project: Project; tasks: readonly Task[]; onOpen: (id: number) => void; run: Run }) {
  const t = mod.useT();
  const language = useLanguage();
  const people = usePeople();
  const me = useMe();
  const api = mod.useModule(tasksContract);
  const may = useMayChange(project);
  const [group, setGroup] = useStored<Grouping>("tasks.timeline.group", "person", ["person", "status", "task"]);
  const [scale, setScale] = useStored<Scale>("tasks.timeline.scale", "day", ["day", "week"]);
  const [creating, setCreating] = useState<NewTask | null>(null);

  const nameOf = (id: number) => people?.find((p) => p.id === id)?.name ?? `#${id}`;
  const colorOf = (task: Task) => (task.assigneeIds[0] === undefined ? null : swatchVar(autoSwatch(task.assigneeIds[0])));
  const dated = tasks.filter((task) => task.dueDate !== null);
  const byBar = new Map<TimelineBar["id"], Task>();
  const bar = (task: Task, color: string | null, id: string = `${task.id}`): TimelineBar => {
    byBar.set(id, task);
    return {
      id,
      start: task.startDate,
      end: task.dueDate!,
      text: task.title,
      color,
      muted: task.completedAt !== null,
      editable: may.task(task),
      ...(isOverdue(task) ? { tag: t("timeline.overdue"), tagTone: "destructive" as const } : {}),
      title: `${task.title} · ${formatDate(task.startDate, language, "short")} – ${formatDate(task.dueDate!, language, "short")}`,
      onClick: () => onOpen(task.id),
    };
  };

  const projectRow: TimelineRow[] =
    project.startDate || project.dueDate
      ? [
          {
            id: "project",
            label: t("timeline.project"),
            locked: true,
            bars: [
              {
                id: "project",
                start: project.startDate ?? project.dueDate!,
                end: project.dueDate ?? project.startDate!,
                text: project.name,
                color: "var(--muted-foreground)",
                editable: may.project,
              },
            ],
          },
        ]
      : [];

  const grouped = (): TimelineRow[] => {
    if (group === "status")
      return project.columns.map((column) => ({
        id: `column:${column.id}`,
        label: columnName(t, column),
        bars: dated.filter((task) => task.column === column.id).map((task) => bar(task, colorOf(task))),
      }));
    if (group === "task") {
      // Each task on its own row, subtasks under their parent; undated ones get their dates by dragging on the row.
      const top = tasks.filter((task) => task.parentId === null || !tasks.some((p) => p.id === task.parentId));
      const ordered = top.flatMap((task) => [task, ...tasks.filter((sub) => sub.parentId === task.id)]);
      return [
        ...ordered.map((task) => ({
          id: task.id,
          label: (
            <button
              type="button"
              className={`truncate bg-transparent p-0 text-left hover:underline ${task.parentId === null ? "" : "pl-3 font-normal"}`}
              onClick={() => onOpen(task.id)}
            >
              {task.parentId === null ? task.title : `↳ ${task.title}`}
            </button>
          ),
          detail:
            task.dueDate === null
              ? t("timeline.noDates")
              : columnName(t, project.columns.find((c) => c.id === task.column) ?? { id: task.column, name: task.column }),
          locked: task.dueDate !== null || !may.task(task),
          bars: task.dueDate === null ? [] : [bar(task, colorOf(task))],
        })),
        { id: "new", label: <span className="text-muted-foreground">{t("timeline.newRow")}</span>, bars: [] },
      ];
    }
    // Everyone with tasks in the project, and you, so there's a row to draw each one's new tasks on.
    const assignees = [...new Set([...tasks.flatMap((task) => task.assigneeIds), ...(me === undefined ? [] : [me])])].sort((a, b) =>
      nameOf(a).localeCompare(nameOf(b)),
    );
    const nobody = dated.filter((task) => task.assigneeIds.length === 0);
    return [
      ...assignees.map((id) => ({
        id: `person:${id}`,
        label: <PersonName id={id} you={t("you")} />,
        bars: dated.filter((task) => task.assigneeIds.includes(id)).map((task) => bar(task, swatchVar(autoSwatch(id)), `${task.id}-${id}`)),
      })),
      { id: "nobody", label: t("timeline.nobody"), bars: nobody.map((task) => bar(task, null)) },
    ];
  };
  const rows = [...projectRow, ...grouped()];
  const undated = group === "task" ? 0 : tasks.length - dated.length;
  // Arrows from what a task waits for to the task, between each one's first bar.
  const firstBar = new Map<number, TimelineBar["id"]>();
  for (const row of rows)
    for (const b of row.bars) if (byBar.has(String(b.id)) && !firstBar.has(byBar.get(String(b.id))!.id)) firstBar.set(byBar.get(String(b.id))!.id, b.id);
  const links = tasks.flatMap((task) =>
    task.blockedBy.flatMap((from) => (firstBar.has(from) && firstBar.has(task.id) ? [{ from: firstBar.get(from)!, to: firstBar.get(task.id)! }] : [])),
  );

  const personOf = (rowId: TimelineRow["id"]) => (typeof rowId === "string" && rowId.startsWith("person:") ? Number(rowId.slice(7)) : undefined);
  const columnOf = (rowId: TimelineRow["id"]) => (typeof rowId === "string" && rowId.startsWith("column:") ? rowId.slice(7) : undefined);

  const change = (moved: TimelineBar, to: TimelineChange, from: TimelineRow["id"]) => {
    if (moved.id === "project") return run(() => api.commands.saveProject.call({ id: project.id, name: project.name, startDate: to.start, dueDate: to.end }));
    const task = byBar.get(moved.id);
    if (!task) return;
    const dates = to.start !== task.startDate || to.end !== task.dueDate ? { startDate: to.start, dueDate: to.end } : {};
    return run(async () => {
      if (to.rowId !== from && group === "person") {
        // From one person to another: the task changes hands; to "nobody" it loses this person.
        const leaving = personOf(from);
        const joining = personOf(to.rowId);
        const kept = task.assigneeIds.filter((id) => id !== leaving);
        await api.commands.updateTask.call({ id: task.id, ...dates, assigneeIds: joining === undefined || kept.includes(joining) ? kept : [...kept, joining] });
        return;
      }
      if (Object.keys(dates).length) await api.commands.updateTask.call({ id: task.id, ...dates });
      const column = columnOf(to.rowId);
      if (to.rowId !== from && column) await api.commands.moveTask.call({ id: task.id, column, position: Number.MAX_SAFE_INTEGER });
    });
  };
  const create = (rowId: TimelineRow["id"], range: { start: string; end: string }) => {
    if (typeof rowId === "number") {
      // An undated task's row: these are its dates.
      void run(() => api.commands.updateTask.call({ id: rowId, startDate: range.start, dueDate: range.end }));
      return;
    }
    if (rowId === "project") return;
    setCreating({ ...range, column: columnOf(rowId), assigneeId: personOf(rowId) });
  };

  return (
    <div className="space-y-2">
      <Timeline
        unit={scale}
        locale={language}
        rows={rows}
        labels={{ earlier: t("timeline.earlier"), later: t("timeline.later"), today: t("timeline.today") }}
        onBarChange={change}
        onCreate={create}
        rowChange={group !== "task"}
        links={links}
        actions={
          <div className="ml-auto flex flex-wrap gap-2">
            <SegmentedControl
              aria-label={t("timeline.group")}
              value={group}
              onValueChange={setGroup}
              options={[
                { value: "person", label: t("group.person") },
                { value: "status", label: t("group.status") },
                { value: "task", label: t("group.task") },
              ]}
            />
            <SegmentedControl
              aria-label={t("scale.label")}
              value={scale}
              onValueChange={setScale}
              options={[
                { value: "day", label: t("scale.day") },
                { value: "week", label: t("scale.week") },
              ]}
            />
          </div>
        }
        legend={
          <>
            <TimelineLegendItem
              sample={group === "person" ? swatchVar(autoSwatch(tasks.find((x) => x.assigneeIds.length)?.assigneeIds[0] ?? 0)) : "var(--primary)"}
            >
              {t("timeline.legend")}
            </TimelineLegendItem>
            <span>{t("timeline.editHint")}</span>
          </>
        }
      />
      {undated > 0 && <p className="text-xs text-muted-foreground">{t.plural("timeline.undated", undated)}</p>}
      <NewTaskDialog project={project} draft={creating} onClose={() => setCreating(null)} run={run} />
    </div>
  );
}

/** A task drawn on the timeline: its title, with dates, person and column from where it was drawn. */
function NewTaskDialog({ project, draft, onClose, run }: { project: Project; draft: NewTask | null; onClose: () => void; run: Run }) {
  const t = mod.useT();
  const api = mod.useModule(tasksContract);
  const [title, setTitle] = useState("");
  const [dates, setDates] = useState({ start: "", end: "" });
  const [seen, setSeen] = useState<NewTask | null>(null);
  if (draft !== seen) {
    setSeen(draft);
    if (draft) {
      setTitle("");
      setDates({ start: draft.start, end: draft.end });
    }
  }
  const column = project.columns.find((c) => c.id === draft?.column) ?? project.columns[0]!;
  const backwards = !!dates.start && !!dates.end && dates.start > dates.end;
  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    if (!draft || !title.trim() || backwards) return;
    const ok = await run(() =>
      api.commands.createTask.call({
        projectId: project.id,
        title: title.trim(),
        column: column.id,
        startDate: dates.start || undefined,
        dueDate: dates.end || null,
        ...(draft.assigneeId === undefined ? {} : { assigneeIds: [draft.assigneeId] }),
      }),
    );
    if (ok) onClose();
  };
  return (
    <Dialog open={draft !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("newTask")}</DialogTitle>
          <DialogDescription>
            {t("newTaskIn", { column: columnName(t, column) })}
            {draft?.assigneeId !== undefined && (
              <>
                {" · "}
                <PersonName id={draft.assigneeId} you={t("you")} />
              </>
            )}
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-3" onSubmit={(e) => void submit(e)}>
          <Field label={t("title")}>
            <Input value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={200} autoFocus />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t("startDate")}>
              <Input type="date" value={dates.start} onChange={(e) => setDates({ ...dates, start: e.target.value })} />
            </Field>
            <Field label={t("dueDate")} error={backwards ? t("error.dates") : undefined}>
              <Input type="date" value={dates.end} onChange={(e) => setDates({ ...dates, end: e.target.value })} />
            </Field>
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              {t("cancel")}
            </Button>
            <Button type="submit" disabled={!title.trim() || backwards}>
              {t("create")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// --- board ---------------------------------------------------------------------------

function BoardPage({ params }: PageProps<typeof tasksContract.pages.board>) {
  const t = mod.useT();
  const tasks = mod.useModule(tasksContract);
  const board = tasks.queries.board.useQuery({ projectId: params.projectId });
  const { run, problem } = useRunner();
  const [openTask, setOpenTask] = useState<number | null>(null);
  const [view, setView] = useStored<"board" | "timeline">("tasks.view", "board", ["board", "timeline"]);
  const [editingColumns, setEditingColumns] = useState(false);
  const may = useMayChange(board.data?.project ?? ({ ownerId: null } as unknown as Project));

  if (board.isPending) return <p className="text-sm text-muted-foreground">{t("loading")}</p>;
  if (board.isError) return <Problem>{problemText(t, board.error)}</Problem>;
  const { project } = board.data;
  const top = board.data.tasks.filter((task) => task.parentId === null);
  const selected = board.data.tasks.find((task) => task.id === openTask);

  return (
    <main className="space-y-4">
      <Link to={tasksContract.pages.projects} className="text-sm text-muted-foreground hover:underline">
        ← {t("allProjects")}
      </Link>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h1 className="text-2xl font-semibold">{project.name}</h1>
          {project.archived && <Badge variant="outline">{t("archived")}</Badge>}
        </div>
        <div className="flex gap-2">
          {may.project && (
            <Button variant="ghost" size="sm" onClick={() => setEditingColumns(true)}>
              {t("columns.edit")}
            </Button>
          )}
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void run(() => tasks.commands.saveProject.call({ id: project.id, name: project.name, archived: !project.archived }))}
          >
            {project.archived ? t("restore") : t("archive")}
          </Button>
        </div>
      </header>
      {editingColumns && (
        <ColumnsDialog
          project={project}
          counts={Object.fromEntries(project.columns.map((c) => [c.id, board.data.tasks.filter((task) => task.column === c.id).length]))}
          run={run}
          onClose={() => setEditingColumns(false)}
        />
      )}
      {project.description && <p className="whitespace-pre-wrap text-sm text-muted-foreground">{project.description}</p>}
      <Problem>{problem}</Problem>
      <SegmentedControl
        aria-label={t("view.label")}
        value={view}
        onValueChange={setView}
        options={[
          { value: "board", label: t("view.board") },
          { value: "timeline", label: t("view.timeline") },
        ]}
      />

      {view === "timeline" ? (
        <TaskTimeline project={project} tasks={board.data.tasks} onOpen={setOpenTask} run={run} />
      ) : (
        <div className="flex gap-4 overflow-x-auto pb-2">
          {project.columns.map((column, index) => (
            <BoardColumn
              key={column.id}
              project={project}
              index={index}
              tasks={top.filter((task) => task.column === column.id)}
              all={board.data.tasks}
              run={run}
              onOpen={setOpenTask}
            />
          ))}
        </div>
      )}

      <Sheet open={selected !== undefined} onOpenChange={(open) => !open && setOpenTask(null)}>
        {selected && (
          <TaskDetails
            key={selected.id}
            task={selected}
            project={project}
            subtasks={board.data.tasks.filter((task) => task.parentId === selected.id)}
            all={board.data.tasks}
            onRemoved={() => setOpenTask(null)}
          />
        )}
      </Sheet>
    </main>
  );
}

/** A short id for a new column, from its name, not clashing with the others. */
function columnId(name: string, taken: readonly string[]): string {
  const base =
    name
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 24) || "column";
  let id = base;
  for (let n = 2; taken.includes(id); n++) id = `${base}-${n}`;
  return id;
}

/** Renaming, reordering, adding and removing the board's columns (2 to 12; ones holding tasks stay). */
function ColumnsDialog({ project, counts, run, onClose }: { project: Project; counts: Record<string, number>; run: Run; onClose: () => void }) {
  const t = mod.useT();
  const tasks = mod.useModule(tasksContract);
  const [columns, setColumns] = useState<Column[]>(() => project.columns.map((c) => ({ ...c, name: columnName(t, c) })));
  const move = (i: number, by: number) => {
    const next = [...columns];
    const [c] = next.splice(i, 1);
    next.splice(i + by, 0, c!);
    setColumns(next);
  };
  const valid = columns.length >= 2 && columns.every((c) => c.name.trim());
  const save = async () => {
    // Names left as the default columns' translations are stored as before, so they stay translated.
    // New columns get their ids from their names now.
    const taken = columns.filter((c) => !c.id.startsWith("new:")).map((c) => c.id);
    const stored = columns.map((c) => {
      const before = project.columns.find((x) => x.id === c.id);
      if (before) return columnName(t, before) === c.name ? before : { id: c.id, name: c.name.trim() };
      const id = columnId(c.name, taken);
      taken.push(id);
      return { id, name: c.name.trim() };
    });
    if (await run(() => tasks.commands.saveProject.call({ id: project.id, name: project.name, columns: stored }))) onClose();
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("columns.title")}</DialogTitle>
          <DialogDescription>{t("columns.hint")}</DialogDescription>
        </DialogHeader>
        <ol className="space-y-2">
          {columns.map((c, i) => (
            <li key={c.id} className="flex items-center gap-1">
              <Input
                aria-label={t("columns.name", { n: i + 1 })}
                value={c.name}
                maxLength={60}
                onChange={(e) => setColumns(columns.map((x) => (x.id === c.id ? { ...x, name: e.target.value } : x)))}
              />
              <Button size="sm" variant="ghost" disabled={i === 0} aria-label={t("columns.up", { name: c.name })} onClick={() => move(i, -1)}>
                ←
              </Button>
              <Button size="sm" variant="ghost" disabled={i === columns.length - 1} aria-label={t("columns.down", { name: c.name })} onClick={() => move(i, 1)}>
                →
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={(counts[c.id] ?? 0) > 0 || columns.length <= 2}
                aria-label={t("columns.remove", { name: c.name })}
                onClick={() => setColumns(columns.filter((x) => x.id !== c.id))}
              >
                ✕
              </Button>
            </li>
          ))}
        </ol>
        <Button
          variant="secondary"
          size="sm"
          disabled={columns.length >= 12}
          onClick={() => {
            const name = t("columns.newName");
            // A new column goes before the last one, which means done.
            const next = [...columns];
            next.splice(Math.max(1, columns.length - 1), 0, { id: `new:${Date.now()}:${columns.length}`, name });
            setColumns(next);
          }}
        >
          {t("columns.add")}
        </Button>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            {t("cancel")}
          </Button>
          <Button disabled={!valid} onClick={() => void save()}>
            {t("save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function BoardColumn({
  project,
  index,
  tasks: cards,
  all,
  run,
  onOpen,
}: {
  project: Project;
  index: number;
  tasks: Task[];
  /** Every task of the board, for what cards wait for. */
  all: readonly Task[];
  run: Run;
  onOpen: (id: number) => void;
}) {
  const t = mod.useT();
  const tasks = mod.useModule(tasksContract);
  const column = project.columns[index]!;
  const name = columnName(t, column);
  const [over, setOver] = useState(false);
  const move = (id: number, to: string, position: number) => run(() => tasks.commands.moveTask.call({ id, column: to, position }));

  const drop = (event: DragEvent) => {
    event.preventDefault();
    setOver(false);
    const id = Number(event.dataTransfer.getData("text/x-task"));
    if (id) void move(id, column.id, cards.filter((c) => c.id !== id).length);
  };

  return (
    <section
      aria-label={name}
      data-column={column.id}
      className={`flex w-72 shrink-0 flex-col gap-2 rounded-lg bg-muted/50 p-2 ${over ? "ring-2 ring-ring" : ""}`}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={drop}
    >
      <h2 className="flex items-baseline justify-between px-1 text-sm font-semibold">
        {name}
        <span className="font-normal text-muted-foreground">{t.plural("tasksInColumn", cards.length)}</span>
      </h2>
      <ul className="flex flex-col gap-2">
        {cards.map((task) => (
          <TaskCard
            key={task.id}
            task={task}
            waitingFor={all.filter((x) => task.blockedBy.includes(x.id) && x.completedAt === null).map((x) => x.title)}
            left={project.columns[index - 1]}
            right={project.columns[index + 1]}
            onMove={(to) => void move(task.id, to, Number.MAX_SAFE_INTEGER)}
            onOpen={() => onOpen(task.id)}
          />
        ))}
      </ul>
      <QuickAdd
        label={t("newTaskIn", { column: name })}
        button={t("addTask")}
        onAdd={(title) => run(() => tasks.commands.createTask.call({ projectId: project.id, column: column.id, title }))}
      />
    </section>
  );
}

function TaskCard({
  task,
  waitingFor = [],
  left,
  right,
  onMove,
  onOpen,
}: {
  task: Task;
  /** Titles of the open tasks it waits for. */
  waitingFor?: readonly string[];
  left?: Column;
  right?: Column;
  onMove: (column: string) => void;
  onOpen: () => void;
}) {
  const t = mod.useT();
  const language = useLanguage();
  const checked = task.checklist.filter((i) => i.done).length;
  return (
    <li
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData("text/x-task", String(task.id));
        e.dataTransfer.effectAllowed = "move";
      }}
      className="space-y-2 rounded-md border bg-background p-2 shadow-sm"
      data-task={task.id}
    >
      <button type="button" onClick={onOpen} className="block w-full bg-transparent p-0 text-left text-sm font-medium hover:underline">
        {task.title}
      </button>
      <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
        {waitingFor.length > 0 && task.completedAt === null && (
          <Badge variant="outline" title={t("deps.waitingFor", { tasks: waitingFor.join(", ") })} data-waiting>
            {t("deps.waiting")}
          </Badge>
        )}
        {task.priority !== "normal" && (
          <Badge variant={task.priority === "urgent" ? "destructive" : task.priority === "high" ? "default" : "outline"}>
            {t(`priority.${task.priority}`)}
          </Badge>
        )}
        {task.dueDate && (
          <span className={isOverdue(task) ? "font-medium text-destructive" : undefined}>
            {t("due", { date: formatDate(task.dueDate, language, "short") })}
          </span>
        )}
        {task.subtasks.total > 0 && <span>{t("subtaskCount", task.subtasks)}</span>}
        {task.checklist.length > 0 && <span>{t("checklistCount", { done: checked, total: task.checklist.length })}</span>}
        {task.labels.map((label) => (
          <Badge key={label} variant="secondary">
            {label}
          </Badge>
        ))}
        {task.assigneeIds.length > 0 && (
          <span data-assignees>
            {task.assigneeIds.map((id, i) => (
              <span key={id}>
                {i > 0 && ", "}
                <PersonName id={id} you={t("you")} />
              </span>
            ))}
          </span>
        )}
      </div>
      {(left || right) && (
        <div className="flex justify-between">
          {left ? (
            <Button
              size="sm"
              variant="ghost"
              className="h-7 px-2"
              aria-label={t("moveLeft", { column: columnName(t, left) })}
              title={t("moveLeft", { column: columnName(t, left) })}
              onClick={() => onMove(left.id)}
            >
              ←
            </Button>
          ) : (
            <span />
          )}
          {right && (
            <Button
              size="sm"
              variant="ghost"
              className="h-7 px-2"
              aria-label={t("moveRight", { column: columnName(t, right) })}
              title={t("moveRight", { column: columnName(t, right) })}
              onClick={() => onMove(right.id)}
            >
              →
            </Button>
          )}
        </div>
      )}
    </li>
  );
}

// --- task details --------------------------------------------------------------------

/** What a task waits for: tasks of its project to finish first. */
function WaitsFor({ task, all, run }: { task: Task; all: readonly Task[]; run: Run }) {
  const t = mod.useT();
  const tasks = mod.useModule(tasksContract);
  const blockers = all.filter((x) => task.blockedBy.includes(x.id));
  const candidates = all.filter((x) => x.id !== task.id && !task.blockedBy.includes(x.id));
  const set = (blockedBy: number[]) => run(() => tasks.commands.updateTask.call({ id: task.id, blockedBy }));
  return (
    <section className="space-y-2" aria-label={t("deps.title")}>
      <h3 className="text-sm font-semibold">{t("deps.title")}</h3>
      {blockers.length ? (
        <ul className="space-y-1">
          {blockers.map((b) => (
            <li key={b.id} className="flex items-center gap-2 text-sm">
              <span className={b.completedAt ? "flex-1 text-muted-foreground line-through" : "flex-1"}>{b.title}</span>
              <Button
                size="sm"
                variant="ghost"
                className="h-7 px-2"
                aria-label={t("deps.remove", { task: b.title })}
                onClick={() => void set(task.blockedBy.filter((id) => id !== b.id))}
              >
                ×
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">{t("deps.none")}</p>
      )}
      {candidates.length > 0 && (
        <select
          aria-label={t("deps.add")}
          className="h-9 w-full rounded-md border bg-background px-2 text-sm"
          value=""
          onChange={(e) => e.target.value && void set([...task.blockedBy, Number(e.target.value)])}
        >
          <option value="">{t("deps.add")}</option>
          {candidates.map((c) => (
            <option key={c.id} value={c.id}>
              {c.title}
            </option>
          ))}
        </select>
      )}
    </section>
  );
}

function TaskDetails({
  task,
  project,
  subtasks,
  all,
  onRemoved,
}: {
  task: Task;
  project: Project;
  subtasks: Task[];
  all: readonly Task[];
  onRemoved: () => void;
}) {
  const t = mod.useT();
  const language = useLanguage();
  const tasks = mod.useModule(tasksContract);
  const { run, problem } = useRunner();
  const [draft, setDraft] = useState({
    title: task.title,
    description: task.description,
    priority: task.priority,
    startDate: task.startDate,
    dueDate: task.dueDate ?? "",
    labels: task.labels.join(", "),
  });
  const [saved, setSaved] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const first = project.columns[0]!.id;
  const done = project.columns.at(-1)!.id;

  const dirty =
    draft.title !== task.title ||
    draft.description !== task.description ||
    draft.priority !== task.priority ||
    draft.startDate !== task.startDate ||
    draft.dueDate !== (task.dueDate ?? "") ||
    draft.labels !== task.labels.join(", ");
  // A due date moved before an unchanged start takes the start along (the server does that); a start moved past the due date is refused.
  const startChanged = draft.startDate !== task.startDate && !!draft.startDate;
  const backwards = startChanged && !!draft.dueDate && draft.startDate > draft.dueDate;
  const save = async (event: SubmitEvent) => {
    event.preventDefault();
    const labels = draft.labels
      .split(",")
      .map((l) => l.trim())
      .filter(Boolean);
    const ok = await run(() =>
      tasks.commands.updateTask.call({
        id: task.id,
        title: draft.title,
        description: draft.description,
        priority: draft.priority,
        ...(startChanged ? { startDate: draft.startDate } : {}),
        dueDate: draft.dueDate || null,
        labels,
      }),
    );
    setSaved(ok);
  };
  const setChecklist = (checklist: Task["checklist"]) => run(() => tasks.commands.updateTask.call({ id: task.id, checklist }));

  return (
    <SheetContent className="sm:max-w-xl" aria-describedby={undefined}>
      <SheetHeader>
        <SheetTitle>{task.title}</SheetTitle>
        {task.completedAt && (
          <SheetDescription>
            {t("completed", { date: formatDateTime(task.completedAt, language, Intl.DateTimeFormat().resolvedOptions().timeZone) })}
          </SheetDescription>
        )}
      </SheetHeader>
      <Problem>{problem}</Problem>

      <form className="space-y-3" onSubmit={(e) => void save(e)}>
        <Field label={t("title")}>
          <Input value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} required maxLength={200} />
        </Field>
        <Field label={t("description")}>
          <Textarea value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} rows={4} />
        </Field>
        <div className="space-y-1.5">
          <span className="text-sm font-medium">{t("priority")}</span>
          <SegmentedControl
            aria-label={t("priority")}
            options={PRIORITIES.map((p) => ({ value: p, label: t(`priority.${p}`) }))}
            value={draft.priority}
            onValueChange={(priority) => setDraft({ ...draft, priority })}
          />
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t("startDate")}>
            <Input type="date" value={draft.startDate} onChange={(e) => setDraft({ ...draft, startDate: e.target.value })} />
          </Field>
          <Field label={t("dueDate")} error={backwards ? t("error.dates") : undefined}>
            <Input type="date" value={draft.dueDate} onChange={(e) => setDraft({ ...draft, dueDate: e.target.value })} />
          </Field>
        </div>
        <Field label={t("labels")} hint={t("labelsHint")}>
          <Input value={draft.labels} onChange={(e) => setDraft({ ...draft, labels: e.target.value })} />
        </Field>
        <div className="flex items-center gap-2">
          <Button type="submit" size="sm" disabled={!dirty || !draft.title.trim() || backwards}>
            {t("save")}
          </Button>
          {saved && !dirty && <span className="text-sm text-muted-foreground">{t("saved")}</span>}
        </div>
      </form>

      <Assignees task={task} run={run} />

      <WaitsFor task={task} all={all} run={run} />

      <section className="space-y-2" aria-label={t("checklist")}>
        <h3 className="text-sm font-semibold">{t("checklist")}</h3>
        <ul className="space-y-1">
          {task.checklist.map((item, i) => (
            <li key={i} className="flex items-center gap-2 text-sm">
              <Checkbox
                aria-label={item.text}
                checked={item.done}
                onCheckedChange={(v) => void setChecklist(task.checklist.map((it, j) => (j === i ? { ...it, done: v === true } : it)))}
              />
              <span className={item.done ? "flex-1 text-muted-foreground line-through" : "flex-1"}>{item.text}</span>
              <Button
                size="sm"
                variant="ghost"
                className="h-7 px-2"
                aria-label={t("removeItem", { item: item.text })}
                onClick={() => void setChecklist(task.checklist.filter((_, j) => j !== i))}
              >
                ×
              </Button>
            </li>
          ))}
        </ul>
        <QuickAdd label={t("newItem")} button={t("addItem")} onAdd={(text) => setChecklist([...task.checklist, { text, done: false }])} />
      </section>

      {task.parentId === null && (
        <section className="space-y-2" aria-label={t("subtasks")}>
          <h3 className="text-sm font-semibold">{t("subtasks")}</h3>
          <ul className="space-y-1">
            {subtasks.map((sub) => (
              <li key={sub.id} className="flex items-center gap-2 text-sm">
                <Checkbox
                  aria-label={sub.title}
                  checked={sub.completedAt !== null}
                  onCheckedChange={(v) => void run(() => tasks.commands.moveTask.call({ id: sub.id, column: v === true ? done : first, position: 0 }))}
                />
                <span className={sub.completedAt ? "text-muted-foreground line-through" : undefined}>{sub.title}</span>
              </li>
            ))}
          </ul>
          <QuickAdd
            label={t("newSubtask")}
            button={t("addSubtask")}
            onAdd={(title) => run(() => tasks.commands.createTask.call({ projectId: project.id, parentId: task.id, title }))}
          />
        </section>
      )}

      <Comments taskId={task.id} run={run} />

      <div className="flex flex-wrap items-center gap-2 border-t pt-3">
        {confirming ? (
          <>
            <span className="text-sm">{t("confirmDelete")}</span>
            <Button
              size="sm"
              variant="destructive"
              onClick={() =>
                void run(() => tasks.commands.removeTask.call({ id: task.id })).then((ok) => {
                  setConfirming(false);
                  if (ok) onRemoved();
                })
              }
            >
              {t("confirmYes")}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>
              {t("cancel")}
            </Button>
          </>
        ) : (
          <Button size="sm" variant="ghost" onClick={() => setConfirming(true)}>
            {t("deleteTask")}
          </Button>
        )}
      </div>
    </SheetContent>
  );
}

/** Who works on the task: names with a remove button, a picker of everyone else, and "assign to me". */
function Assignees({ task, run }: { task: Task; run: Run }) {
  const t = mod.useT();
  const tasks = mod.useModule(tasksContract);
  const me = useMe();
  const people = usePeople();
  const assign = (assigneeIds: number[]) => run(() => tasks.commands.updateTask.call({ id: task.id, assigneeIds }));
  const others = (people ?? []).filter((p) => !task.assigneeIds.includes(p.id));
  return (
    <section className="space-y-2" aria-label={t("assignees")}>
      <h3 className="text-sm font-semibold">{t("assignees")}</h3>
      {task.assigneeIds.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("noAssignees")}</p>
      ) : (
        <ul className="flex flex-wrap gap-2">
          {task.assigneeIds.map((id) => (
            <Assignee key={id} id={id} onRemove={() => void assign(task.assigneeIds.filter((a) => a !== id))} />
          ))}
        </ul>
      )}
      <div className="flex flex-wrap gap-2">
        {others.length > 0 && (
          <select
            aria-label={t("addAssignee")}
            className="h-9 rounded-md border border-input bg-background px-2 text-sm"
            value=""
            onChange={(e) => e.target.value && void assign([...task.assigneeIds, Number(e.target.value)])}
          >
            <option value="">{t("addAssignee")}</option>
            {others.map((p) => (
              <option key={p.id} value={p.id}>
                {p.id === me ? `${p.name} (${t("you")})` : p.name}
              </option>
            ))}
          </select>
        )}
        {me !== undefined && !task.assigneeIds.includes(me) && (
          <Button size="sm" variant="secondary" onClick={() => void assign([...task.assigneeIds, me])}>
            {t("assignToMe")}
          </Button>
        )}
      </div>
    </section>
  );
}

function Assignee({ id, onRemove }: { id: number; onRemove: () => void }) {
  const t = mod.useT();
  const me = useMe();
  const looked = usePersonName(id);
  const name = id === me ? t("you") : (looked ?? `#${id}`);
  return (
    <li className="flex items-center gap-1 rounded-full bg-secondary py-0.5 pl-3 pr-1 text-sm">
      {name}
      <Button size="sm" variant="ghost" className="h-6 w-6 rounded-full p-0" aria-label={t("unassign", { name })} onClick={onRemove}>
        ×
      </Button>
    </li>
  );
}

function Comments({ taskId, run }: { taskId: number; run: Run }) {
  const t = mod.useT();
  const language = useLanguage();
  const tasks = mod.useModule(tasksContract);
  const comments = tasks.queries.comments.useQuery({ taskId });
  const [text, setText] = useState("");
  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    if (text.trim() && (await run(() => tasks.commands.addComment.call({ taskId, text: text.trim() })))) setText("");
  };
  return (
    <section className="space-y-2" aria-label={t("comments")}>
      <h3 className="text-sm font-semibold">{t("comments")}</h3>
      {comments.data?.length === 0 && <p className="text-sm text-muted-foreground">{t("noComments")}</p>}
      <ul className="space-y-2">
        {comments.data?.map((c) => (
          <li key={c.id} className="rounded-md bg-muted/50 p-2 text-sm">
            <div className="flex gap-2 text-xs text-muted-foreground">
              {c.authorId === null ? <span>{t("formerUser")}</span> : <PersonName id={c.authorId} you={t("you")} className="font-medium text-foreground" />}
              <time dateTime={c.createdAt}>{formatDateTime(c.createdAt, language, Intl.DateTimeFormat().resolvedOptions().timeZone)}</time>
            </div>
            <p className="whitespace-pre-wrap">{c.text}</p>
          </li>
        ))}
      </ul>
      <form className="space-y-2" onSubmit={(e) => void submit(e)}>
        <Textarea aria-label={t("newComment")} placeholder={t("newComment")} value={text} onChange={(e) => setText(e.target.value)} rows={2} />
        <Button type="submit" size="sm" variant="secondary" disabled={!text.trim()}>
          {t("comment")}
        </Button>
      </form>
    </section>
  );
}

// --- my tasks ------------------------------------------------------------------------

/** The caller's open tasks, soonest due first. */
export function MyTasks({ limit = 10 }: MyTasksProps) {
  const t = mod.useT();
  const language = useLanguage();
  const tasks = mod.useModule(tasksContract);
  const mine = tasks.queries.mine.useQuery({});
  const projects = tasks.queries.projects.useQuery({});
  const projectName = new Map((projects.data ?? []).map((p) => [p.id, p.name]));

  return (
    <section className="space-y-2" aria-label={t("mine")}>
      <h2 className="text-lg font-semibold">{t("mine")}</h2>
      {mine.isPending ? (
        <p className="text-sm text-muted-foreground">{t("loading")}</p>
      ) : mine.isError ? (
        <Problem>{problemText(t, mine.error)}</Problem>
      ) : mine.data.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("noMine")}</p>
      ) : (
        <ul className="space-y-1">
          {mine.data.slice(0, limit).map((task) => (
            <li key={task.id} className="flex flex-wrap items-baseline gap-x-2 text-sm" data-task={task.id}>
              <Link to={tasksContract.pages.board} params={{ projectId: task.projectId }} className="font-medium hover:underline">
                {task.title}
              </Link>
              {projectName.has(task.projectId) && (
                <span className="text-muted-foreground">{t("inProject", { project: projectName.get(task.projectId)! })}</span>
              )}
              {task.dueDate && (
                <span className={isOverdue(task) ? "text-destructive" : "text-muted-foreground"}>
                  {t("due", { date: formatDate(task.dueDate, language, "short") })}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The tasks web module: pages, a nav entry and `MyTasks`. */
export const tasksWeb = mod.define({
  pages: { projects: ProjectsPage, board: BoardPage },
  components: { MyTasks },
  nav: [{ label: (t) => t("nav"), to: tasksContract.pages.projects, activeOn: [tasksContract.pages.board], order: 50 }],
});
export default tasksWeb;
