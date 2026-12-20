import { button, byLabel, click, mountWeb, submit, type, unmountWeb, until } from "@hakeee/testing/web";
import { defineContract } from "@hakeee/module-host";
import { createWebHost, memoryHistory, webModule } from "@hakeee/module-host/web";
import { createTestHost } from "@hakeee/testing";
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { tasksContract } from "./contract.js";
import { createTasksServer } from "./server.js";
import { tasksWeb } from "./web.js";

// An app's home page showing MyTasks.
const homeContract = defineContract({ id: "home", version: 1, pages: { home: { path: "/", params: z.object({}) } } });
const home = webModule({ contract: homeContract, requires: [tasksContract] });
const homeWeb = home.define({ pages: { home: () => <home.Component of={tasksContract.components.MyTasks} /> } });

// Only user 3 manages everything; users 1 and 2 change what they own, created or are assigned to.
const authorize = async (caller: { userId: number }, action: string) => action !== "tasks:manageAll" || caller.userId === 3;

afterEach(() => {
  unmountWeb();
  window.localStorage.clear(); // the chosen view and grouping are remembered per browser
});

function setup(path: string, userId = 1) {
  const t = createTestHost([createTasksServer()], { authorize: authorize as never });
  const tasks = t.host.client(tasksContract);
  const web = mountWeb(t, {
    serve: [tasksContract],
    modules: [homeWeb, tasksWeb],
    path,
    language: "cs",
    userId,
    access: (caller, action) => action !== "tasks:manageAll" || caller.userId === 3,
  });
  return { ...t, tasks, history: web.history, actAs: (id: number) => web.actAs(id), remount: () => web.remount(), open: web.open };
}

// The task sheet renders in a portal, so look in the whole body.
const text = () => document.body.textContent ?? "";
const column = (id: string) => document.querySelector<HTMLElement>(`[data-column="${id}"]`)!;
const card = (id: number) => document.querySelector<HTMLElement>(`[data-task="${id}"]`);

describe("tasks web", () => {
  it("creates a project with Czech columns and moves tasks across the board", async () => {
    const { tasks, as, history } = setup("/tasks");
    await until(() => expect(text()).toContain("Zatím žádné projekty."));

    await type(byLabel("Název projektu"), "Jarní kurz");
    await submit(byLabel("Název projektu"));
    await until(() => expect(text()).toContain("Jarní kurz"));
    expect(text()).toContain("0 otevřených");
    const [project] = await tasks.queries.projects(as(1, 1), {});
    expect(project!.columns.map((c) => c.name)).toEqual(["K udělání", "Rozpracováno", "Hotovo"]);

    await click(document.querySelector(`[data-project="${project!.id}"] a`)!);
    expect(history.entries.at(-1)).toBe(`/tasks/projects/${project!.id}`);
    await until(() => expect(column("todo").textContent).toContain("žádné úkoly"));

    await type(byLabel("Nový úkol ve sloupci K udělání"), "Objednat haly");
    await submit(byLabel("Nový úkol ve sloupci K udělání"));
    await until(() => expect(column("todo").textContent).toContain("Objednat haly"));
    expect(column("todo").textContent).toContain("1 úkol");
    const id = (await tasks.queries.board(as(1, 1), { projectId: project!.id })).tasks[0]!.id;

    await click(button("Přesunout do Rozpracováno", card(id)!));
    await until(() => expect(column("doing").textContent).toContain("Objednat haly"));
    await click(button("Přesunout do Hotovo", card(id)!));
    await until(() => expect(column("done").textContent).toContain("Objednat haly"));
    expect((await tasks.queries.board(as(1, 1), { projectId: project!.id })).tasks[0]!.completedAt).not.toBeNull();
  });

  it("drags a card onto another column", async () => {
    const { tasks, as, open } = setup("/tasks");
    const project = await tasks.commands.saveProject(as(1, 1), { name: "Sezóna" });
    const task = await tasks.commands.createTask(as(1, 1), { projectId: project.id, title: "Plakát" });
    open(`/tasks/projects/${project.id}`);
    await until(() => expect(card(task.id)).toBeTruthy());
    // One transfer object carries the card from dragstart to drop, as in a browser.
    const store = new Map<string, string>();
    const dataTransfer = {
      setData: (k: string, v: string) => void store.set(k, v),
      getData: (k: string) => store.get(k) ?? "",
      effectAllowed: "",
      dropEffect: "",
    };
    const fire = (el: Element, type: string) =>
      act(async () => {
        el.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), { dataTransfer }));
      });
    await fire(card(task.id)!, "dragstart");
    await fire(column("doing"), "dragover");
    await fire(column("doing"), "drop");
    await until(() => expect(column("doing").textContent).toContain("Plakát"));
    expect((await tasks.queries.board(as(1, 1), { projectId: project.id })).tasks[0]!.column).toBe("doing");
  });

  it("renames, reorders, adds and removes the board's columns, keeping ones with tasks", async () => {
    const { tasks, as, open, actAs, remount } = setup("/tasks");
    const project = await tasks.commands.saveProject(as(1, 1), { name: "Sezóna" });
    await tasks.commands.createTask(as(1, 1), { projectId: project.id, title: "Plakát" });
    open(`/tasks/projects/${project.id}`);
    await click(await until(() => button("Upravit sloupce")));
    // To do holds a task: it can't go.
    expect(button("Odebrat K udělání").disabled).toBe(true);
    await click(button("Odebrat Rozpracováno"));
    await click(button("Přidat sloupec"));
    await type(byLabel("Sloupec 2"), "Ke kontrole");
    await click(button("Přidat sloupec"));
    await type(byLabel("Sloupec 3"), "Tisk");
    await click(button("Posunout Tisk doleva"));
    await click(button("Uložit"));
    await until(() => expect(column("tisk")).toBeTruthy());
    const saved = (await tasks.queries.projects(as(1, 1), {}))[0]!.columns;
    expect(saved.map((c) => c.name)).toEqual(["To do", "Tisk", "Ke kontrole", "Done"]);
    expect(saved.map((c) => c.id)).toEqual(["todo", "tisk", "ke-kontrole", "done"]);
    expect(column("todo").querySelector("h2")?.textContent).toContain("K udělání");

    // Someone who doesn't own the project gets no editor.
    actAs(2);
    remount();
    await until(() => expect(column("todo")).toBeTruthy());
    expect(() => button("Upravit sloupce")).toThrow();
  });

  it("edits a task's details, checklist, subtasks and comments, and deletes it", async () => {
    const { tasks, as, open } = setup("/tasks");
    const project = await tasks.commands.saveProject(as(1, 1), { name: "Sezóna" });
    const task = await tasks.commands.createTask(as(1, 1), { projectId: project.id, title: "Plakát" });
    open(`/tasks/projects/${project.id}`);
    await until(() => expect(card(task.id)).toBeTruthy());

    await click(button("Plakát", card(task.id)!));
    await until(() => expect(document.querySelector('[role="dialog"]')).toBeTruthy());
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;

    await type(dialog.querySelector<HTMLInputElement>('input[maxlength="200"]')!, "Plakát A3");
    await click(button("Vysoká", dialog));
    await type(byLabel("Termín", dialog), "2020-01-01");
    await submit(button("Uložit", dialog));
    await until(() => expect(card(task.id)!.textContent).toContain("Plakát A3"));
    expect(card(task.id)!.textContent).toContain("Vysoká");
    expect(card(task.id)!.querySelector(".text-destructive")?.textContent).toContain("Termín"); // overdue

    await type(byLabel("Nová položka", dialog), "Logo");
    await submit(byLabel("Nová položka", dialog));
    await until(() => expect(card(task.id)!.textContent).toContain("0/1 splněno"));
    await click(byLabel("Logo", dialog));
    await until(() => expect(card(task.id)!.textContent).toContain("1/1 splněno"));

    await type(byLabel("Nový podúkol", dialog), "Tisk");
    await submit(byLabel("Nový podúkol", dialog));
    await until(() => expect(card(task.id)!.textContent).toContain("0/1 podúkolů"));
    await click(byLabel("Tisk", dialog));
    await until(() => expect(card(task.id)!.textContent).toContain("1/1 podúkolů"));

    expect(dialog.textContent).toContain("Zatím žádné komentáře.");
    await type(byLabel("Napište komentář…", dialog), "Hotovo do pátku");
    await submit(byLabel("Napište komentář…", dialog));
    await until(() => expect(dialog.textContent).toContain("Hotovo do pátku"));

    await click(button("Smazat úkol", dialog));
    expect(dialog.textContent).toContain("Smazat tento úkol i s podúkoly?");
    await click(button("Smazat", dialog));
    await until(() => expect(card(task.id)).toBeNull());
    expect((await tasks.queries.board(as(1, 1), { projectId: project.id })).tasks).toEqual([]);
  });

  it("shows assignees by name and assigns people from the sheet", async () => {
    const { tasks, as, open, sqlite } = setup("/tasks");
    sqlite.prepare("UPDATE user SET display_name = ? WHERE id = ?").run("Tereza", 2);
    const project = await tasks.commands.saveProject(as(1, 1), { name: "Výstava" });
    const task = await tasks.commands.createTask(as(1, 1), { projectId: project.id, title: "Ozvučení", assigneeIds: [2] });
    open(`/tasks/projects/${project.id}`);
    await until(() => expect(card(task.id)!.querySelector("[data-assignees]")?.textContent).toBe("Tereza"));

    await click(button("Ozvučení", card(task.id)!));
    const dialog = await until(() => document.querySelector<HTMLElement>('[role="dialog"]')!);
    await click(button("Přiřadit mně", dialog));
    await until(() => expect(card(task.id)!.querySelector("[data-assignees]")?.textContent).toBe("Tereza, Vy"));

    const picker = byLabel<HTMLSelectElement>("Přidat člověka…", dialog);
    expect(Array.from(picker.options).map((o) => o.textContent)).toEqual(["Přidat člověka…", "User 3"]);
    await act(async () => {
      picker.value = "3";
      picker.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await until(() => expect(card(task.id)!.querySelector("[data-assignees]")?.textContent).toBe("Tereza, Vy, User 3"));

    await click(button("Odebrat Tereza", dialog));
    await until(() => expect(card(task.id)!.querySelector("[data-assignees]")?.textContent).toBe("Vy, User 3"));
    expect((await tasks.queries.board(as(1, 1), { projectId: project.id })).tasks[0]!.assigneeIds).toEqual([1, 3]);

    await type(byLabel("Napište komentář…", dialog), "Beru to");
    await submit(byLabel("Napište komentář…", dialog));
    // The comment shows its author.
    await until(() => expect(dialog.querySelector("section[aria-label=Komentáře] li")?.textContent).toMatch(/^Vy.*Beru to$/));
  });

  it("explains a refused move in the user's language", async () => {
    const { tasks, as, actAs, open } = setup("/tasks");
    const project = await tasks.commands.saveProject(as(1, 1), { name: "Cizí" });
    const task = await tasks.commands.createTask(as(1, 1), { projectId: project.id, title: "Nesahat" });
    actAs(2);
    open(`/tasks/projects/${project.id}`);
    await until(() => expect(card(task.id)).toBeTruthy());
    await click(button("Přesunout do Rozpracováno", card(task.id)!));
    await until(() => expect(text()).toContain("Úkol může změnit jen jeho autor, řešitelé nebo vlastník projektu."));
    expect(column("todo").textContent).toContain("Nesahat");
  });

  it("lists my tasks on the app's home page, linking to their boards", async () => {
    const { tasks, as, history, open } = setup("/");
    await until(() => expect(text()).toContain("Nemáte přidělené žádné úkoly."));
    const project = await tasks.commands.saveProject(as(2, 1), { name: "Tábor" });
    await tasks.commands.createTask(as(2, 1), { projectId: project.id, title: "Stany", assigneeIds: [1], dueDate: "2030-06-01" });
    await tasks.commands.createTask(as(2, 1), { projectId: project.id, title: "Cizí úkol", assigneeIds: [2] });
    // Nothing refetches on its own without a live connection; come back to the page.
    open("/tasks");
    open("/");
    await until(() => expect(text()).toContain("Stany"));
    expect(text()).toContain("v projektu Tábor");
    expect(text()).not.toContain("Cizí úkol");
    await click(Array.from(document.querySelectorAll("a")).find((a) => a.textContent === "Stany")!);
    expect(history.entries.at(-1)).toBe(`/tasks/projects/${project.id}`);
  });

  it("sets what a task waits for, flags waiting cards and draws the arrows on the timeline", async () => {
    const { tasks, as, open, remount } = setup("/", 1);
    const day = (n: number) => new Date(Date.now() + n * 86_400_000).toLocaleDateString("sv-SE");
    const project = await tasks.commands.saveProject(as(1, 1), { name: "Seminář" });
    const hall = await tasks.commands.createTask(as(1, 1), { projectId: project.id, title: "Objednat halu", dueDate: day(3) });
    const poster = await tasks.commands.createTask(as(1, 1), { projectId: project.id, title: "Plakát", startDate: day(1), dueDate: day(6) });
    open(`/tasks/projects/${project.id}`);
    await click(await until(() => button("Plakát", card(poster.id)!)));
    await until(() => expect(text()).toContain("Na nic: může začít kdykoli."));
    const add = byLabel<HTMLSelectElement>("Čekat na další úkol…");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(add, String(hall.id));
      add.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await until(() => expect(button("Nečekat na Objednat halu")).toBeTruthy());
    expect((await tasks.queries.board(as(1, 1), { projectId: project.id })).tasks.find((x) => x.id === poster.id)!.blockedBy).toEqual([hall.id]);
    await until(() => expect(card(poster.id)!.querySelector("[data-waiting]")?.getAttribute("title")).toBe("Čeká na Objednat halu"));

    // Waiting the other way round would be a loop.
    await tasks.commands.updateTask(as(1, 1), { id: hall.id, blockedBy: [poster.id] }).catch(() => undefined);
    expect((await tasks.queries.board(as(1, 1), { projectId: project.id })).tasks.find((x) => x.id === hall.id)!.blockedBy).toEqual([]);

    await act(async () => void document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    await click(await until(() => button("Časová osa")));
    await until(() => expect(document.querySelector("[data-timeline-bar]")).not.toBeNull());
    // The poster starts before the hall's due date: the arrow is red.
    await until(() => expect(document.querySelector("[data-timeline-links] path[data-link]")?.getAttribute("data-link")).toBe(`${hall.id}>${poster.id}`));
    expect(document.querySelector("[data-timeline-links] path[data-link]")?.hasAttribute("data-late")).toBe(true);

    await tasks.commands.moveTask(as(1, 1), { id: hall.id, column: "done", position: 0 });
    await click(button("Nástěnka"));
    remount();
    await until(() => expect(card(poster.id)).toBeTruthy());
    expect(card(poster.id)!.querySelector("[data-waiting]")).toBeNull();
  });

  it("is translated completely into English and Czech", () => {
    const host = createWebHost({ modules: [tasksWeb], baseUrl: "/m", history: memoryHistory("/") });
    expect(host.missingStrings(["en", "cs"])).toEqual({});
  });

  it("shows the project's tasks on a timeline by person, with the overdue tagged and the undated counted", async () => {
    const { tasks, as, sqlite, open } = setup("/", 1);
    sqlite.prepare("UPDATE user SET display_name = ? WHERE id = ?").run("Tereza", 2);
    const day = (n: number) => new Date(Date.now() + n * 86_400_000).toLocaleDateString("sv-SE");
    const project = await tasks.commands.saveProject(as(1, 1), { name: "Jarní kurz", startDate: day(-3), dueDate: day(20) });
    const late = await tasks.commands.createTask(as(1, 1), { projectId: project.id, title: "Objednat haly", dueDate: day(-1), assigneeIds: [2] });
    const mine = await tasks.commands.createTask(as(1, 1), { projectId: project.id, title: "Napsat plán", dueDate: day(5), assigneeIds: [1] });
    await tasks.commands.createTask(as(1, 1), { projectId: project.id, title: "Bez termínu" });
    open(`/tasks/projects/${project.id}`);
    await click(await until(() => button("Časová osa")));
    await until(() => expect(text()).toContain("Každý pruh vede"));
    const bar = (id: string) => document.querySelector<HTMLElement>(`[data-timeline-bar="${id}"]`)!;
    expect(bar(`${late.id}-2`).textContent).toContain("po termínu");
    expect(bar(`${mine.id}-1`).textContent).toContain("Napsat plán");
    expect(bar("project").textContent).toContain("Jarní kurz");
    await until(() => expect(document.querySelector('[data-timeline-row="person:2"]')!.textContent).toContain("Tereza"));
    expect(text()).toContain("1 úkol bez termínu se nezobrazuje.");
    await click(bar(`${mine.id}-1`).querySelector("button")!);
    await until(() => expect(byLabel<HTMLInputElement>("Název").value).toBe("Napsat plán"));
    expect(byLabel<HTMLInputElement>("Začátek").value).toBe(mine.startDate);
  });

  describe("planning on the timeline", () => {
    const day = (n: number) => new Date(Date.now() + n * 86_400_000).toLocaleDateString("sv-SE");
    const bar = (id: string) => document.querySelector<HTMLElement>(`[data-timeline-bar="${id}"] [data-bar-body]`)!;
    const row = (id: string | number) => document.querySelector<HTMLElement>(`[data-timeline-row="${id}"] [data-timeline-lane]`)!;
    const key = (target: Element, init: KeyboardEventInit) =>
      act(async () => void target.dispatchEvent(new window.KeyboardEvent("keydown", { bubbles: true, altKey: true, ...init }) as unknown as Event));
    /** Drags across a row's empty space from day `from` to day `to` of the timeline (each day 20px wide). */
    const draw = async (lane: HTMLElement, from: number, to: number) => {
      lane.getBoundingClientRect = () => ({ left: 0, width: 42 * 20, top: 0, height: 44, right: 840, bottom: 44, x: 0, y: 0, toJSON: () => ({}) });
      const pointer = (type: string, target: EventTarget, x: number) =>
        act(
          async () =>
            void target.dispatchEvent(
              Object.assign(new window.MouseEvent(type, { bubbles: true, clientX: x * 20 + 5, button: 0 }), { pointerType: "mouse" }) as unknown as Event,
            ),
        );
      await pointer("pointerdown", lane, from);

      await pointer("pointermove", window, to);
      await pointer("pointerup", window, to);
    };
    // The day timeline starts a week before today.
    const column = (n: number) => n + 7;

    async function plan() {
      const t = setup("/", 1);
      t.sqlite.prepare("UPDATE user SET display_name = ? WHERE id = ?").run("Tereza", 2);
      const project = await t.tasks.commands.saveProject(t.as(1, 1), { name: "Jarní kurz" });
      const task = await t.tasks.commands.createTask(t.as(1, 1), {
        projectId: project.id,
        title: "Napsat plán",
        startDate: day(1),
        dueDate: day(3),
        assigneeIds: [1],
      });
      const board = async () => (await t.tasks.queries.board(t.as(1, 1), { projectId: project.id })).tasks;
      t.open(`/tasks/projects/${project.id}`);
      await click(await until(() => button("Časová osa")));
      await until(() => expect(bar(`${task.id}-1`)).toBeTruthy());
      return { ...t, project, task, board };
    }

    it("moves a task's dates and hands it to someone else", async () => {
      const { task, board } = await plan();
      await key(bar(`${task.id}-1`), { key: "ArrowRight" });
      await until(async () => expect((await board())[0]).toMatchObject({ startDate: day(2), dueDate: day(4) }));
      await key(bar(`${task.id}-1`), { key: "ArrowRight", shiftKey: true });
      await until(async () => expect((await board())[0]).toMatchObject({ startDate: day(2), dueDate: day(5) }));
      // Down from your row to "Nobody": the task loses you.
      await key(bar(`${task.id}-1`), { key: "ArrowDown" });
      await until(async () => expect((await board())[0]!.assigneeIds).toEqual([]));
      await until(() => expect(bar(`${task.id}`)).toBeTruthy());
    });

    it("moves a task to another column when grouped by column", async () => {
      const { task, board } = await plan();
      await click(button("Sloupce"));
      await until(() => expect(document.querySelector('[data-timeline-row="column:doing"]')).toBeTruthy());
      await key(bar(`${task.id}`), { key: "ArrowDown" });
      await until(async () => expect((await board())[0]!.column).toBe("doing"));
      expect(window.localStorage.getItem("tasks.timeline.group")).toBe("status");
    });

    it("adds a task drawn on someone's row, and plans an undated one on its own row", async () => {
      const { project, board, tasks, as, open } = await plan();
      // Tereza has a task here, though without dates: she gets a row to plan on.
      await tasks.commands.createTask(as(1, 1), { projectId: project.id, title: "Zatím nic", assigneeIds: [2] });
      open("/tasks");
      open(`/tasks/projects/${project.id}`);
      await until(() => expect(row("person:2")).toBeTruthy());
      await draw(row("person:2"), column(2), column(4));
      await until(() => expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Nový úkol"));
      const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
      await until(() => expect(dialog.textContent).toContain("Tereza"));
      expect(byLabel<HTMLInputElement>("Začátek", dialog).value).toBe(day(2));
      await type(byLabel("Název", dialog), "Objednat haly");
      await submit(byLabel("Název", dialog));
      await until(async () =>
        expect((await board()).find((x) => x.title === "Objednat haly")).toMatchObject({
          startDate: day(2),
          dueDate: day(4),
          assigneeIds: [2],
          column: "todo",
        }),
      );

      const undated = await tasks.commands.createTask(as(1, 1), { projectId: project.id, title: "Bez termínu" });
      open("/tasks");
      open(`/tasks/projects/${project.id}`);
      await click(await until(() => button("Úkoly")));
      await until(() => expect(document.querySelector(`[data-timeline-row="${undated.id}"]`)?.textContent).toContain("Zatím bez data"));
      await draw(row(undated.id), column(0), column(1));
      await until(async () => expect((await board()).find((x) => x.id === undated.id)).toMatchObject({ startDate: day(0), dueDate: day(1) }));
    });

    it("leaves tasks the user can't change fixed", async () => {
      const { tasks, as, project, actAs, remount } = await plan();
      const theirs = await tasks.commands.createTask(as(2, 1), { projectId: project.id, title: "Cizí", startDate: day(0), dueDate: day(2), assigneeIds: [2] });
      actAs(2);
      remount();
      await until(() => expect(bar(`${theirs.id}-2`)).toBeTruthy());
      expect(bar(`${theirs.id}-2`).getAttribute("aria-keyshortcuts")).not.toBeNull();
      expect(document.querySelector(`[data-timeline-bar$="-1"] [data-bar-body]`)!.getAttribute("aria-keyshortcuts")).toBeNull();
    });
  });

  it("plans projects on a timeline of the projects page", async () => {
    const { tasks, as, open } = setup("/", 1);
    const dated = await tasks.commands.saveProject(as(1, 1), { name: "Jarní kurz", startDate: "2026-03-02", dueDate: "2026-05-29" });
    open("/tasks");
    await click(await until(() => button("Časová osa")));
    await until(() => expect(document.querySelector(`[data-timeline-row="${dated.id}"]`)?.textContent).toContain("Jarní kurz"));
    expect(text()).toContain("Každý pruh vede od začátku projektu");
  });
});
