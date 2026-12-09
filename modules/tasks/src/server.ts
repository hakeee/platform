import { OperationError, type Client } from "@hakeee/module-host";
import { defineServerModule, type Caller } from "@hakeee/module-host/server";
import { iso, isoOrNull, json, parseRef, resolveOptions, type ModuleOptions } from "@hakeee/module-kit";
import { defineAutomation, type FieldSpec, type Label } from "@hakeee/module-kit/automation";
import type { ContextItem } from "@hakeee/module-kit/knowledge";
import { defineRecords, matchesQuery } from "@hakeee/module-kit/records";
import { and, desc, eq, inArray, isNull, like, or } from "drizzle-orm";
import { fileURLToPath } from "node:url";
import { DEFAULT_COLUMNS, tasksContract, type Project, type Task, type TaskFacts } from "./contract.js";
import * as schema from "./schema.js";

const { tasksProject, tasksTask, tasksComment, tasksDependency } = schema;
type ProjectRow = typeof tasksProject.$inferSelect;
type TaskRow = typeof tasksTask.$inferSelect;

const today = (now: number) => new Date(now).toISOString().slice(0, 10);
/** Dates as people type them in Czech (d.m.yyyy) or ISO; null when unreadable, undefined when empty. */
const readDate = (text: string | undefined): string | null | undefined => {
  const value = text?.trim() ?? "";
  if (!value) return undefined;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const dmy = value.match(/^(\d{1,2})\.\s?(\d{1,2})\.\s?(\d{4})$/);
  return dmy ? `${dmy[3]}-${dmy[2]!.padStart(2, "0")}-${dmy[1]!.padStart(2, "0")}` : null;
};
const plusDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const L = (en: string, cs: string): Label => ({ en, cs });

const checkDates = (start: string, due: string | null) => {
  if (due !== null && start > due) throw new OperationError(400, "the start date is after the due date");
};

export function createTasksServer(options: ModuleOptions = {}) {
  const { orgOf, now } = resolveOptions(options);
  return defineServerModule({
    contract: tasksContract,
    schema,
    migrationsFolder: fileURLToPath(new URL("../migrations", import.meta.url)),
    implement: (ctx) => {
      const { db } = ctx;
      const columnsOf = (p: ProjectRow) => json<{ id: string; name: string }[]>(p.columns, [...DEFAULT_COLUMNS]);
      const doneColumn = (p: ProjectRow) => columnsOf(p).at(-1)!.id;

      const taskDtos = (rows: TaskRow[]): Task[] => {
        const ids = rows.map((r) => r.id);
        const children = ids.length ? db.select().from(tasksTask).where(inArray(tasksTask.parentId, ids)).all() : [];
        const deps = ids.length ? db.select().from(tasksDependency).where(inArray(tasksDependency.taskId, ids)).all() : [];
        return rows.map((r) => {
          const subs = children.filter((c) => c.parentId === r.id);
          return {
            id: r.id,
            projectId: r.projectId,
            parentId: r.parentId,
            title: r.title,
            description: r.description,
            column: r.column,
            position: r.position,
            priority: r.priority,
            startDate: r.startDate ?? iso(r.createdAt).slice(0, 10),
            dueDate: r.dueDate,
            assigneeIds: json(r.assigneeIds, []),
            labels: json(r.labels, []),
            checklist: json(r.checklist, []),
            links: json(r.links, []),
            createdBy: r.createdBy,
            createdAt: iso(r.createdAt),
            updatedAt: iso(r.updatedAt),
            completedAt: isoOrNull(r.completedAt),
            subtasks: { done: subs.filter((s) => s.completedAt !== null).length, total: subs.length },
            blockedBy: deps
              .filter((d) => d.taskId === r.id)
              .map((d) => d.blockedBy)
              .sort((a, b) => a - b),
          };
        });
      };
      const projectDto = (p: ProjectRow): Project => {
        const tasks = db
          .select()
          .from(tasksTask)
          .where(and(eq(tasksTask.projectId, p.id), isNull(tasksTask.completedAt)))
          .all();
        return {
          id: p.id,
          divisionId: p.divisionId,
          name: p.name,
          description: p.description,
          ownerId: p.ownerId,
          columns: columnsOf(p),
          startDate: p.startDate,
          dueDate: p.dueDate,
          archived: p.archived,
          open: tasks.length,
          overdue: tasks.filter((t) => t.dueDate !== null && t.dueDate < today(now())).length,
        };
      };
      const projectFor = (call: Caller, id: number) => {
        const p = db
          .select()
          .from(tasksProject)
          .where(and(eq(tasksProject.id, id), eq(tasksProject.orgId, orgOf(call))))
          .get();
        if (!p) throw new OperationError(404, "no such project");
        return p;
      };
      const taskFor = (call: Caller, id: number) => {
        const t = db.select().from(tasksTask).where(eq(tasksTask.id, id)).get();
        if (!t) throw new OperationError(404, "no such task");
        return { task: t, project: projectFor(call, t.projectId) };
      };
      const manager = (call: Caller) => ctx.can(call, "tasks:manageAll");
      const mayChangeProject = async (call: Caller, p: ProjectRow) => {
        if (p.ownerId !== call.userId && !(await manager(call))) throw new OperationError(403, "only the project's owner can change it");
      };
      const mayChangeTask = async (call: Caller, t: TaskRow, p: ProjectRow) => {
        if (t.createdBy === call.userId || json<number[]>(t.assigneeIds, []).includes(call.userId) || p.ownerId === call.userId || (await manager(call)))
          return;
        throw new OperationError(403, "only its creator, assignees or the project's owner can change this task");
      };
      const changed = (call: Caller, projectId: number) => ctx.emit(call, "changed", { projectId });
      const facts = (t: TaskRow, p: ProjectRow): TaskFacts => ({
        orgId: p.orgId,
        taskId: t.id,
        ref: `task:${t.id}`,
        projectId: p.id,
        project: p.name,
        title: t.title,
        column: columnsOf(p).find((c) => c.id === t.column)?.name ?? t.column,
        priority: t.priority,
        dueDate: t.dueDate,
        assigneeIds: json(t.assigneeIds, []),
        labels: json(t.labels, []),
        links: json(t.links, []),
        createdBy: t.createdBy,
        at: t.updatedAt,
      });
      const reload = (id: number) => db.select().from(tasksTask).where(eq(tasksTask.id, id)).get()!;
      /** `assigned` for each person newly on the task. */
      const announceAssignees = async (call: Caller, t: TaskRow, p: ProjectRow, before: readonly number[]) => {
        for (const assigneeId of json<number[]>(t.assigneeIds, []).filter((id) => !before.includes(id)))
          await ctx.emit(call, "assigned", { ...facts(t, p), assigneeId, by: call.userId });
      };

      /** Puts `id` at `position` in `column`, renumbering the column. */
      const place = (projectId: number, id: number, column: string, position: number) => {
        const others = db
          .select()
          .from(tasksTask)
          .where(and(eq(tasksTask.projectId, projectId), eq(tasksTask.column, column), isNull(tasksTask.parentId)))
          .all()
          .filter((t) => t.id !== id)
          .sort((a, b) => a.position - b.position);
        const order = [...others.map((t) => t.id)];
        order.splice(Math.min(position, order.length), 0, id);
        order.forEach((taskId, i) => db.update(tasksTask).set({ position: i }).where(eq(tasksTask.id, taskId)).run());
      };
      const setColumn = async (call: Caller, task: TaskRow, project: ProjectRow, column: string) => {
        const done = column === doneColumn(project);
        db.update(tasksTask)
          .set({ column, completedAt: done ? (task.completedAt ?? now()) : null, updatedAt: now() })
          .where(eq(tasksTask.id, task.id))
          .run();
        if (task.column !== column)
          await ctx.emit(call, "moved", {
            ...facts(reload(task.id), project),
            from: columnsOf(project).find((c) => c.id === task.column)?.name ?? task.column,
            by: call.userId,
          });
        if (done && task.completedAt === null) {
          await ctx.emit(call, "completed", { ...facts(reload(task.id), project), by: call.userId });
          // Tasks that waited only for this one can start now.
          for (const { taskId } of db.select().from(tasksDependency).where(eq(tasksDependency.blockedBy, task.id)).all()) {
            const waiting = reload(taskId);
            if (!waiting || waiting.completedAt !== null) continue;
            const open = db
              .select({ id: tasksTask.id })
              .from(tasksDependency)
              .innerJoin(tasksTask, eq(tasksTask.id, tasksDependency.blockedBy))
              .where(and(eq(tasksDependency.taskId, taskId), isNull(tasksTask.completedAt)))
              .all();
            if (!open.length) await ctx.emit(call, "unblocked", { ...facts(waiting, project), by: call.userId });
          }
        }
      };
      /** Sets what a task waits for: tasks of its project, never itself or anything waiting for it. */
      const setBlockers = (task: TaskRow, blockedBy: readonly number[]) => {
        const wanted = [...new Set(blockedBy)];
        if (wanted.includes(task.id)) throw new OperationError(400, "a task can't wait for itself");
        const found = wanted.length ? db.select().from(tasksTask).where(inArray(tasksTask.id, wanted)).all() : [];
        if (found.length !== wanted.length || found.some((t) => t.projectId !== task.projectId))
          throw new OperationError(400, "it can only wait for tasks of its project");
        // No loops: nothing it would wait for may (indirectly) wait for it.
        const edges = db
          .select()
          .from(tasksDependency)
          .innerJoin(tasksTask, eq(tasksTask.id, tasksDependency.taskId))
          .where(eq(tasksTask.projectId, task.projectId))
          .all()
          .map((r) => r.tasks_dependency)
          .filter((d) => d.taskId !== task.id);
        const seen = new Set<number>();
        const stack = [...wanted];
        while (stack.length) {
          const id = stack.pop()!;
          if (id === task.id) throw new OperationError(400, "that would make the tasks wait for each other");
          if (seen.has(id)) continue;
          seen.add(id);
          stack.push(...edges.filter((d) => d.taskId === id).map((d) => d.blockedBy));
        }
        db.delete(tasksDependency).where(eq(tasksDependency.taskId, task.id)).run();
        if (wanted.length)
          db.insert(tasksDependency)
            .values(wanted.map((blockedBy) => ({ orgId: task.orgId, taskId: task.id, blockedBy })))
            .run();
      };

      // --- automation (rules) and context (AI) ------------------------------------------

      // Its own operations, so actions go through the same checks (and IAM) as a person's calls.
      const self = (ctx.use as unknown as (c: typeof tasksContract) => Client<typeof tasksContract>)(tasksContract);
      const taskOfRef = (call: Caller, ref: unknown) => {
        const r = typeof ref === "string" ? parseRef(ref) : null;
        if (r?.type !== "task" || !/^\d+$/.test(r.id)) throw new OperationError(400, `"${String(ref)}" is not a task`);
        return taskFor(call, Number(r.id));
      };
      const openProjects = (call: Caller) =>
        db
          .select()
          .from(tasksProject)
          .where(and(eq(tasksProject.orgId, orgOf(call)), eq(tasksProject.archived, false)))
          .all()
          .sort((a, b) => a.name.localeCompare(b.name));
      /** The org's column names, for "moved to Done". */
      const columnChoices = (call: Caller) =>
        [...new Set(openProjects(call).flatMap((p) => columnsOf(p).map((c) => c.name)))].map((name) => ({ value: name, label: name }));
      /** The fields every task trigger offers. */
      const TASK_FIELDS: readonly FieldSpec<Caller>[] = [
        { path: "title", label: L("Title", "Název") },
        { path: "projectId", label: L("Project", "Projekt"), kind: "number", ref: "project" },
        { path: "project", label: L("Project name", "Název projektu") },
        { path: "column", label: L("Column", "Sloupec"), choices: columnChoices },
        {
          path: "priority",
          label: L("Priority", "Priorita"),
          choices: [
            { value: "low", label: L("Low", "Nízká") },
            { value: "normal", label: L("Normal", "Normální") },
            { value: "high", label: L("High", "Vysoká") },
            { value: "urgent", label: L("Urgent", "Naléhavá") },
          ],
        },
        { path: "labels", label: L("Labels", "Štítky") },
        { path: "dueDate", label: L("Due date", "Termín"), kind: "date" },
        { path: "assigneeIds", label: L("Assignees", "Řešitelé"), kind: "people" },
        { path: "createdBy", label: L("Created by", "Vytvořil(a)"), kind: "person" },
        { path: "ref", label: L("The task", "Úkol"), kind: "ref", ref: "task" },
        { path: "links", label: L("Linked records", "Propojené záznamy") },
      ];
      const taskParam = {
        key: "task",
        label: L("Task", "Úkol"),
        kind: "ref" as const,
        ref: "task",
        required: true,
        help: L("Usually {ref}: the task of the event.", "Obvykle {ref}: úkol z události."),
      };
      const automation = defineAutomation<Caller>({
        contract: tasksContract,
        triggers: {
          created: { label: L("A task is created", "Vznikne úkol"), fields: TASK_FIELDS, idFrom: ["taskId"] },
          assigned: {
            label: L("Someone is assigned to a task", "Někdo dostane úkol"),
            fields: [
              { path: "assigneeId", label: L("The new assignee", "Nový řešitel"), kind: "person" },
              { path: "by", label: L("Assigned by", "Přidělil(a)"), kind: "person" },
              ...TASK_FIELDS,
            ],
            idFrom: ["taskId", "assigneeId", "at"],
          },
          moved: {
            label: L("A task moves to another column", "Úkol se přesune do jiného sloupce"),
            fields: [
              { path: "from", label: L("From column", "Z sloupce"), choices: columnChoices },
              { path: "by", label: L("Moved by", "Přesunul(a)"), kind: "person" },
              ...TASK_FIELDS,
            ],
            idFrom: ["taskId", "column", "at"],
          },
          commented: {
            label: L("Someone comments on a task", "Někdo okomentuje úkol"),
            fields: [
              { path: "text", label: L("Comment", "Komentář") },
              { path: "authorId", label: L("Comment author", "Autor komentáře"), kind: "person" },
              ...TASK_FIELDS,
            ],
            idFrom: ["commentId"],
          },
          completed: {
            label: L("A task is completed", "Úkol je hotový"),
            fields: [{ path: "by", label: L("Completed by", "Dokončil(a)"), kind: "person" }, ...TASK_FIELDS],
            idFrom: ["taskId", "at"],
          },
          unblocked: {
            label: L("A task can start (what it waited for is done)", "Úkol může začít (na co čekal, je hotové)"),
            fields: [{ path: "by", label: L("Finished the last one", "Dokončil(a) poslední"), kind: "person" }, ...TASK_FIELDS],
            idFrom: ["taskId", "at"],
          },
          due: {
            label: L("A task's due date (open tasks)", "Termín úkolu (nedokončené úkoly)"),
            kind: "date",
            fields: TASK_FIELDS,
            idFrom: ["taskId"],
            due: (call, dates) => {
              const projects = db
                .select()
                .from(tasksProject)
                .where(and(eq(tasksProject.orgId, orgOf(call)), eq(tasksProject.archived, false)))
                .all();
              if (!projects.length) return [];
              const byId = new Map(projects.map((p) => [p.id, p]));
              return db
                .select()
                .from(tasksTask)
                .where(and(inArray(tasksTask.projectId, [...byId.keys()]), inArray(tasksTask.dueDate, [...dates]), isNull(tasksTask.completedAt)))
                .all()
                .map((t) => ({ ...facts(t, byId.get(t.projectId)!), date: t.dueDate! }));
            },
          },
        },
        actions: {
          create: {
            label: L("Create a task", "Vytvořit úkol"),
            params: [
              {
                key: "project",
                label: L("Project", "Projekt"),
                kind: "number",
                ref: "project",
                required: true,
              },
              { key: "title", label: L("Title", "Název"), kind: "text", required: true },
              { key: "description", label: L("Description", "Popis"), kind: "longText" },
              { key: "assignees", label: L("Assignees", "Řešitelé"), kind: "people" },
              { key: "dueInDays", label: L("Due in days", "Termín za dní"), kind: "number" },
              {
                key: "link",
                label: L("Link to", "Propojit se"),
                kind: "ref",
                help: L("E.g. {ref}: the record of the event.", "Např. {ref}: záznam z události."),
              },
            ],
            returns: [
              { path: "ref", label: L("The new task", "Nový úkol"), kind: "ref", ref: "task" },
              { path: "title", label: L("Its title", "Jeho název") },
            ],
            run: async (call, p) => {
              const task = await self.commands.createTask(call, {
                projectId: Number(p.project),
                title: String(p.title).slice(0, 200),
                ...(p.description ? { description: String(p.description) } : {}),
                ...(p.assignees ? { assigneeIds: p.assignees as number[] } : {}),
                ...(p.dueInDays !== undefined ? { dueDate: plusDays(today(now()), Math.round(Number(p.dueInDays))) } : {}),
                ...(p.link ? { links: [String(p.link)] } : {}),
              });
              return { ref: `task:${task.id}`, taskId: task.id, title: task.title };
            },
          },
          comment: {
            label: L("Comment on a task", "Okomentovat úkol"),
            params: [taskParam, { key: "text", label: L("Comment", "Komentář"), kind: "longText", required: true }],
            run: async (call, p) => {
              const { task } = taskOfRef(call, p.task);
              await self.commands.addComment(call, { taskId: task.id, text: String(p.text).slice(0, 10_000) });
            },
          },
          assign: {
            label: L("Add assignees to a task", "Přidat řešitele k úkolu"),
            params: [taskParam, { key: "people", label: L("People", "Lidé"), kind: "people", required: true }],
            run: async (call, p) => {
              const { task } = taskOfRef(call, p.task);
              const ids = [...new Set([...json<number[]>(task.assigneeIds, []), ...(p.people as number[])])].slice(0, 20);
              await self.commands.updateTask(call, { id: task.id, assigneeIds: ids });
            },
          },
          move: {
            label: L("Move a task to a column", "Přesunout úkol do sloupce"),
            params: [taskParam, { key: "column", label: L("Column (its name)", "Sloupec (název)"), kind: "text", required: true }],
            run: async (call, p) => {
              const { task, project } = taskOfRef(call, p.task);
              const wanted = String(p.column).trim().toLowerCase();
              const column = columnsOf(project).find((c) => c.id === wanted || c.name.toLowerCase() === wanted);
              if (!column) throw new OperationError(400, `the project has no column "${String(p.column)}"`);
              await self.commands.moveTask(call, { id: task.id, column: column.id, position: 0 });
            },
          },
          complete: {
            label: L("Complete a task", "Dokončit úkol"),
            params: [taskParam],
            run: async (call, p) => {
              const { task, project } = taskOfRef(call, p.task);
              if (task.completedAt === null) await self.commands.moveTask(call, { id: task.id, column: doneColumn(project), position: 0 });
            },
          },
        },
      });

      /** Projects and tasks for pickers: the org's, open projects first, newest tasks first. */
      const records = defineRecords<Caller>({
        project: {
          label: L("Project", "Projekt"),
          search: (call, query, limit) =>
            db
              .select()
              .from(tasksProject)
              .where(eq(tasksProject.orgId, orgOf(call)))
              .all()
              .filter((p) => matchesQuery(p.name, query))
              .sort((a, b) => Number(a.archived) - Number(b.archived) || a.name.localeCompare(b.name))
              .slice(0, limit)
              .map((p) => ({ id: p.id, label: p.name })),
          get: (call, ids) =>
            db
              .select()
              .from(tasksProject)
              .where(and(eq(tasksProject.orgId, orgOf(call)), inArray(tasksProject.id, ids.map(Number).filter(Number.isInteger))))
              .all()
              .map((p) => ({ id: p.id, label: p.name })),
        },
        task: {
          label: L("Task", "Úkol"),
          search: (call, query, limit) => {
            const projects = new Map(
              db
                .select()
                .from(tasksProject)
                .where(eq(tasksProject.orgId, orgOf(call)))
                .all()
                .map((p) => [p.id, p.name]),
            );
            if (!projects.size) return [];
            return db
              .select()
              .from(tasksTask)
              .where(and(inArray(tasksTask.projectId, [...projects.keys()]), like(tasksTask.title, `%${query.trim()}%`)))
              .orderBy(desc(tasksTask.id))
              .limit(limit)
              .all()
              .map((t) => ({ id: t.id, label: t.title, hint: projects.get(t.projectId)! }));
          },
          get: (call, ids) => {
            const projects = new Map(
              db
                .select()
                .from(tasksProject)
                .where(eq(tasksProject.orgId, orgOf(call)))
                .all()
                .map((p) => [p.id, p.name]),
            );
            const wanted = ids.map(Number).filter(Number.isInteger);
            if (!projects.size || !wanted.length) return [];
            return db
              .select()
              .from(tasksTask)
              .where(and(inArray(tasksTask.projectId, [...projects.keys()]), inArray(tasksTask.id, wanted)))
              .all()
              .map((t) => ({ id: t.id, label: t.title, hint: projects.get(t.projectId)! }));
          },
        },
      });

      /** What the tasks module says about records, for AI conversations. */
      const context = (
        call: Caller,
        { refs = [], query, language, limit = 10 }: { refs?: string[]; query?: string; language: string; limit?: number },
      ): ContextItem[] => {
        const cs = language === "cs";
        const org = orgOf(call);
        const projects = db.select().from(tasksProject).where(eq(tasksProject.orgId, org)).all();
        const projectById = new Map(projects.map((p) => [p.id, p]));
        const line = (t: TaskRow) => {
          const p = projectById.get(t.projectId);
          const col = p ? (columnsOf(p).find((c) => c.id === t.column)?.name ?? t.column) : t.column;
          return `- ${t.title} (${col}${t.dueDate ? `, ${cs ? "termín" : "due"} ${t.dueDate}` : ""}${t.priority !== "normal" ? `, ${t.priority}` : ""})`;
        };
        if (query !== undefined && !refs.length) {
          const q = `%${query.trim()}%`;
          const tasks = projects.length
            ? db
                .select()
                .from(tasksTask)
                .where(and(inArray(tasksTask.projectId, [...projectById.keys()]), like(tasksTask.title, q)))
                .limit(limit)
                .all()
            : [];
          const named = projects.filter((p) => p.name.toLowerCase().includes(query.trim().toLowerCase())).slice(0, limit);
          return [
            ...named.map((p) => ({ ref: `project:${p.id}`, title: `${cs ? "Projekt" : "Project"} ${p.name}`, facts: {}, text: "", link: null })),
            ...tasks.map((t) => ({ ref: `task:${t.id}`, title: `${cs ? "Úkol" : "Task"} ${t.title}`, facts: {}, text: "", link: null })),
          ].slice(0, limit);
        }
        const items: ContextItem[] = [];
        for (const ref of new Set(refs)) {
          const r = parseRef(ref);
          if (!r) continue;
          if (r.type === "task" && /^\d+$/.test(r.id)) {
            const t = db
              .select()
              .from(tasksTask)
              .where(eq(tasksTask.id, Number(r.id)))
              .get();
            const p = t && projectById.get(t.projectId);
            if (!t || !p) continue;
            const comments = db.select().from(tasksComment).where(eq(tasksComment.taskId, t.id)).all().slice(-3);
            const checklist = json<{ text: string; done: boolean }[]>(t.checklist, []);
            items.push({
              ref,
              title: `${cs ? "Úkol" : "Task"} ${t.title}`,
              facts: {
                [cs ? "projekt" : "project"]: p.name,
                [cs ? "stav" : "status"]: columnsOf(p).find((c) => c.id === t.column)?.name ?? t.column,
                [cs ? "priorita" : "priority"]: t.priority,
                [cs ? "začátek" : "start"]: t.startDate ?? iso(t.createdAt).slice(0, 10),
                [cs ? "termín" : "due"]: t.dueDate,
                [cs ? "štítky" : "labels"]: json<string[]>(t.labels, []).join(", ") || null,
              },
              text: [
                t.description.slice(0, 800),
                checklist.length ? checklist.map((c) => `[${c.done ? "x" : " "}] ${c.text}`).join("\n") : "",
                comments.length
                  ? `${cs ? "Komentáře" : "Comments"}:\n${comments.map((c) => `${iso(c.createdAt).slice(0, 10)}: ${c.text.slice(0, 300)}`).join("\n")}`
                  : "",
              ]
                .filter(Boolean)
                .join("\n\n"),
              link: { module: "tasks", page: "board", params: { projectId: p.id } },
            });
          } else if (r.type === "project" && /^\d+$/.test(r.id)) {
            const p = projectById.get(Number(r.id));
            if (!p) continue;
            const open = db
              .select()
              .from(tasksTask)
              .where(and(eq(tasksTask.projectId, p.id), isNull(tasksTask.completedAt), isNull(tasksTask.parentId)))
              .all()
              .sort((a, b) => (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999"));
            const dto = projectDto(p);
            items.push({
              ref,
              title: `${cs ? "Projekt" : "Project"} ${p.name}`,
              facts: { [cs ? "otevřené" : "open"]: dto.open, [cs ? "po termínu" : "overdue"]: dto.overdue, [cs ? "termín" : "due"]: p.dueDate },
              text: [p.description.slice(0, 600), open.slice(0, 15).map(line).join("\n")].filter(Boolean).join("\n\n"),
              link: { module: "tasks", page: "board", params: { projectId: p.id } },
            });
          } else if (projects.length) {
            // Any other record: the tasks linked to it.
            const linked = db
              .select()
              .from(tasksTask)
              .where(and(inArray(tasksTask.projectId, [...projectById.keys()]), or(like(tasksTask.links, `%"${ref}"%`))))
              .all()
              .filter((t) => json<string[]>(t.links, []).includes(ref));
            if (!linked.length) continue;
            items.push({
              ref,
              title: cs ? "Úkoly" : "Tasks",
              facts: { [cs ? "otevřené" : "open"]: linked.filter((t) => t.completedAt === null).length },
              text: linked.slice(0, 15).map(line).join("\n"),
              link: null,
            });
          }
        }
        return items;
      };

      ctx.privacy.handle("user", {
        export: (_call, userId) => {
          const created = db.select({ id: tasksTask.id }).from(tasksTask).where(eq(tasksTask.createdBy, userId)).all().length;
          const comments = db.select({ id: tasksComment.id }).from(tasksComment).where(eq(tasksComment.authorId, userId)).all().length;
          return created || comments ? { tasksCreated: created, comments } : undefined;
        },
        erase: (_call, userId) => {
          let anonymized = db.update(tasksTask).set({ createdBy: null }).where(eq(tasksTask.createdBy, userId)).run().changes;
          anonymized += db.update(tasksComment).set({ authorId: null }).where(eq(tasksComment.authorId, userId)).run().changes;
          anonymized += db.update(tasksProject).set({ ownerId: null }).where(eq(tasksProject.ownerId, userId)).run().changes;
          for (const t of db.select().from(tasksTask).all()) {
            const ids = json<number[]>(t.assigneeIds, []);
            if (ids.includes(userId)) {
              db.update(tasksTask)
                .set({ assigneeIds: JSON.stringify(ids.filter((i) => i !== userId)) })
                .where(eq(tasksTask.id, t.id))
                .run();
              anonymized++;
            }
          }
          return { anonymized };
        },
      });

      return {
        queries: {
          projects: (call, { includeArchived, divisionId }) =>
            db
              .select()
              .from(tasksProject)
              .where(
                and(
                  eq(tasksProject.orgId, orgOf(call)),
                  includeArchived ? undefined : eq(tasksProject.archived, false),
                  divisionId === undefined ? undefined : eq(tasksProject.divisionId, divisionId),
                ),
              )
              .all()
              .sort((a, b) => a.name.localeCompare(b.name))
              .map(projectDto),
          board: (call, { projectId }) => {
            const project = projectFor(call, projectId);
            const rows = db
              .select()
              .from(tasksTask)
              .where(eq(tasksTask.projectId, projectId))
              .all()
              .sort((a, b) => a.position - b.position || a.id - b.id);
            return { project: projectDto(project), tasks: taskDtos(rows) };
          },
          mine: (call) => {
            const projects = db
              .select()
              .from(tasksProject)
              .where(and(eq(tasksProject.orgId, orgOf(call)), eq(tasksProject.archived, false)))
              .all();
            if (!projects.length) return [];
            const rows = db
              .select()
              .from(tasksTask)
              .where(
                and(
                  inArray(
                    tasksTask.projectId,
                    projects.map((p) => p.id),
                  ),
                  isNull(tasksTask.completedAt),
                ),
              )
              .all()
              .filter((t) => json<number[]>(t.assigneeIds, []).includes(call.userId))
              .sort((a, b) => (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999") || a.id - b.id);
            return taskDtos(rows);
          },
          automation: automation.catalog,
          automationDue: automation.due,
          context: (call, input) => context(call, input),
          lookup: records.lookup,
          comments: (call, { taskId }) => {
            taskFor(call, taskId);
            return db
              .select()
              .from(tasksComment)
              .where(eq(tasksComment.taskId, taskId))
              .all()
              .map((c) => ({ id: c.id, taskId: c.taskId, authorId: c.authorId, text: c.text, createdAt: iso(c.createdAt) }));
          },
        },
        commands: {
          saveProject: async (call, { id, name, description, divisionId, ownerId, columns, startDate, dueDate, archived }) => {
            if (columns && new Set(columns.map((c) => c.id)).size !== columns.length) throw new OperationError(400, "column ids must be unique");
            const values = {
              name,
              ...(description === undefined ? {} : { description }),
              ...(divisionId === undefined ? {} : { divisionId }),
              ...(ownerId === undefined ? {} : { ownerId }),
              ...(columns ? { columns: JSON.stringify(columns) } : {}),
              ...(startDate === undefined ? {} : { startDate }),
              ...(dueDate === undefined ? {} : { dueDate }),
              ...(archived === undefined ? {} : { archived }),
            };
            if (id === undefined) {
              const row = db
                .insert(tasksProject)
                .values({ orgId: orgOf(call), ownerId: call.userId, columns: JSON.stringify(columns ?? DEFAULT_COLUMNS), createdAt: now(), ...values })
                .returning()
                .get();
              await changed(call, row.id);
              return projectDto(row);
            }
            const p = projectFor(call, id);
            await mayChangeProject(call, p);
            if (columns) {
              const kept = new Set(columns.map((c) => c.id));
              const stranded = db
                .select()
                .from(tasksTask)
                .where(eq(tasksTask.projectId, id))
                .all()
                .filter((t) => !kept.has(t.column));
              if (stranded.length) throw new OperationError(409, `${stranded.length} tasks are in a column that would disappear; move them first`);
            }
            const row = db.update(tasksProject).set(values).where(eq(tasksProject.id, id)).returning().get();
            await changed(call, id);
            return projectDto(row);
          },
          createTask: async (
            call,
            { projectId, parentId, column, title, description, priority, startDate, dueDate, assigneeIds, labels, checklist, links },
          ) => {
            const project = projectFor(call, projectId);
            const columns = columnsOf(project);
            if (parentId) {
              const parent = taskFor(call, parentId).task;
              if (parent.projectId !== projectId) throw new OperationError(400, "the parent is in another project");
              if (parent.parentId !== null) throw new OperationError(400, "subtasks can't have subtasks");
            }
            const col = column ?? columns[0]!.id;
            if (!columns.some((c) => c.id === col)) throw new OperationError(400, "no such column");
            const t = now();
            const start = startDate ?? (dueDate && dueDate < today(t) ? dueDate : today(t));
            checkDates(start, dueDate ?? null);
            const row = db
              .insert(tasksTask)
              .values({
                projectId,
                orgId: project.orgId,
                parentId: parentId ?? null,
                title,
                description: description ?? "",
                column: col,
                position: 0,
                priority: priority ?? "normal",
                startDate: start,
                dueDate: dueDate ?? null,
                assigneeIds: JSON.stringify(assigneeIds ?? []),
                labels: JSON.stringify(labels ?? []),
                checklist: JSON.stringify(checklist ?? []),
                links: JSON.stringify(links ?? []),
                createdBy: call.userId,
                createdAt: t,
                updatedAt: t,
                completedAt: col === doneColumn(project) ? t : null,
              })
              .returning()
              .get();
            if (!parentId) place(projectId, row.id, col, Number.MAX_SAFE_INTEGER);
            await changed(call, projectId);
            const created = reload(row.id);
            await ctx.emit(call, "created", facts(created, project));
            await announceAssignees(call, created, project, []);
            return taskDtos([created])[0]!;
          },
          updateTask: async (call, { id, title, description, priority, startDate, dueDate, assigneeIds, labels, checklist, links, blockedBy }) => {
            const { task, project } = taskFor(call, id);
            await mayChangeTask(call, task, project);
            // A due date moved before the start takes the start along; a start given after the due date is refused.
            const due = dueDate === undefined ? task.dueDate : dueDate;
            const stored = task.startDate ?? iso(task.createdAt).slice(0, 10);
            const start = startDate ?? (due !== null && due < stored ? due : undefined);
            if (start !== undefined) checkDates(start, due);
            if (blockedBy !== undefined) setBlockers(task, blockedBy);
            db.update(tasksTask)
              .set({
                ...(title === undefined ? {} : { title }),
                ...(description === undefined ? {} : { description }),
                ...(priority === undefined ? {} : { priority }),
                ...(start === undefined ? {} : { startDate: start }),
                ...(dueDate === undefined ? {} : { dueDate }),
                ...(assigneeIds === undefined ? {} : { assigneeIds: JSON.stringify(assigneeIds) }),
                ...(labels === undefined ? {} : { labels: JSON.stringify(labels) }),
                ...(checklist === undefined ? {} : { checklist: JSON.stringify(checklist) }),
                ...(links === undefined ? {} : { links: JSON.stringify(links) }),
                updatedAt: now(),
              })
              .where(eq(tasksTask.id, id))
              .run();
            await changed(call, project.id);
            const updated = reload(id);
            await announceAssignees(call, updated, project, json<number[]>(task.assigneeIds, []));
            return taskDtos([updated])[0]!;
          },
          moveTask: async (call, { id, column, position }) => {
            const { task, project } = taskFor(call, id);
            await mayChangeTask(call, task, project);
            if (!columnsOf(project).some((c) => c.id === column)) throw new OperationError(400, "no such column");
            await setColumn(call, task, project, column);
            if (task.parentId === null) place(project.id, id, column, position);
            await changed(call, project.id);
            return taskDtos([db.select().from(tasksTask).where(eq(tasksTask.id, id)).get()!])[0]!;
          },
          removeTask: async (call, { id }) => {
            const { task, project } = taskFor(call, id);
            await mayChangeTask(call, task, project);
            const gone = [
              id,
              ...db
                .select({ id: tasksTask.id })
                .from(tasksTask)
                .where(eq(tasksTask.parentId, id))
                .all()
                .map((r) => r.id),
            ];
            db.delete(tasksDependency).where(inArray(tasksDependency.taskId, gone)).run();
            db.delete(tasksDependency).where(inArray(tasksDependency.blockedBy, gone)).run();
            const removed =
              db.delete(tasksTask).where(eq(tasksTask.parentId, id)).run().changes + db.delete(tasksTask).where(eq(tasksTask.id, id)).run().changes;
            await changed(call, project.id);
            return { removed };
          },
          automate: automation.automate,
          addComment: async (call, { taskId, text }) => {
            const { project } = taskFor(call, taskId);
            const c = db.insert(tasksComment).values({ taskId, orgId: project.orgId, authorId: call.userId, text, createdAt: now() }).returning().get();
            await changed(call, project.id);
            await ctx.emit(call, "commented", { ...facts(reload(taskId), project), commentId: c.id, authorId: call.userId, text });
            return { id: c.id, taskId: c.taskId, authorId: c.authorId, text: c.text, createdAt: iso(c.createdAt) };
          },
          importTasks: async (call, { projectId, rows }) => {
            const project = projectFor(call, projectId);
            await mayChangeProject(call, project);
            const columns = columnsOf(project);
            const columnOf = (name?: string) =>
              columns.find((c) => c.id === name?.trim().toLowerCase() || c.name.toLowerCase() === name?.trim().toLowerCase())?.id ?? columns[0]!.id;
            const skipped: { row: number; reason: string }[] = [];
            let created = 0;
            const t = now();
            const imported: number[] = [];
            rows.forEach((r, i) => {
              const title = r.title.trim();
              if (!title) return skipped.push({ row: i + 2, reason: "no title" });
              // Dates as Excel writes them in Czech (d.m.yyyy) or ISO.
              const dueDate = readDate(r.dueDate);
              const startDate = readDate(r.startDate);
              if (dueDate === null) return skipped.push({ row: i + 2, reason: `unreadable date "${r.dueDate!.trim()}"` });
              if (startDate === null) return skipped.push({ row: i + 2, reason: `unreadable date "${r.startDate!.trim()}"` });
              const start = startDate ?? (dueDate && dueDate < today(t) ? dueDate : today(t));
              if (dueDate && start > dueDate) return skipped.push({ row: i + 2, reason: "starts after it's due" });
              const col = columnOf(r.column);
              const row = db
                .insert(tasksTask)
                .values({
                  projectId,
                  orgId: project.orgId,
                  title,
                  description: r.description ?? "",
                  column: col,
                  position: 10_000 + i,
                  startDate: start,
                  dueDate: dueDate ?? null,
                  labels: JSON.stringify(
                    (r.labels ?? "")
                      .split(/[,;]/)
                      .map((l) => l.trim())
                      .filter(Boolean)
                      .slice(0, 20),
                  ),
                  createdBy: call.userId,
                  createdAt: t,
                  updatedAt: t,
                  completedAt: col === doneColumn(project) ? t : null,
                })
                .returning({ id: tasksTask.id })
                .get();
              imported.push(row.id);
              created++;
            });
            for (const c of columns) {
              const inCol = db
                .select()
                .from(tasksTask)
                .where(and(eq(tasksTask.projectId, projectId), eq(tasksTask.column, c.id), isNull(tasksTask.parentId)))
                .all()
                .sort((a, b) => a.position - b.position);
              inCol.forEach((task, i) => db.update(tasksTask).set({ position: i }).where(eq(tasksTask.id, task.id)).run());
            }
            await changed(call, projectId);
            for (const id of imported) await ctx.emit(call, "created", facts(reload(id), project));
            return { created, skipped };
          },
        },
      };
    },
  });
}

export const tasksServer = createTasksServer();
