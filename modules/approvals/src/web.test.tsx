import { button, byLabel, click, mountWeb, type, unmountWeb, until } from "@hakeee/testing/web";
import { defineContract } from "@hakeee/module-host";
import { createWebHost, memoryHistory, webModule, type PageProps } from "@hakeee/module-host/web";
import { createTestHost } from "@hakeee/testing";
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { approvalsContract } from "./contract.js";
import { createApprovalsServer } from "./server.js";
import { approvalsWeb } from "./web.js";

const clientsContract = defineContract({ id: "clients", version: 1, pages: { detail: { path: "/clients/:id", params: z.object({ id: z.coerce.number() }) } } });
const clients = webModule({ contract: clientsContract, requires: [approvalsContract] });
const clientsWeb = clients.define({
  pages: {
    detail: ({ params }: PageProps<typeof clientsContract.pages.detail>) => (
      <>
        <clients.Component of={approvalsContract.components.ApprovalsBadge} />
        <clients.Component of={approvalsContract.components.RecordApprovals} about={`client:${params.id}`} />
      </>
    ),
  },
});

// User 1 manages approvals.
const access = (caller: { userId: number }, action: string) => action !== "approvals:manage" || caller.userId === 1;
const authorize = async (caller: { userId: number }, action: string) => access(caller, action);

afterEach(unmountWeb);

function setup() {
  const t = createTestHost(
    [createApprovalsServer({ access: { client: () => true }, kinds: { purchase: { label: { en: "Purchase", cs: "Nákup" }, approvers: [1] } } })],
    { authorize: authorize as never },
  );
  const approvals = t.host.client(approvalsContract);
  const mount = (path: string, userId = 1) =>
    mountWeb(t, { serve: [approvalsContract], modules: [clientsWeb, approvalsWeb], path, language: "cs", userId, access });
  return { ...t, approvals, mount };
}
const text = () => document.body.textContent ?? "";
const check = (label: string) => {
  const box = [...document.querySelectorAll("label")].find((l) => l.textContent === label)?.querySelector("button");
  if (!box) throw new Error(`no checkbox "${label}"`);
  return click(box);
};

describe("approvals web", () => {
  it("asks about a record, and the person asked approves it with a comment", async () => {
    const { mount, approvals, as } = setup();
    mount("/clients/4", 3);
    await click(await until(() => button("Požádat o schválení")));
    await type(byLabel("Co"), "Refund Anna");
    await click(button("Odeslat"));
    await until(() => expect(text()).toContain("Vyberte aspoň jednu osobu."));
    await check(await until(() => (document.querySelector("fieldset label") ? "User 2" : (null as never))));
    await click(button("Odeslat"));
    await until(() => expect(document.querySelector('article[aria-label="Refund Anna"]')).not.toBeNull());
    const [r] = await approvals.queries.requests(as(3, 1), { view: "mine" });
    expect(r).toMatchObject({ about: "client:4", steps: [{ userId: 2 }] });

    unmountWeb();
    mount("/clients/4", 2);
    await until(() => expect(document.querySelector('a[title="Čekající schválení: 1"]')).not.toBeNull());
    await type(await until(() => byLabel("Komentář")), "Fine");
    await click(button("Schválit"));
    await until(() => expect(text()).toContain("“Fine”"));
    expect((await approvals.queries.request(as(3, 1), { id: r!.id })).status).toBe("approved");
    expect(document.querySelector('a[title^="Čekající schválení"]')).toBeNull();
  });

  it("lists what waits, and all requests only for managers; kinds pick the approvers", async () => {
    const { mount, approvals, as } = setup();
    await approvals.commands.ask(as(3, 1), { kind: "purchase", title: "New tunnel" });
    mount("/approvals", 1);
    await until(() => expect(text()).toContain("New tunnel"));
    expect(text()).toContain("Nákup");
    expect(button("Vše")).toBeTruthy();
    await click(button("Zamítnout"));
    await until(() => expect(text()).toContain("Nic tu není."));
    await click(button("Vše"));
    await until(() => expect(text()).toContain("Zamítnuto"));
    unmountWeb();
    mount("/approvals", 3);
    await click(await until(() => button("Moje žádosti")));
    await until(() => expect(text()).toContain("New tunnel"));
    expect(() => button("Vše")).toThrow();
    await act(async () => {});
  });

  it("is translated completely", () => {
    const host = createWebHost({ modules: [approvalsWeb], baseUrl: "/m", history: memoryHistory("/") });
    expect(host.missingStrings(["en", "cs"])).toEqual({});
  });
});
