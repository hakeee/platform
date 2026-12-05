import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const tasksProject = sqliteTable(
  "tasks_project",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    orgId: integer("org_id").notNull().default(0),
    divisionId: integer("division_id"),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    ownerId: integer("owner_id"),
    columns: text("columns").notNull(),
    startDate: text("start_date"),
    dueDate: text("due_date"),
    archived: integer("archived", { mode: "boolean" }).notNull().default(false),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("tasks_project_org_idx").on(t.orgId)],
);

export const tasksTask = sqliteTable(
  "tasks_task",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    projectId: integer("project_id")
      .notNull()
      .references(() => tasksProject.id, { onDelete: "cascade" }),
    orgId: integer("org_id").notNull(),
    parentId: integer("parent_id"),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    column: text("column").notNull(),
    position: integer("position").notNull().default(0),
    priority: text("priority", { enum: ["low", "normal", "high", "urgent"] })
      .notNull()
      .default("normal"),
    /** When work starts (ISO date); set to the creation day when not given. */
    startDate: text("start_date"),
    dueDate: text("due_date"),
    assigneeIds: text("assignee_ids").notNull().default("[]"),
    labels: text("labels").notNull().default("[]"),
    checklist: text("checklist").notNull().default("[]"),
    links: text("links").notNull().default("[]"),
    createdBy: integer("created_by"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    completedAt: integer("completed_at"),
  },
  (t) => [index("tasks_task_project_idx").on(t.projectId), index("tasks_task_parent_idx").on(t.parentId)],
);

export const tasksComment = sqliteTable(
  "tasks_comment",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    taskId: integer("task_id")
      .notNull()
      .references(() => tasksTask.id, { onDelete: "cascade" }),
    orgId: integer("org_id").notNull(),
    authorId: integer("author_id"),
    text: text("text").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("tasks_comment_task_idx").on(t.taskId)],
);
