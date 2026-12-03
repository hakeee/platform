import { button, byLabel, click, submit, type, until } from "@hakeee/testing/dom";
import { LanguageProvider } from "@hakeee/i18n/react";
import { defineContract } from "@hakeee/module-host";
import { ModuleHostProvider, RouterOutlet, createWebHost, memoryHistory, webModule } from "@hakeee/module-host/web";
import { createTestHost } from "@hakeee/testing";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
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

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = "";
});

function setup(path: string) {
  const t = createTestHost([createTasksServer()], { authorize: authorize as never });
  const tasks = t.host.client(tasksContract);
  let caller = t.as(1, 1);
  const fetch = (async (url: string, init: RequestInit) => {
    const op = url.split("/rpc/")[1]!;
    const fn = (tasks.queries as Record<string, unknown>)[op] ?? (tasks.commands as Record<string, unknown>)[op];
    try {
      return new Response(JSON.stringify(await (fn as (c: unknown, i: unknown) => Promise<unknown>)(caller, JSON.parse(String(init.body)))), { status: 200 });
    } catch (error) {
      return new Response(JSON.stringify({ error: (error as Error).message }), { status: (error as { status?: number }).status ?? 500 });
    }
  }) as typeof globalThis.fetch;
  const history = memoryHistory(path);
  const container = document.createElement("div");
  document.body.append(container);
  const host = createWebHost({ modules: [homeWeb, tasksWeb], baseUrl: "/m", history, fetch });
  root = createRoot(container);
  act(() =>
    root!.render(
      <LanguageProvider language="cs">
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <ModuleHostProvider host={host}>
            <RouterOutlet />
          </ModuleHostProvider>
        </QueryClientProvider>
      </LanguageProvider>,
    ),
  );
  return {
    ...t,
    tasks,
    history,
    actAs: (userId: number) => (caller = t.as(userId, 1)),
    /** Navigates client-side, as a link click would. */
    open: (to: string) => act(() => history.push(to)),
  };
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
});
