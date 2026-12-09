import { defineServerModule, type ServerContext } from "@hakeee/module-host/server";
import { createTestHost } from "@hakeee/testing";
import { describe, expect, it } from "vitest";
import { approvalsContract } from "./contract.js";
import { createApprovalsServer, type ApprovalNotice } from "./server.js";

// User 1 manages approvals; user 6 may not see client 5.
const authorize = async (caller: { userId: number }, action: string) => action !== "approvals:manage" || caller.userId === 1;
const events: string[] = [];
const notices: ApprovalNotice[] = [];
const listener = defineServerModule({
  id: "listener",
  requires: [approvalsContract],
  setup: (ctx) => {
    for (const e of ["requested", "decided", "approved", "rejected"] as const) ctx.on(approvalsContract, e, (_c, p) => void events.push(`${e} ${p.requestId}`));
  },
});
// biome-ignore lint: any contract
let privacy: ServerContext<any, any, any>["privacy"];
const coordinator = defineServerModule({ id: "coord", setup: (ctx) => void (privacy = ctx.privacy) });

function setup() {
  events.length = 0;
  notices.length = 0;
  const t = createTestHost(
    [
      createApprovalsServer({
        access: { client: (call, ref) => ["4", "5"].includes(ref.id) && !(call.userId === 6 && ref.id === "5") },
        kinds: {
          purchase: { label: { en: "Purchase", cs: "Nákup" }, approvers: [1, 2], mode: "all" },
          leave: { label: { en: "Leave", cs: "Volno" }, approvers: (_call, about) => (about ? [2] : [1]) },
        },
        notify: (_call, n) => void notices.push(n),
      }),
      listener,
      coordinator,
    ],
    { authorize: authorize as never },
  );
  return { ...t, approvals: t.host.client(approvalsContract) };
}

describe("approvals", () => {
  it("asks people, and the first decision settles an `any` request", async () => {
    const { approvals, as } = setup();
    const r = await approvals.commands.ask(as(3, 1), { title: "Refund Anna's course", about: "client:4", approvers: [2, 3, 6] });
    // Asking yourself doesn't count.
    expect(r).toMatchObject({ status: "pending", mode: "any", requestedBy: 3, mine: false });
    expect(r.steps.map((s) => s.userId)).toEqual([2, 6]);
    expect(notices).toMatchObject([{ what: "asked", userIds: [2, 6], by: 3, title: "Refund Anna's course" }]);
    expect(await approvals.queries.waiting(as(2, 1), {})).toEqual({ count: 1 });
    expect((await approvals.queries.requests(as(2, 1), {})).map((x) => [x.id, x.mine])).toEqual([[r.id, true]]);
    await expect(approvals.commands.decide(as(3, 1), { id: r.id, approve: true })).rejects.toThrow(/aren't asked/);

    const done = await approvals.commands.decide(as(6, 1), { id: r.id, approve: true, comment: " OK " });
    expect(done).toMatchObject({
      status: "approved",
      steps: [
        { userId: 2, decision: null },
        { userId: 6, decision: "approved", comment: "OK" },
      ],
    });
    await expect(approvals.commands.decide(as(2, 1), { id: r.id, approve: false })).rejects.toThrow(/approved already/);
    expect(await approvals.queries.waiting(as(2, 1), {})).toEqual({ count: 0 });
    expect(notices[1]).toMatchObject({ what: "approved", userIds: [3], by: 6, comment: "OK" });
    expect(events).toEqual([`requested ${r.id}`, `decided ${r.id}`, `approved ${r.id}`]);
    await expect(approvals.commands.ask(as(3, 1), { title: "x", approvers: [3] })).rejects.toThrow(/other than yourself/);
  });

  it("needs everyone for `all`, and one rejection rejects; kinds bring their approvers", async () => {
    const { approvals, as } = setup();
    const p = await approvals.commands.ask(as(3, 1), { kind: "purchase", title: "New agility tunnel", details: "4 200 CZK" });
    expect(p).toMatchObject({ mode: "all", kindLabel: "Purchase", steps: [{ userId: 1 }, { userId: 2 }] });
    expect((await approvals.commands.decide(as(1, 1), { id: p.id, approve: true })).status).toBe("pending");
    expect((await approvals.commands.decide(as(2, 1), { id: p.id, approve: true })).status).toBe("approved");

    const q = await approvals.commands.ask(as(3, 1), { kind: "purchase", title: "A second tunnel" });
    const rejected = await approvals.commands.decide(as(1, 1), { id: q.id, approve: false, comment: "One is enough" });
    expect(rejected.status).toBe("rejected");
    expect(notices.at(-1)).toMatchObject({ what: "rejected", userIds: [3], comment: "One is enough" });

    expect((await approvals.commands.ask(as(3, 1), { kind: "leave", title: "Friday off" })).steps.map((s) => s.userId)).toEqual([1]);
    expect((await approvals.commands.ask(as(3, 1), { kind: "leave", title: "Off with Anna", about: "client:4" })).steps.map((s) => s.userId)).toEqual([2]);
    await expect(approvals.commands.ask(as(3, 1), { kind: "nope", title: "x", approvers: [1] })).rejects.toThrow(/no kind/);
    expect((await approvals.queries.kinds(as(3, 1), { language: "cs" })).map((k) => k.label)).toEqual(["Nákup", "Volno"]);
  });

  it("shows requests to the people involved, managers and those who may see the record; withdraws pending ones", async () => {
    const { approvals, as } = setup();
    const own = await approvals.commands.ask(as(3, 1), { title: "Friday off", approvers: [2] });
    const eva = await approvals.commands.ask(as(3, 1), { title: "Discount for Eva", about: "client:5", approvers: [2] });
    expect((await approvals.queries.requests(as(3, 1), { view: "mine" })).map((r) => r.title)).toEqual(["Discount for Eva", "Friday off"]);
    await expect(approvals.queries.request(as(6, 1), { id: own.id })).rejects.toThrow(/no such request/);
    await expect(approvals.queries.request(as(6, 1), { id: eva.id })).rejects.toThrow(/no such request/);
    expect((await approvals.queries.request(as(7, 1), { id: eva.id })).title).toBe("Discount for Eva");
    await expect(approvals.queries.requests(as(3, 1), { view: "all" })).rejects.toThrow(/manage/);
    expect((await approvals.queries.requests(as(1, 1), { view: "all" })).length).toBe(2);
    expect(await approvals.queries.requests(as(1, 2), { view: "all" })).toEqual([]);
    await expect(approvals.queries.requests(as(6, 1), { about: "client:5" })).rejects.toThrow(/no such record/);
    await expect(approvals.commands.ask(as(6, 1), { title: "x", about: "client:5", approvers: [2] })).rejects.toThrow(/no such record/);

    await expect(approvals.commands.cancel(as(2, 1), { id: own.id })).rejects.toThrow(/requester/);
    expect((await approvals.commands.cancel(as(3, 1), { id: own.id })).status).toBe("cancelled");
    expect((await approvals.commands.cancel(as(1, 1), { id: eva.id })).status).toBe("cancelled");
    await expect(approvals.commands.decide(as(2, 1), { id: own.id, approve: true })).rejects.toThrow(/cancelled already/);
    expect((await approvals.queries.requests(as(2, 1), { view: "asked" })).length).toBe(2);
    expect(await approvals.queries.requests(as(2, 1), {})).toEqual([]);
  });
});

describe("approvals as a source", () => {
  it("asks from rules, is found by name, tells the assistant, and handles privacy", async () => {
    const { approvals, as } = setup();
    const { result } = await approvals.commands.automate(as(1, 1), {
      action: "request",
      params: { title: "Approve Anna's invoice", approvers: [2], about: "client:4" },
      payload: {},
      language: "en",
      ruleId: 1,
    });
    const id = result!.requestId as number;
    expect(await approvals.queries.lookup(as(2, 1), { query: "anna" })).toEqual([
      { ref: `approval:${id}`, typeLabel: "Approval", label: "Approve Anna's invoice", hint: "pending" },
    ]);
    const [context] = await approvals.queries.context(as(3, 1), { refs: ["client:4"], language: "en" });
    expect(context).toMatchObject({ facts: { pending: 1 } });
    expect(context!.text).toMatch(/Approve Anna's invoice: pending$/);

    const today = new Date().toISOString().slice(0, 10);
    expect((await approvals.queries.measure(as(2, 1), { metric: "asked", from: today, to: today })).total).toBe(1);
    expect((await approvals.queries.measure(as(6, 1), { metric: "pending", from: today, to: today })).total).toBe(1);
    expect((await approvals.queries.measure(as(5, 2), { metric: "pending", from: today, to: today })).total).toBe(0);
    await approvals.commands.decide(as(2, 1), { id, approve: false, comment: "Wrong amount" });
    expect(await privacy!.run("erase", as(1), "user", 2)).toEqual([{ module: "approvals", result: { removed: 0, anonymized: 1 } }]);
    expect((await approvals.queries.request(as(1, 1), { id })).steps[0]).toMatchObject({ decision: "rejected", comment: "" });
    expect(await privacy!.run("erase", as(1), "client", 4)).toEqual([{ module: "approvals", result: { removed: 1 } }]);
  });
});
