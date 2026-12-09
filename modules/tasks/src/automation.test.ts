import { defineServerModule } from "@hakeee/module-host/server";
import { createTestHost } from "@hakeee/testing";
import { describe, expect, it } from "vitest";
import { tasksContract } from "./contract.js";
import { createTasksServer } from "./server.js";

const heard: { event: string; payload: Record<string, unknown> }[] = [];
const listener = defineServerModule({
  id: "listener",
  requires: [tasksContract],
  setup: (ctx) => {
    for (const event of ["created", "assigned", "moved", "commented", "completed"] as const)
      ctx.on(tasksContract, event, (_call, payload) => void heard.push({ event, payload: payload as Record<string, unknown> }));
  },
});

function setup() {
  heard.length = 0;
  const now = Date.UTC(2026, 11, 7);
  const t = createTestHost([createTasksServer({ now: () => now }), listener]);
  return { ...t, tasks: t.host.client(tasksContract) };
}

describe("tasks for rules", () => {
  it("tells rules what happens to tasks, with the task's facts", async () => {
    const { tasks, as } = setup();
    const project = await tasks.commands.saveProject(as(2, 1), { name: "Seminar" });
    const task = await tasks.commands.createTask(as(2, 1), { projectId: project.id, title: "Book the hall", assigneeIds: [3], links: ["client:4"] });
    await tasks.commands.updateTask(as(2, 1), { id: task.id, assigneeIds: [3, 4] });
    await tasks.commands.moveTask(as(3, 1), { id: task.id, column: "doing", position: 0 });
    await tasks.commands.addComment(as(4, 1), { taskId: task.id, text: "Booked!" });
    await tasks.commands.moveTask(as(3, 1), { id: task.id, column: "done", position: 0 });
    expect(heard.map((h) => h.event)).toEqual(["created", "assigned", "assigned", "moved", "commented", "moved", "completed"]);
    expect(heard[0]!.payload).toMatchObject({
      orgId: 1,
      ref: `task:${task.id}`,
      project: "Seminar",
      title: "Book the hall",
      column: "To do",
      links: ["client:4"],
    });
    expect(heard.filter((h) => h.event === "assigned").map((h) => h.payload.assigneeId)).toEqual([3, 4]);
    expect(heard[3]!.payload).toMatchObject({ from: "To do", column: "In progress", by: 3 });
    expect(heard[4]!.payload).toMatchObject({ text: "Booked!", authorId: 4 });
  });

  it("describes its triggers and actions; projects and tasks are looked up by name, in the caller's org", async () => {
    const { tasks, as } = setup();
    await tasks.commands.saveProject(as(2, 1), { name: "Seminar" });
    await tasks.commands.saveProject(as(2, 2), { name: "Other company" });
    const catalog = await tasks.queries.automation(as(2, 1), { language: "cs" });
    expect(catalog.triggers.map((t) => t.key)).toEqual(["created", "assigned", "moved", "commented", "completed", "unblocked", "due"]);
    expect(catalog.triggers.find((t) => t.key === "due")).toMatchObject({ kind: "date", label: "Termín úkolu (nedokončené úkoly)" });
    expect(catalog.actions.map((a) => a.key)).toEqual(["create", "comment", "assign", "move", "complete"]);
    expect(catalog.actions[0]!.params[0]).toMatchObject({ key: "project", kind: "number", ref: "project" });
    const fields = catalog.triggers.find((t) => t.key === "moved")!.fields;
    expect(fields.find((f) => f.path === "projectId")).toMatchObject({ kind: "number", ref: "project" });
    expect(fields.find((f) => f.path === "from")!.choices!.length).toBeGreaterThan(1);
    expect(fields.find((f) => f.path === "priority")!.choices!.map((c) => c.label)).toEqual(["Nízká", "Normální", "Vysoká", "Naléhavá"]);

    const seminar = (await tasks.queries.projects(as(2, 1), {}))[0]!;
    const task = await tasks.commands.createTask(as(2, 1), { projectId: seminar.id, title: "Book the hall" });
    expect(await tasks.queries.lookup(as(2, 1), { query: "semi", language: "cs" })).toEqual([
      { ref: `project:${seminar.id}`, typeLabel: "Projekt", label: "Seminar" },
    ]);
    expect(await tasks.queries.lookup(as(2, 1), { type: "task", query: "hall" })).toEqual([
      { ref: `task:${task.id}`, typeLabel: "Task", label: "Book the hall", hint: "Seminar" },
    ]);
    expect(await tasks.queries.lookup(as(2, 2), { refs: [`project:${seminar.id}`, `task:${task.id}`] })).toEqual([]);
  });

  it("acts on tasks as the automation account", async () => {
    const { tasks, as } = setup();
    const project = await tasks.commands.saveProject(as(2, 1), { name: "Seminar" });
    const input = { payload: {}, language: "en", ruleId: 1 };
    const { result } = await tasks.commands.automate(as(9, 1), {
      ...input,
      action: "create",
      params: { project: String(project.id), title: "Follow up", assignees: [3], dueInDays: "3", link: "client:4" },
    });
    expect(result).toMatchObject({ ref: expect.stringMatching(/^task:\d+$/), title: "Follow up" });
    const ref = String(result!.ref);
    await tasks.commands.automate(as(9, 1), { ...input, action: "comment", params: { task: ref, text: "From a rule" } });
    await tasks.commands.automate(as(9, 1), { ...input, action: "assign", params: { task: ref, people: "4" } });
    await tasks.commands.automate(as(9, 1), { ...input, action: "move", params: { task: ref, column: "in progress" } });
    let [task] = (await tasks.queries.board(as(2, 1), { projectId: project.id })).tasks;
    expect(task).toMatchObject({ dueDate: "2026-12-10", assigneeIds: [3, 4], links: ["client:4"], column: "doing", createdBy: 9 });
    expect((await tasks.queries.comments(as(2, 1), { taskId: task!.id })).map((c) => c.text)).toEqual(["From a rule"]);
    await tasks.commands.automate(as(9, 1), { ...input, action: "complete", params: { task: ref } });
    [task] = (await tasks.queries.board(as(2, 1), { projectId: project.id })).tasks;
    expect(task!.completedAt).not.toBeNull();
    await expect(tasks.commands.automate(as(9, 1), { ...input, action: "move", params: { task: ref, column: "Nowhere" } })).rejects.toThrow(/no column/);
    await expect(tasks.commands.automate(as(9, 2), { ...input, action: "comment", params: { task: ref, text: "x" } })).rejects.toThrow(/no such project/);
  });

  it("finds open tasks due on dates, in the caller's org", async () => {
    const { tasks, as } = setup();
    const project = await tasks.commands.saveProject(as(2, 1), { name: "Seminar" });
    await tasks.commands.createTask(as(2, 1), { projectId: project.id, title: "Due", dueDate: "2026-12-09", startDate: "2026-12-01" });
    const done = await tasks.commands.createTask(as(2, 1), { projectId: project.id, title: "Done", dueDate: "2026-12-09", startDate: "2026-12-01" });
    await tasks.commands.moveTask(as(2, 1), { id: done.id, column: "done", position: 0 });
    expect((await tasks.queries.automationDue(as(9, 1), { trigger: "due", dates: ["2026-12-09"] })).map((p) => [p.title, p.date])).toEqual([
      ["Due", "2026-12-09"],
    ]);
    expect(await tasks.queries.automationDue(as(9, 2), { trigger: "due", dates: ["2026-12-09"] })).toEqual([]);
  });

  it("tells AI about a task, a project, and the tasks linked to a record", async () => {
    const { tasks, as } = setup();
    const project = await tasks.commands.saveProject(as(2, 1), { name: "Seminar", description: "March seminar in Brno" });
    const task = await tasks.commands.createTask(as(2, 1), {
      projectId: project.id,
      title: "Book the hall",
      description: "Two rooms",
      dueDate: "2026-12-20",
      links: ["client:4"],
      checklist: [{ text: "Call", done: true }],
    });
    await tasks.commands.addComment(as(3, 1), { taskId: task.id, text: "Hall B is free" });
    const items = await tasks.queries.context(as(2, 1), { refs: [`task:${task.id}`, `project:${project.id}`, "client:4", "client:5"], language: "en" });
    expect(items.map((i) => [i.ref, i.title])).toEqual([
      [`task:${task.id}`, "Task Book the hall"],
      [`project:${project.id}`, "Project Seminar"],
      ["client:4", "Tasks"],
    ]);
    expect(items[0]!.facts).toMatchObject({ project: "Seminar", status: "To do", due: "2026-12-20" });
    expect(items[0]!.text).toContain("[x] Call");
    expect(items[0]!.text).toContain("Hall B is free");
    expect(items[1]!.text).toContain("- Book the hall (To do, due 2026-12-20)");
    expect(items[2]!.text).toBe("- Book the hall (To do, due 2026-12-20)");
    expect((await tasks.queries.context(as(2, 1), { query: "hall", language: "cs" })).map((i) => i.title)).toEqual(["Úkol Book the hall"]);
    expect(await tasks.queries.context(as(2, 2), { refs: [`task:${task.id}`], language: "en" })).toEqual([]);
  });
});
