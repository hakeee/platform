import { component, defineContract } from "@hakeee/module-host";
import { automateCommand, automationDueQuery, automationQuery } from "@hakeee/module-kit/automation";
import { contextQuery } from "@hakeee/module-kit/knowledge";
import { lookupQuery } from "@hakeee/module-kit/records";
import { z } from "zod";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const priority = z.enum(["low", "normal", "high", "urgent"]);
export const column = z.object({ id: z.string().regex(/^[a-z0-9-]{1,30}$/), name: z.string().trim().min(1).max(60) });
/** The board a new project starts with. The last column means done. */
export const DEFAULT_COLUMNS = [
  { id: "todo", name: "To do" },
  { id: "doing", name: "In progress" },
  { id: "done", name: "Done" },
] as const;

export const projectDto = z.object({
  id: z.number(),
  divisionId: z.number().nullable(),
  name: z.string(),
  description: z.string(),
  ownerId: z.number().nullable(),
  columns: z.array(column),
  startDate: z.string().nullable(),
  dueDate: z.string().nullable(),
  archived: z.boolean(),
  /** Open (not done) tasks, and those past their due date. */
  open: z.number(),
  overdue: z.number(),
});
export type Project = z.infer<typeof projectDto>;

export const checklistItem = z.object({ text: z.string().trim().min(1).max(300), done: z.boolean() });

export const taskDto = z.object({
  id: z.number(),
  projectId: z.number(),
  parentId: z.number().nullable(),
  title: z.string(),
  description: z.string(),
  column: z.string(),
  position: z.number(),
  priority,
  /** When work starts: given, or the day the task was created. Never after `dueDate`. */
  startDate: z.string(),
  dueDate: z.string().nullable(),
  assigneeIds: z.array(z.number()),
  labels: z.array(z.string()),
  checklist: z.array(checklistItem),
  /** Other records by reference (`client:4`, `invoice:12`). */
  links: z.array(z.string()),
  createdBy: z.number().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  completedAt: z.string().nullable(),
  /** Subtasks done / all. */
  subtasks: z.object({ done: z.number(), total: z.number() }),
  /** Tasks of the same project that must be done first. */
  blockedBy: z.array(z.number()),
});
export type Task = z.infer<typeof taskDto>;

/** Props of the "my tasks" list, for an app's home page or dashboard. */
export interface MyTasksProps {
  /** At most this many, soonest due first. Default 10. */
  limit?: number;
}

export const commentDto = z.object({ id: z.number(), taskId: z.number(), authorId: z.number().nullable(), text: z.string(), createdAt: z.string() });

const taskFields = {
  title: z.string().trim().min(1).max(200),
  description: z.string().max(20_000).optional(),
  priority: priority.optional(),
  /** Default the day it's created. With a due date, not after it (400). */
  startDate: isoDate.optional(),
  dueDate: isoDate.nullable().optional(),
  assigneeIds: z.array(z.number()).max(20).optional(),
  labels: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  checklist: z.array(checklistItem).max(100).optional(),
  links: z
    .array(
      z
        .string()
        .regex(/^[a-z][a-z0-9-]*:.+$/)
        .max(120),
    )
    .max(20)
    .optional(),
};

/** What every task event says about the task, for rules' conditions and placeholders. */
export const taskFacts = z.object({
  orgId: z.number(),
  taskId: z.number(),
  /** `task:<id>`, for linking and for actions on it. */
  ref: z.string(),
  projectId: z.number(),
  project: z.string(),
  title: z.string(),
  column: z.string(),
  priority,
  dueDate: z.string().nullable(),
  assigneeIds: z.array(z.number()),
  labels: z.array(z.string()),
  links: z.array(z.string()),
  createdBy: z.number().nullable(),
  /** When it happened (ms), so the same change delivered twice runs a rule once. */
  at: z.number(),
});
export type TaskFacts = z.infer<typeof taskFacts>;

/**
 * Projects and their tasks, kept simple: a kanban board per project (columns
 * are data), one level of subtasks, checklists, labels, comments, and links to
 * records in other modules. People change tasks they created or are assigned
 * to, and projects they own; `tasks:manageAll` changes anything in the org.
 */
export const tasksContract = defineContract({
  id: "tasks",
  version: 2,
  actions: ["manageAll"],
  queries: {
    projects: { input: z.object({ includeArchived: z.boolean().optional(), divisionId: z.number().optional() }), output: z.array(projectDto), vault: false },
    board: { input: z.object({ projectId: z.number() }), output: z.object({ project: projectDto, tasks: z.array(taskDto) }), vault: false },
    /** Open tasks assigned to the caller in this org, soonest due first. */
    mine: { input: z.object({}), output: z.array(taskDto), vault: false },
    comments: { input: z.object({ taskId: z.number() }), output: z.array(commentDto), vault: false },
    /**
     * For AI conversations (`createAiServer({ context: [tasksContract] })`): a task (`task:<id>`: status,
     * dates, description, checklist, latest comments), a project (`project:<id>`: its open tasks), or the
     * tasks linked to any other record (`client:4`); with `query`, tasks and projects by name.
     */
    context: contextQuery,
    /** Projects and tasks by name, for pickers elsewhere (rules, the assistant) and their labels (`@hakeee/module-kit/records`). */
    lookup: lookupQuery,
    /** For rules (`createRulesServer({ automation: [tasksContract] })`): task events, due dates, and actions on tasks. */
    automation: automationQuery,
    automationDue: automationDueQuery,
  },
  commands: {
    saveProject: {
      input: z.object({
        id: z.number().optional(),
        name: z.string().trim().min(1).max(200),
        description: z.string().max(20_000).optional(),
        divisionId: z.number().nullable().optional(),
        ownerId: z.number().nullable().optional(),
        columns: z.array(column).min(2).max(12).optional(),
        startDate: isoDate.nullable().optional(),
        dueDate: isoDate.nullable().optional(),
        archived: z.boolean().optional(),
      }),
      output: projectDto,
      vault: false,
    },
    createTask: {
      input: z.object({ projectId: z.number(), parentId: z.number().nullable().optional(), column: z.string().optional(), ...taskFields }),
      output: taskDto,
      vault: false,
    },
    /** `blockedBy`: tasks of the same project to finish first (no loops: 400). */
    updateTask: {
      input: z.object({ id: z.number(), ...taskFields, title: taskFields.title.optional(), blockedBy: z.array(z.number()).max(20).optional() }),
      output: taskDto,
      vault: false,
    },
    /** To a column and a place in it (0 = top). Moving into the last column completes the task. */
    moveTask: { input: z.object({ id: z.number(), column: z.string(), position: z.number().int().min(0) }), output: taskDto, vault: false },
    removeTask: { input: z.object({ id: z.number() }), output: z.object({ removed: z.number() }), vault: false },
    addComment: { input: z.object({ taskId: z.number(), text: z.string().trim().min(1).max(10_000) }), output: commentDto, vault: false },
    /** Rows from a spreadsheet (parse with @hakeee/export's `parseCsv` + `recordsFrom`); unknown columns go to the first one. */
    importTasks: {
      input: z.object({
        projectId: z.number(),
        rows: z
          .array(
            z.object({
              title: z.string().max(200),
              description: z.string().max(20_000).optional(),
              column: z.string().max(60).optional(),
              startDate: z.string().max(20).optional(),
              dueDate: z.string().max(20).optional(),
              labels: z.string().max(400).optional(),
            }),
          )
          .max(2000),
      }),
      output: z.object({ created: z.number(), skipped: z.array(z.object({ row: z.number(), reason: z.string() })) }),
      vault: false,
    },
    /** Rules' actions: create a task, comment, assign, move, complete. */
    automate: automateCommand,
  },
  pages: {
    /** Projects of the org, with open and overdue counts. From `@hakeee/module-tasks/web`. */
    projects: { path: "/tasks", params: z.object({}) },
    /** One project's kanban board, with task details. */
    board: { path: "/tasks/projects/:projectId", params: z.object({ projectId: z.coerce.number().int().positive() }) },
  },
  components: {
    /** The caller's open tasks, soonest due first, linking to their boards. */
    MyTasks: component<MyTasksProps>(),
  },
  events: {
    changed: { payload: z.object({ projectId: z.number() }), live: true, invalidates: ["projects", "board", "mine", "comments"] },
    /** A task was created (also by import). */
    created: taskFacts,
    /** Someone was added to a task's assignees (`assigneeId`), also when it's created with them. */
    assigned: taskFacts.extend({ assigneeId: z.number(), by: z.number() }),
    /** A task went to another column (`from` → `column`). */
    moved: taskFacts.extend({ from: z.string(), by: z.number() }),
    /** Someone commented on a task. */
    commented: taskFacts.extend({ commentId: z.number(), authorId: z.number(), text: z.string() }),
    /** A task reached the last column. */
    completed: taskFacts.extend({ by: z.number() }),
    /** The last open task a task waited for was completed: it can start. */
    unblocked: taskFacts.extend({ by: z.number() }),
  },
});
