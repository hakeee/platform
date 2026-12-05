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
    await expect(orgs.queries.get(as(2), { orgId: b.id })).rejects.toThrow(/no such org/);
    await expect(orgs.queries.members(as(3), { orgId: a.id })).rejects.toThrow(/no such org/);
    expect(await orgs.commands.removeMember(as(1), { orgId: a.id, userId: 2 })).toEqual({ removed: true });
    expect(await orgs.queries.mine(as(2), {})).toEqual([]);
  });
});
