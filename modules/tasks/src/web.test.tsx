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

afterEach(unmountWeb);

function setup(path: string, userId = 1) {
  const t = createTestHost([createTasksServer()], { authorize: authorize as never });
  const tasks = t.host.client(tasksContract);
  const web = mountWeb(t, { serve: [tasksContract], modules: [homeWeb, tasksWeb], path, language: "cs", userId });
  return { ...t, tasks, history: web.history, actAs: (id: number) => web.actAs(id), open: web.open };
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
    await type(dialog.querySelector<HTMLInputElement>('input[type="date"]')!, "2020-01-01");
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
    expect(document.querySelector('[data-timeline-row="2"]')!.textContent).toContain("Tereza");
    expect(text()).toContain("1 úkol bez termínu se nezobrazuje.");
    await click(bar(`${mine.id}-1`).querySelector("button")!);
    await until(() => expect(byLabel<HTMLInputElement>("Název").value).toBe("Napsat plán"));
  });
});
