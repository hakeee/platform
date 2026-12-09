import { parseCsv, recordsFrom } from "@hakeee/export";
import { defineServerModule } from "@hakeee/module-host/server";
import { createTestHost } from "@hakeee/testing";
import { describe, expect, it } from "vitest";
import { tasksContract } from "./contract.js";
import { createTasksServer } from "./server.js";

const authorize = async (caller: { userId: number }, action: string) => action !== "tasks:manageAll" || caller.userId === 1;
const completed: number[] = [];
const unblocked: number[] = [];
const listener = defineServerModule({
  id: "listener",
  requires: [tasksContract],
  setup: (ctx) => {
    ctx.on(tasksContract, "completed", (_call, p) => void completed.push(p.taskId));
    ctx.on(tasksContract, "unblocked", (_call, p) => void unblocked.push(p.taskId));
  },
});

function setup() {
  const now = Date.UTC(2026, 10, 30);
  const t = createTestHost([createTasksServer({ now: () => now }), listener], { authorize: authorize as never });
  return { ...t, tasks: t.host.client(tasksContract) };
}

describe("tasks", () => {
  it("runs a kanban board: create, order, move, complete", async () => {
    completed.length = 0;
    const { tasks, as } = setup();
    const project = await tasks.commands.saveProject(as(2, 1), { name: "Seminar in March" });
    expect(project.columns.map((c) => c.id)).toEqual(["todo", "doing", "done"]);
    const a = await tasks.commands.createTask(as(2, 1), { projectId: project.id, title: "Book the hall", assigneeIds: [3], dueDate: "2026-11-20" });
    const b = await tasks.commands.createTask(as(2, 1), { projectId: project.id, title: "Print flyers" });
    await tasks.commands.moveTask(as(2, 1), { id: b.id, column: "todo", position: 0 });
    let board = await tasks.queries.board(as(3, 1), { projectId: project.id });
    expect(board.tasks.map((t) => [t.title, t.position])).toEqual([
      ["Print flyers", 0],
      ["Book the hall", 1],
    ]);
    expect(board.project).toMatchObject({ open: 2, overdue: 1 });

    expect((await tasks.queries.mine(as(3, 1), {})).map((t) => t.title)).toEqual(["Book the hall"]);
    await tasks.commands.moveTask(as(3, 1), { id: a.id, column: "done", position: 0 });
    expect(completed).toEqual([a.id]);
    board = await tasks.queries.board(as(3, 1), { projectId: project.id });
    expect(board.tasks.find((t) => t.id === a.id)?.completedAt).not.toBeNull();
    expect(await tasks.queries.mine(as(3, 1), {})).toEqual([]);
  });

  it("allows one level of subtasks and counts them", async () => {
    const { tasks, as } = setup();
    const project = await tasks.commands.saveProject(as(2, 1), { name: "P" });
    const parent = await tasks.commands.createTask(as(2, 1), { projectId: project.id, title: "Parent" });
    const sub = await tasks.commands.createTask(as(2, 1), { projectId: project.id, parentId: parent.id, title: "Sub", column: "done" });
    await expect(tasks.commands.createTask(as(2, 1), { projectId: project.id, parentId: sub.id, title: "Too deep" })).rejects.toThrow(/subtasks/);
    const board = await tasks.queries.board(as(2, 1), { projectId: project.id });
    expect(board.tasks.find((t) => t.id === parent.id)?.subtasks).toEqual({ done: 1, total: 1 });
    expect(await tasks.commands.removeTask(as(2, 1), { id: parent.id })).toEqual({ removed: 2 });
  });

  it("limits changes to creators, assignees, owners and managers, and keeps orgs apart", async () => {
    const { tasks, as } = setup();
    const project = await tasks.commands.saveProject(as(2, 1), { name: "P" });
    const t = await tasks.commands.createTask(as(2, 1), { projectId: project.id, title: "T" });
    await expect(tasks.commands.updateTask(as(3, 1), { id: t.id, title: "Mine now" })).rejects.toThrow(/only its creator/);
    await expect(tasks.commands.saveProject(as(3, 1), { id: project.id, name: "X" })).rejects.toThrow(/owner/);
    expect((await tasks.commands.updateTask(as(1, 1), { id: t.id, title: "By a manager" })).title).toBe("By a manager");
    await expect(tasks.queries.board(as(2, 2), { projectId: project.id })).rejects.toThrow(/no such project/);
    await expect(
      tasks.commands.saveProject(as(2, 1), {
        id: project.id,
        name: "P",
        columns: [
          { id: "a", name: "A" },
          { id: "b", name: "B" },
        ],
      }),
    ).rejects.toThrow(/would disappear/);
  });

  it("starts tasks on the day they're made unless told, never after they're due", async () => {
    const { tasks, as } = setup();
    const project = await tasks.commands.saveProject(as(2, 1), { name: "Plan" });
    const plain = await tasks.commands.createTask(as(2, 1), { projectId: project.id, title: "Plain" });
    expect(plain.startDate).toBe("2026-11-30");
    const late = await tasks.commands.createTask(as(2, 1), { projectId: project.id, title: "Already late", dueDate: "2026-11-20" });
    expect(late.startDate).toBe("2026-11-20");
    const planned = await tasks.commands.createTask(as(2, 1), { projectId: project.id, title: "Planned", startDate: "2026-12-07", dueDate: "2026-12-11" });
    expect([planned.startDate, planned.dueDate]).toEqual(["2026-12-07", "2026-12-11"]);
    await expect(
      tasks.commands.createTask(as(2, 1), { projectId: project.id, title: "Backwards", startDate: "2026-12-12", dueDate: "2026-12-11" }),
    ).rejects.toThrow(/start date is after/);

    // Dragged on a timeline: both dates move.
    const moved = await tasks.commands.updateTask(as(2, 1), { id: planned.id, startDate: "2026-12-14", dueDate: "2026-12-18" });
    expect([moved.startDate, moved.dueDate]).toEqual(["2026-12-14", "2026-12-18"]);
    await expect(tasks.commands.updateTask(as(2, 1), { id: planned.id, startDate: "2026-12-19" })).rejects.toThrow(/start date is after/);
    // A due date moved before the start takes the start along.
    expect(await tasks.commands.updateTask(as(2, 1), { id: planned.id, dueDate: "2026-12-10" })).toMatchObject({
      startDate: "2026-12-10",
      dueDate: "2026-12-10",
    });
  });

  it("imports tasks from a Czech Excel CSV", async () => {
    const { tasks, as } = setup();
    const project = await tasks.commands.saveProject(as(2, 1), { name: "Import" });
    const csv =
      "Název;Stav;Termín;Štítky\r\nObjednat kužely;In progress;1.12.2026;nákup, hala\r\n;todo;;\r\nZaplatit nájem;Done;31. 12. 2026;\r\nŠpatné datum;;zítra;\r\n";
    const { records } = recordsFrom(parseCsv(csv), {
      title: ["název", "title"],
      column: ["stav", "status"],
      dueDate: ["termín", "due"],
      labels: ["štítky", "labels"],
    });
    const result = await tasks.commands.importTasks(as(2, 1), { projectId: project.id, rows: records });
    expect(result).toEqual({
      created: 2,
      skipped: [
        { row: 3, reason: "no title" },
        { row: 5, reason: 'unreadable date "zítra"' },
      ],
    });
    const board = await tasks.queries.board(as(2, 1), { projectId: project.id });
    expect(board.tasks.map((t) => [t.title, t.column, t.dueDate, t.labels])).toEqual([
      ["Objednat kužely", "doing", "2026-12-01", ["nákup", "hala"]],
      ["Zaplatit nájem", "done", "2026-12-31", []],
    ]);
  });
});

describe("dependencies", () => {
  it("lets a task wait for others of its project, refuses loops, and says when it can start", async () => {
    const { tasks, as } = setup();
    unblocked.length = 0;
    const p = await tasks.commands.saveProject(as(1, 1), { name: "Seminar" });
    const other = await tasks.commands.saveProject(as(1, 1), { name: "Other" });
    const [hall, poster, print, stray] = await Promise.all(
      ["Book the hall", "Design the poster", "Print posters"]
        .map((title) => tasks.commands.createTask(as(1, 1), { projectId: p.id, title }))
        .concat(tasks.commands.createTask(as(1, 1), { projectId: other.id, title: "Elsewhere" })),
    );
    expect((await tasks.commands.updateTask(as(1, 1), { id: print!.id, blockedBy: [poster!.id, hall!.id] })).blockedBy).toEqual(
      [hall!.id, poster!.id].sort((a, b) => a - b),
    );
    await tasks.commands.updateTask(as(1, 1), { id: poster!.id, blockedBy: [hall!.id] });
    await expect(tasks.commands.updateTask(as(1, 1), { id: hall!.id, blockedBy: [print!.id] })).rejects.toThrow(/wait for each other/);
    await expect(tasks.commands.updateTask(as(1, 1), { id: hall!.id, blockedBy: [hall!.id] })).rejects.toThrow(/itself/);
    await expect(tasks.commands.updateTask(as(1, 1), { id: hall!.id, blockedBy: [stray!.id] })).rejects.toThrow(/its project/);

    await tasks.commands.moveTask(as(1, 1), { id: hall!.id, column: "done", position: 0 });
    // Poster waited only for the hall; print still waits for the poster.
    expect(unblocked).toEqual([poster!.id]);
    await tasks.commands.moveTask(as(1, 1), { id: poster!.id, column: "done", position: 0 });
    expect(unblocked).toEqual([poster!.id, print!.id]);

    await tasks.commands.removeTask(as(1, 1), { id: poster!.id });
    expect((await tasks.queries.board(as(1, 1), { projectId: p.id })).tasks.find((t) => t.id === print!.id)!.blockedBy).toEqual([hall!.id]);
  });
});
