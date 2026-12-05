import { OperationError } from "@hakeee/module-host";
import { defineServerModule, type Caller } from "@hakeee/module-host/server";
import { iso, isoOrNull, json, resolveOptions, type ModuleOptions } from "@hakeee/module-kit";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { fileURLToPath } from "node:url";
import { DEFAULT_COLUMNS, tasksContract, type Project, type Task } from "./contract.js";
import * as schema from "./schema.js";

const { tasksProject, tasksTask, tasksComment } = schema;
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
        if (done && task.completedAt === null) await ctx.emit(call, "completed", { taskId: task.id, projectId: project.id, orgId: project.orgId });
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
            return taskDtos([db.select().from(tasksTask).where(eq(tasksTask.id, row.id)).get()!])[0]!;
          },
          updateTask: async (call, { id, title, description, priority, startDate, dueDate, assigneeIds, labels, checklist, links }) => {
            const { task, project } = taskFor(call, id);
            await mayChangeTask(call, task, project);
            // A due date moved before the start takes the start along; a start given after the due date is refused.
            const due = dueDate === undefined ? task.dueDate : dueDate;
            const stored = task.startDate ?? iso(task.createdAt).slice(0, 10);
            const start = startDate ?? (due !== null && due < stored ? due : undefined);
            if (start !== undefined) checkDates(start, due);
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
            return taskDtos([db.select().from(tasksTask).where(eq(tasksTask.id, id)).get()!])[0]!;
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
            const removed =
              db.delete(tasksTask).where(eq(tasksTask.parentId, id)).run().changes + db.delete(tasksTask).where(eq(tasksTask.id, id)).run().changes;
            await changed(call, project.id);
            return { removed };
          },
          addComment: async (call, { taskId, text }) => {
            const { project } = taskFor(call, taskId);
            const c = db.insert(tasksComment).values({ taskId, orgId: project.orgId, authorId: call.userId, text, createdAt: now() }).returning().get();
            await changed(call, project.id);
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
              db.insert(tasksTask)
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
                .run();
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
            return { created, skipped };
          },
        },
      };
    },
  });
}

export const tasksServer = createTasksServer();
