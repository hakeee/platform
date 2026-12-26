import { createTestHost } from "@hakeee/testing";
import { describe, expect, it } from "vitest";
import { orgsContract } from "./contract.js";
import { createOrgsServer } from "./server.js";

// User 1 is the owner (manages every org); 2 and 3 are staff.
const authorize = async (caller: { userId: number }, action: string) => action !== "orgs:manageAll" || caller.userId === 1;

function setup() {
  const t = createTestHost([createOrgsServer()], { authorize: authorize as never });
  return { ...t, orgs: t.host.client(orgsContract) };
}

describe("orgs", () => {
  it("creates orgs with divisions, and hides divisions while there is only one", async () => {
    const { orgs, as } = setup();
    const a = await orgs.commands.create(as(1), { slug: "training", name: "Training s.r.o.", settings: { vatPayer: true } });
    expect(a).toMatchObject({ slug: "training", showDivisions: false, settings: { vatPayer: true } });
    await orgs.commands.saveDivision(as(1), { orgId: a.id, name: { cs: "Výcvikové centrum", en: "Training centre" } });
    expect((await orgs.queries.get(as(1), { orgId: a.id })).showDivisions).toBe(false);
    const seminars = await orgs.commands.saveDivision(as(1), { orgId: a.id, name: { en: "Seminars" } });
    expect((await orgs.queries.get(as(1), { orgId: a.id })).showDivisions).toBe(true);
    await orgs.commands.saveDivision(as(1), { orgId: a.id, id: seminars.id, name: { en: "Seminars" }, archived: true });
    expect((await orgs.queries.get(as(1), { orgId: a.id })).showDivisions).toBe(false);
    await expect(orgs.commands.create(as(1), { slug: "training", name: "Again" })).rejects.toThrow(/taken/);
  });

  it("lets one person belong to several orgs and divisions, each with its own attributes", async () => {
    const { orgs, as } = setup();
    const a = await orgs.commands.create(as(1), { slug: "a", name: "A s.r.o." });
    const b = await orgs.commands.create(as(1), { slug: "b", name: "B s.r.o." });
    const centre = await orgs.commands.saveDivision(as(1), { orgId: a.id, name: { en: "Centre" } });
    const events = await orgs.commands.saveDivision(as(1), { orgId: a.id, name: { en: "Events" } });
    await orgs.commands.saveMember(as(1), { orgId: a.id, userId: 2, attributes: { contract: "HPP" }, divisionIds: [centre.id, events.id] });
    await orgs.commands.saveMember(as(1), { orgId: b.id, userId: 2, attributes: { contract: "DPP" }, activeFrom: "2027-01-01" });
    await orgs.commands.saveMember(as(1), { orgId: a.id, userId: 3, divisionIds: [events.id] });

    const mine = await orgs.queries.mine(as(2), {});
    expect(mine.map((m) => [m.org.slug, m.membership?.attributes.contract])).toEqual([
      ["a", "HPP"],
      ["b", "DPP"],
    ]);
    expect((await orgs.queries.members(as(2), { orgId: a.id, divisionId: centre.id })).map((m) => m.userId)).toEqual([2]);
    expect(await orgs.queries.membership(as(1), { orgId: b.id, userId: 2, activeOn: "2026-12-01" })).toBeNull();
    expect(await orgs.queries.membership(as(1), { orgId: b.id, userId: 2, activeOn: "2027-02-01" })).not.toBeNull();
    await expect(orgs.commands.saveMember(as(1), { orgId: b.id, userId: 3, divisionIds: [centre.id] })).rejects.toThrow(/another org/);
  });

  it("shows people only their own orgs, and the owner all of them", async () => {
    const { orgs, as } = setup();
    const a = await orgs.commands.create(as(1), { slug: "a", name: "A" });
    const b = await orgs.commands.create(as(1), { slug: "b", name: "B" });
    await orgs.commands.saveMember(as(1), { orgId: a.id, userId: 2 });
    expect((await orgs.queries.mine(as(2), {})).map((m) => m.org.slug)).toEqual(["a"]);
    expect((await orgs.queries.mine(as(1), {})).map((m) => m.org.slug)).toEqual(["a", "b"]);
    expect((await orgs.queries.lookup(as(2), { query: "" })).map((o) => o.label)).toEqual(["A"]);
    expect(await orgs.queries.lookup(as(2), { refs: [`org:${b.id}`] })).toEqual([]);
    expect((await orgs.queries.lookup(as(1), { query: "b", language: "cs" }))[0]).toEqual({ ref: `org:${b.id}`, typeLabel: "Organizace", label: "B" });
    await expect(orgs.queries.get(as(2), { orgId: b.id })).rejects.toThrow(/no such org/);
    await expect(orgs.queries.members(as(3), { orgId: a.id })).rejects.toThrow(/no such org/);
    expect(await orgs.commands.removeMember(as(1), { orgId: a.id, userId: 2 })).toEqual({ removed: true });
    expect(await orgs.queries.mine(as(2), {})).toEqual([]);
  });
});

describe("who may change an org", () => {
  it("is whoever manages that org, whichever one they're in", async () => {
    // User 2 is an admin in org 1 only (a role there), user 3 a member with every operation allowed by name.
    const roles = async (caller: { userId: number; orgId?: number }, action: string) =>
      action !== "orgs:manageAll" || caller.userId === 1 || (caller.userId === 2 && caller.orgId === 1);
    const t = createTestHost([createOrgsServer()], { authorize: roles as never });
    const orgs = t.host.client(orgsContract);
    const a = await orgs.commands.create(t.as(1), { slug: "a", name: "A" });
    const b = await orgs.commands.create(t.as(1), { slug: "b", name: "B" });
    expect(a.id).toBe(1);
    for (const userId of [2, 3]) await orgs.commands.saveMember(t.as(1), { orgId: a.id, userId });

    const admin = t.as(2, a.id);
    expect((await orgs.commands.update(admin, { orgId: a.id, name: "A2" })).name).toBe("A2");
    // The other org doesn't exist for them, from either side.
    for (const call of [admin, t.as(2, b.id)]) {
      await expect(orgs.commands.update(call, { orgId: b.id, archived: true })).rejects.toMatchObject({ status: 404 });
      await expect(orgs.commands.saveMember(call, { orgId: b.id, userId: 2 })).rejects.toMatchObject({ status: 404 });
      expect((await orgs.queries.mine(call, {})).map((m) => m.org.slug)).toEqual(["a"]);
    }
    const member = t.as(3, a.id);
    await expect(orgs.commands.create(member, { slug: "c", name: "C" })).rejects.toMatchObject({ status: 403 });
    await expect(orgs.commands.update(member, { orgId: a.id, name: "Mine" })).rejects.toMatchObject({ status: 403 });
    await expect(orgs.commands.saveDivision(member, { orgId: a.id, name: { en: "X" } })).rejects.toMatchObject({ status: 403 });
    await expect(orgs.commands.saveMember(member, { orgId: a.id, userId: 3, attributes: {} })).rejects.toMatchObject({ status: 403 });
    await expect(orgs.commands.removeMember(member, { orgId: a.id, userId: 2 })).rejects.toMatchObject({ status: 403 });
  });
});

describe("orgs for rules and AI", () => {
  it("announces people joining and leaving, and tells AI about a member and an org", async () => {
    const { orgs, as } = setup();
    const a = await orgs.commands.create(as(1), { slug: "a", name: "A s.r.o." });
    const centre = await orgs.commands.saveDivision(as(1), { orgId: a.id, name: { en: "Training centre", cs: "Výcvikové centrum" } });
    await orgs.commands.saveMember(as(1), { orgId: a.id, userId: 2, divisionIds: [centre.id], attributes: { contract: "DPP" } });
    expect((await orgs.queries.automation(as(1), { language: "en" })).triggers.map((t) => t.key)).toEqual(["memberAdded", "memberRemoved"]);

    const [member] = await orgs.queries.context(as(2, a.id), { refs: ["user:2"], language: "cs" });
    expect(member).toMatchObject({ ref: "user:2", title: "Člen A s.r.o.", facts: { divize: "Výcvikové centrum", contract: "DPP" } });
    const [org] = await orgs.queries.context(as(2, a.id), { refs: [`org:${a.id}`], language: "en" });
    expect(org).toMatchObject({ title: "A s.r.o.", facts: { members: 1, divisions: "Training centre" } });
    // Someone outside the org learns nothing.
    expect(await orgs.queries.context(as(3, a.id), { refs: ["user:2", `org:${a.id}`], language: "en" })).toEqual([]);
  });
});

describe("membership events", () => {
  it("fires memberAdded once per new membership and memberRemoved when it goes", async () => {
    const { defineServerModule } = await import("@hakeee/module-host/server");
    const heard: string[] = [];
    const listener = defineServerModule({
      id: "listener",
      requires: [orgsContract],
      setup: (ctx) => {
        ctx.on(orgsContract, "memberAdded", (_c, p) => void heard.push(`added ${p.userId} to ${p.orgId}`));
        ctx.on(orgsContract, "memberRemoved", (_c, p) => void heard.push(`removed ${p.userId} from ${p.orgId}`));
      },
    });
    const t = createTestHost([createOrgsServer(), listener], { authorize: authorize as never });
    const orgs = t.host.client(orgsContract);
    const a = await orgs.commands.create(t.as(1), { slug: "a", name: "A" });
    await orgs.commands.saveMember(t.as(1), { orgId: a.id, userId: 2 });
    await orgs.commands.saveMember(t.as(1), { orgId: a.id, userId: 2, activeTo: "2027-01-01" });
    await orgs.commands.removeMember(t.as(1), { orgId: a.id, userId: 2 });
    expect(heard).toEqual([`added 2 to ${a.id}`, `removed 2 from ${a.id}`]);
  });
});

describe("typed membership attributes", () => {
  const attributes = [
    { key: "contract", label: { en: "Contract", cs: "Smlouva" }, kind: "choice" as const, choices: ["HPP", "DPP", "OSVČ"], required: true },
    { key: "hours", label: { en: "Hours a week", cs: "Hodin týdně" }, kind: "number" as const },
    { key: "first_aid", label: { en: "First aid course", cs: "Kurz první pomoci" }, kind: "yesNo" as const },
    { key: "until", label: "Until", kind: "date" as const },
  ];

  it("checks declared attributes on save, keeps the app's others, and offers them as fields", async () => {
    const t = createTestHost([createOrgsServer({ attributes })], { authorize: authorize as never });
    const orgs = t.host.client(orgsContract);
    const a = await orgs.commands.create(t.as(1), { slug: "a", name: "A" });
    expect(await orgs.queries.attributeFields(t.as(2), { language: "cs" })).toEqual([
      { key: "contract", label: "Smlouva", kind: "choice", required: true, choices: ["HPP", "DPP", "OSVČ"] },
      { key: "hours", label: "Hodin týdně", kind: "number" },
      { key: "first_aid", label: "Kurz první pomoci", kind: "yesNo" },
      { key: "until", label: "Until", kind: "date" },
    ]);

    // Adding someone without attributes is fine; saving attributes needs the required ones, of their kind.
    await orgs.commands.saveMember(t.as(1), { orgId: a.id, userId: 2 });
    await expect(orgs.commands.saveMember(t.as(1), { orgId: a.id, userId: 2, attributes: { hours: 20 } })).rejects.toThrow(/contract/);
    await expect(orgs.commands.saveMember(t.as(1), { orgId: a.id, userId: 2, attributes: { contract: "Other" } })).rejects.toThrow(/contract/);
    await expect(orgs.commands.saveMember(t.as(1), { orgId: a.id, userId: 2, attributes: { contract: "DPP", until: "soon" } })).rejects.toThrow(/until/);
    const saved = await orgs.commands.saveMember(t.as(1), {
      orgId: a.id,
      userId: 2,
      attributes: { contract: "DPP", hours: "12,5", first_aid: true, until: null, badge: "B-17" },
    });
    expect(saved.attributes).toEqual({ badge: "B-17", contract: "DPP", hours: 12.5, first_aid: true });

    const [member] = await orgs.queries.context(t.as(2, a.id), { refs: ["user:2"], language: "cs" });
    expect(member!.facts).toMatchObject({ Smlouva: "DPP", "Hodin týdně": 12.5, "Kurz první pomoci": "ano", badge: "B-17" });
  });

  it("lets rules test who joined by their attributes", async () => {
    const t = createTestHost([createOrgsServer({ attributes })], { authorize: authorize as never });
    const orgs = t.host.client(orgsContract);
    const [added] = (await orgs.queries.automation(t.as(1), { language: "en" })).triggers;
    expect(added!.fields.filter((f) => f.path.startsWith("attributes."))).toEqual([
      { path: "attributes.contract", label: "Contract", kind: "choice", choices: ["HPP", "DPP", "OSVČ"].map((c) => ({ value: c, label: c })) },
      { path: "attributes.hours", label: "Hours a week", kind: "number" },
      { path: "attributes.first_aid", label: "First aid course", kind: "boolean" },
      { path: "attributes.until", label: "Until", kind: "date" },
    ]);
    expect(() => createOrgsServer({ attributes: [{ key: "x", label: "X", kind: "choice" }] })).toThrow(/needs choices/);
  });
});
