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
import { Link, ModuleRpcError, PersonName, useMe, usePeople, usePersonName, webModule, type PageProps } from "@hakeee/module-host/web";
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Checkbox,
  Field,
  Input,
  SegmentedControl,
  Sheet,
  Timeline,
  TimelineLegendItem,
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
      await Promise.all([tasks.queries.board.invalidate(), tasks.queries.projects.invalidate(), tasks.queries.mine.invalidate(), tasks.queries.comments.invalidate()]);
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
function QuickAdd({ label, button, onAdd, size = "sm" }: { label: string; button: string; onAdd: (text: string) => Promise<boolean>; size?: "sm" | "default" }) {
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

  return (
    <main className="space-y-6">
      <h1 className="text-2xl font-semibold">{t("projects")}</h1>
      <QuickAdd label={t("projectName")} button={t("newProject")} size="default" onAdd={(name) => run(() => tasks.commands.saveProject.call({ name, columns }))} />
      <Problem>{problem}</Problem>
      <label className="flex items-center gap-2 text-sm">
        <Checkbox aria-label={t("showArchived")} checked={includeArchived} onCheckedChange={(v) => setIncludeArchived(v === true)} />
        {t("showArchived")}
      </label>
      {projects.isPending ? (
        <p className="text-sm text-muted-foreground">{t("loading")}</p>
      ) : projects.isError ? (
        <Problem>{problemText(t, projects.error)}</Problem>
      ) : projects.data.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("noProjects")}</p>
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

// --- timeline -----------------------------------------------------------------------

/**
 * The project's tasks over time, a row per person: each task from the day it
 * was written to its due date, in the person's colour. Tasks without a due
 * date can't be placed and are counted instead.
 */
function TaskTimeline({ project, tasks, onOpen }: { project: Project; tasks: readonly Task[]; onOpen: (id: number) => void }) {
  const t = mod.useT();
  const language = useLanguage();
  const people = usePeople();
  const nameOf = (id: number) => people?.find((p) => p.id === id)?.name ?? `#${id}`;
  const dated = tasks.filter((task) => task.dueDate !== null);
  const startOf = (task: Task) => {
    const written = task.createdAt.slice(0, 10);
    return written < task.dueDate! ? written : task.dueDate!;
  };
  const bar = (task: Task, color: string | null) => ({
    id: `${task.id}`,
    start: startOf(task),
    end: task.dueDate!,
    text: task.title,
    color,
    muted: task.completedAt !== null,
    ...(isOverdue(task) ? { tag: t("timeline.overdue"), tagTone: "destructive" as const } : {}),
    title: `${task.title} · ${t("due", { date: formatDate(task.dueDate!, language) })}`,
    onClick: () => onOpen(task.id),
  });
  const assignees = [...new Set(dated.flatMap((task) => task.assigneeIds))].sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
  const nobody = dated.filter((task) => task.assigneeIds.length === 0);
  const rows = [
    ...(project.startDate || project.dueDate
      ? [
          {
            id: "project",
            label: t("timeline.project"),
            bars: [{ id: "project", start: project.startDate ?? project.dueDate!, end: project.dueDate ?? project.startDate!, text: project.name, color: "var(--muted-foreground)" }],
          },
        ]
      : []),
    ...assignees.map((id) => ({
      id,
      label: <PersonName id={id} you={t("you")} />,
      bars: dated.filter((task) => task.assigneeIds.includes(id)).map((task) => ({ ...bar(task, swatchVar(autoSwatch(id))), id: `${task.id}-${id}` })),
    })),
    ...(nobody.length ? [{ id: "nobody", label: t("timeline.nobody"), bars: nobody.map((task) => bar(task, null)) }] : []),
  ];
  const undated = tasks.length - dated.length;

  return (
    <div className="space-y-2">
      <Timeline
        unit="day"
        locale={language}
        rows={dated.length ? rows : []}
        emptyText={t("timeline.empty")}
        labels={{ earlier: t("timeline.earlier"), later: t("timeline.later"), today: t("timeline.today") }}
        legend={<TimelineLegendItem sample={swatchVar(autoSwatch(assignees[0] ?? 0))}>{t("timeline.legend")}</TimelineLegendItem>}
      />
      {undated > 0 && <p className="text-xs text-muted-foreground">{t.plural("timeline.undated", undated)}</p>}
    </div>
  );
}

// --- board ---------------------------------------------------------------------------

function BoardPage({ params }: PageProps<typeof tasksContract.pages.board>) {
  const t = mod.useT();
  const tasks = mod.useModule(tasksContract);
  const board = tasks.queries.board.useQuery({ projectId: params.projectId });
  const { run, problem } = useRunner();
  const [openTask, setOpenTask] = useState<number | null>(null);
  const [view, setView] = useState<"board" | "timeline">("board");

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
        <Button variant="ghost" size="sm" onClick={() => void run(() => tasks.commands.saveProject.call({ id: project.id, name: project.name, archived: !project.archived }))}>
          {project.archived ? t("restore") : t("archive")}
        </Button>
      </header>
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
        <TaskTimeline project={project} tasks={board.data.tasks} onOpen={setOpenTask} />
      ) : (
        <div className="flex gap-4 overflow-x-auto pb-2">
          {project.columns.map((column, index) => (
            <BoardColumn
              key={column.id}
              project={project}
              index={index}
              tasks={top.filter((task) => task.column === column.id)}
              run={run}
              onOpen={setOpenTask}
            />
          ))}
        </div>
      )}

      <Sheet open={selected !== undefined} onOpenChange={(open) => !open && setOpenTask(null)}>
        {selected && (
          <TaskDetails key={selected.id} task={selected} project={project} subtasks={board.data.tasks.filter((task) => task.parentId === selected.id)} onRemoved={() => setOpenTask(null)} />
        )}
      </Sheet>
    </main>
  );
}

function BoardColumn({ project, index, tasks: cards, run, onOpen }: { project: Project; index: number; tasks: Task[]; run: Run; onOpen: (id: number) => void }) {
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
            left={project.columns[index - 1]}
            right={project.columns[index + 1]}
            onMove={(to) => void move(task.id, to, Number.MAX_SAFE_INTEGER)}
            onOpen={() => onOpen(task.id)}
          />
        ))}
      </ul>
      <QuickAdd label={t("newTaskIn", { column: name })} button={t("addTask")} onAdd={(title) => run(() => tasks.commands.createTask.call({ projectId: project.id, column: column.id, title }))} />
    </section>
  );
}

function TaskCard({ task, left, right, onMove, onOpen }: { task: Task; left?: Column; right?: Column; onMove: (column: string) => void; onOpen: () => void }) {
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
        {task.priority !== "normal" && <Badge variant={task.priority === "urgent" ? "destructive" : task.priority === "high" ? "default" : "outline"}>{t(`priority.${task.priority}`)}</Badge>}
        {task.dueDate && <span className={isOverdue(task) ? "font-medium text-destructive" : undefined}>{t("due", { date: formatDate(task.dueDate, language, "short") })}</span>}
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
            <Button size="sm" variant="ghost" className="h-7 px-2" aria-label={t("moveLeft", { column: columnName(t, left) })} title={t("moveLeft", { column: columnName(t, left) })} onClick={() => onMove(left.id)}>
              ←
            </Button>
          ) : (
            <span />
          )}
          {right && (
            <Button size="sm" variant="ghost" className="h-7 px-2" aria-label={t("moveRight", { column: columnName(t, right) })} title={t("moveRight", { column: columnName(t, right) })} onClick={() => onMove(right.id)}>
              →
            </Button>
          )}
        </div>
      )}
    </li>
  );
}

// --- task details --------------------------------------------------------------------

function TaskDetails({ task, project, subtasks, onRemoved }: { task: Task; project: Project; subtasks: Task[]; onRemoved: () => void }) {
  const t = mod.useT();
  const language = useLanguage();
  const tasks = mod.useModule(tasksContract);
  const { run, problem } = useRunner();
  const [draft, setDraft] = useState({ title: task.title, description: task.description, priority: task.priority, dueDate: task.dueDate ?? "", labels: task.labels.join(", ") });
  const [saved, setSaved] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const first = project.columns[0]!.id;
  const done = project.columns.at(-1)!.id;

  const dirty =
    draft.title !== task.title || draft.description !== task.description || draft.priority !== task.priority || draft.dueDate !== (task.dueDate ?? "") || draft.labels !== task.labels.join(", ");
  const save = async (event: SubmitEvent) => {
    event.preventDefault();
    const labels = draft.labels.split(",").map((l) => l.trim()).filter(Boolean);
    const ok = await run(() =>
      tasks.commands.updateTask.call({ id: task.id, title: draft.title, description: draft.description, priority: draft.priority, dueDate: draft.dueDate || null, labels }),
    );
    setSaved(ok);
  };
  const setChecklist = (checklist: Task["checklist"]) => run(() => tasks.commands.updateTask.call({ id: task.id, checklist }));

  return (
    <SheetContent className="sm:max-w-xl" aria-describedby={undefined}>
      <SheetHeader>
        <SheetTitle>{task.title}</SheetTitle>
        {task.completedAt && <SheetDescription>{t("completed", { date: formatDateTime(task.completedAt, language, Intl.DateTimeFormat().resolvedOptions().timeZone) })}</SheetDescription>}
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
          <Field label={t("dueDate")}>
            <Input type="date" value={draft.dueDate} onChange={(e) => setDraft({ ...draft, dueDate: e.target.value })} />
          </Field>
          <Field label={t("labels")} hint={t("labelsHint")}>
            <Input value={draft.labels} onChange={(e) => setDraft({ ...draft, labels: e.target.value })} />
          </Field>
        </div>
        <div className="flex items-center gap-2">
          <Button type="submit" size="sm" disabled={!dirty || !draft.title.trim()}>
            {t("save")}
          </Button>
          {saved && !dirty && <span className="text-sm text-muted-foreground">{t("saved")}</span>}
        </div>
      </form>

      <Assignees task={task} run={run} />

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
              <Button size="sm" variant="ghost" className="h-7 px-2" aria-label={t("removeItem", { item: item.text })} onClick={() => void setChecklist(task.checklist.filter((_, j) => j !== i))}>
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
          <QuickAdd label={t("newSubtask")} button={t("addSubtask")} onAdd={(title) => run(() => tasks.commands.createTask.call({ projectId: project.id, parentId: task.id, title }))} />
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
              {projectName.has(task.projectId) && <span className="text-muted-foreground">{t("inProject", { project: projectName.get(task.projectId)! })}</span>}
              {task.dueDate && <span className={isOverdue(task) ? "text-destructive" : "text-muted-foreground"}>{t("due", { date: formatDate(task.dueDate, language, "short") })}</span>}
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
