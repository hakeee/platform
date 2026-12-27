import { defineServerModule, type ServerContext } from "@hakeee/module-host/server";
import { createTestHost } from "@hakeee/testing";
import { describe, expect, it } from "vitest";
import { pushContract } from "./contract.js";
import { createPushServer, inQuietHours, isPushService, namesInFull } from "./server.js";

const sent: { endpoint: string; payload: string }[] = [];
const gone = new Set<string>();

function setup() {
  const t = createTestHost([
    createPushServer({
      subject: "mailto:admin@example.com",
      sender: () => ({
        send: async (sub, payload) => {
          if (gone.has(sub.endpoint)) throw Object.assign(new Error("Gone"), { statusCode: 410 });
          sent.push({ endpoint: sub.endpoint, payload });
        },
      }),
    }),
  ]);
  return { ...t, push: t.host.client(pushContract) };
}
const keys = { p256dh: "BNc", auth: "x" };

describe("push", () => {
  it("accepts only browser push services", () => {
    expect(isPushService("https://fcm.googleapis.com/fcm/send/abc")).toBe(true);
    expect(isPushService("https://updates.push.services.mozilla.com/wpush/v2/x")).toBe(true);
    expect(isPushService("https://evil.example/push.services.mozilla.com")).toBe(false);
    expect(isPushService("http://fcm.googleapis.com/x")).toBe(false);
    expect(isPushService("https://fcm.googleapis.com:8443/x")).toBe(false);
  });

  it("generates VAPID keys once, subscribes, notifies and drops gone subscriptions", async () => {
    sent.length = 0;
    const { push, as } = setup();
    const { key } = await push.queries.publicKey(as(1), {});
    expect(key).toMatch(/^[A-Za-z0-9_-]{80,}$/);
    expect((await push.queries.publicKey(as(2), {})).key).toBe(key);

    await expect(push.commands.subscribe(as(1), { endpoint: "https://example.com/x", keys })).rejects.toThrow(/push service/);
    await push.commands.subscribe(as(1), { endpoint: "https://fcm.googleapis.com/a", keys });
    expect(await push.commands.subscribe(as(1), { endpoint: "https://fcm.googleapis.com/b", keys })).toEqual({ devices: 2 });
    // The same browser, now someone else's.
    await push.commands.subscribe(as(2), { endpoint: "https://fcm.googleapis.com/b", keys });
    expect(await push.queries.mine(as(1), {})).toEqual({ devices: 1 });

    gone.add("https://fcm.googleapis.com/a");
    expect(await push.commands.notify(as(1), { userIds: [1, 2], title: "Not logged", body: "2 lessons today", url: "/" })).toEqual({
      sent: 1,
      removed: 1,
      failed: 0,
      emailed: 0,
    });
    expect(JSON.parse(sent[0]!.payload)).toEqual({ title: "Not logged", body: "2 lessons today", url: "/" });
    expect(await push.queries.mine(as(1), {})).toEqual({ devices: 0 });
  });
});

describe("push for rules", () => {
  it("notifies people's browsers as an action", async () => {
    sent.length = 0;
    const { push, as } = setup();
    await push.commands.subscribe(as(3), { endpoint: "https://fcm.googleapis.com/fcm/send/rule", keys });
    expect((await push.queries.automation(as(1), { language: "cs" })).actions.map((a) => [a.key, a.label])).toEqual([
      ["notify", "Upozornit lidi (v prohlížeči)"],
    ]);
    const { result } = await push.commands.automate(as(9), {
      action: "notify",
      params: { people: "3", title: "Task overdue", body: "Book the hall", url: "https://evil.example" },
      payload: {},
      language: "en",
      ruleId: 1,
    });
    expect(result).toEqual({ sent: 1 });
    expect(JSON.parse(sent.at(-1)!.payload)).toEqual({ title: "Task overdue", body: "Book the hall" });
  });
});

describe("the inbox", () => {
  it("keeps what notify sent per person and org, unread until marked, removable", async () => {
    const { push, as } = setup();
    // No browser subscribed: it's still in the inbox.
    expect(await push.commands.notify(as(1, 1), { userIds: [2, 3, 2], title: "Lesson moved", body: "To 10:00", url: "/lessons/4" })).toEqual({
      sent: 0,
      removed: 0,
      failed: 0,
      emailed: 0,
    });
    await push.commands.notify(as(1, 1), { userIds: [2], title: "Second", body: "" });
    await push.commands.notify(as(1, 2), { userIds: [2], title: "Other studio", body: "" });
    await push.commands.notify(as(1, 1), { userIds: [2], title: "Browser only", body: "", inbox: false });

    const inbox = await push.queries.inbox(as(2, 1), {});
    expect(inbox.unread).toBe(2);
    expect(inbox.items.map((i) => [i.title, i.url, i.readAt])).toEqual([
      ["Second", null, null],
      ["Lesson moved", "/lessons/4", null],
    ]);
    expect((await push.queries.inbox(as(2, 2), {})).items.map((i) => i.title)).toEqual(["Other studio"]);
    expect((await push.queries.inbox(as(3, 1), {})).unread).toBe(1);
    expect((await push.queries.inbox(as(2, 1), { limit: 1 })).more).toBe(true);

    // Someone else's ids do nothing.
    const [second, first] = inbox.items;
    expect(await push.commands.markRead(as(3, 1), { ids: [second!.id] })).toEqual({ unread: 1 });
    expect(await push.commands.markRead(as(2, 1), { ids: [second!.id] })).toEqual({ unread: 1 });
    expect((await push.queries.inbox(as(2, 1), { unread: true })).items.map((i) => i.id)).toEqual([first!.id]);
    expect(await push.commands.remove(as(2, 1), { read: true })).toEqual({ removed: 1, unread: 1 });
    expect(await push.commands.markRead(as(2, 1), { all: true })).toEqual({ unread: 0 });
    expect(await push.commands.remove(as(2, 1), { ids: [first!.id] })).toEqual({ removed: 1, unread: 0 });
    expect((await push.queries.inbox(as(2, 1), {})).items).toEqual([]);
    expect((await push.queries.inbox(as(2, 2), {})).unread).toBe(1);
  });

  it("drops read notifications past keepReadDays when new ones come", async () => {
    let clock = 0;
    const t = createTestHost([
      createPushServer({ subject: "mailto:a@example.com", sender: () => ({ send: async () => {} }), now: () => clock, keepReadDays: 1 }),
    ]);
    const push = t.host.client(pushContract);
    await push.commands.notify(t.as(1), { userIds: [2], title: "Old, read", body: "" });
    await push.commands.notify(t.as(1), { userIds: [2], title: "Old, unread", body: "" });
    const old = (await push.queries.inbox(t.as(2), {})).items.find((i) => i.title === "Old, read")!;
    await push.commands.markRead(t.as(2), { ids: [old.id] });
    clock = 2 * 86_400_000;
    await push.commands.notify(t.as(1), { userIds: [2], title: "New", body: "" });
    expect((await push.queries.inbox(t.as(2), {})).items.map((i) => i.title)).toEqual(["New", "Old, unread"]);
  });

  it("files rules' notifications under the rule's org", async () => {
    const { push, as } = setup();
    await push.commands.automate(as(9, 2), { action: "notify", params: { people: "3", title: "Overdue", body: "" }, payload: {}, language: "en", ruleId: 1 });
    expect((await push.queries.inbox(as(3, 2), {})).items.map((i) => i.title)).toEqual(["Overdue"]);
    expect((await push.queries.inbox(as(3, 1), {})).items).toEqual([]);
  });
});

describe("push privacy", () => {
  it("exports and erases a person's devices and notifications", async () => {
    // biome-ignore lint: any contract
    let privacy: ServerContext<any, any, any>["privacy"];
    const coordinator = defineServerModule({ id: "coord", setup: (ctx) => void (privacy = ctx.privacy) });
    const t = createTestHost([createPushServer({ subject: "mailto:a@example.com", sender: () => ({ send: async () => {} }), now: () => 5 }), coordinator]);
    const push = t.host.client(pushContract);
    await push.commands.subscribe(t.as(2), { endpoint: "https://fcm.googleapis.com/p", keys });
    await push.commands.notify(t.as(1, 1), { userIds: [2], title: "Hi", body: "There" });
    expect(await privacy!.run("export", t.as(1), "user", 2)).toEqual([
      { module: "push", result: { pushDevices: 1, notifications: [{ title: "Hi", body: "There", url: null, createdAt: 5, readAt: null }] } },
    ]);
    expect(await privacy!.run("erase", t.as(1), "user", 2)).toEqual([{ module: "push", result: { removed: 1, notifications: 1 } }]);
    expect(await privacy!.run("export", t.as(1), "user", 2)).toEqual([]);
  });

  it("erases an erased client's name from colleagues' notifications, and lists near matches", async () => {
    // biome-ignore lint: any contract
    let privacy: ServerContext<any, any, any>["privacy"];
    const coordinator = defineServerModule({ id: "coord", setup: (ctx) => void (privacy = ctx.privacy) });
    const t = createTestHost([createPushServer({ subject: "mailto:a@example.com", sender: () => ({ send: async () => {} }) }), coordinator]);
    const push = t.host.client(pushContract);
    await push.commands.notify(t.as(1, 1), { userIds: [2, 3], title: "Booking request: Anna Malá", body: "Training centre, 28 Dec" });
    await push.commands.notify(t.as(1, 1), { userIds: [2], title: "Jan offers you a session", body: "ANNA MALA · 2026-12-28 17:00" });
    await push.commands.notify(t.as(1, 1), { userIds: [2], title: "Booking request: Hanna Malá", body: "Somebody else" });
    await push.commands.notify(t.as(1, 1), { userIds: [2], title: "Mrs Malá called", body: "" });
    await push.commands.notify(t.as(1, 2), { userIds: [2], title: "Booking request: Anna Malá", body: "another company's client" });
    const [report] = await privacy!.run("erase", t.as(1, 1), "client", 4, { terms: ["Anna Malá", "Anna", "Malá"] });
    expect(report!.result.removed).toBe(3);
    expect(report!.result.review?.map((r) => r.excerpt)).toEqual(["Booking request: Hanna Malá · Somebody else", "Mrs Malá called · "]);
    expect((await push.queries.inbox(t.as(2, 2), { limit: 10 })).items).toHaveLength(1);
    expect(namesInFull("Booking request: Anna Malá", "anna mala")).toBe(true);
    expect(namesInFull("Joanna Malá", "Anna Malá")).toBe(false);
  });
});

describe("push delivery", () => {
  it("sends to several browsers at once, so a slow push service doesn't hold up the rest", async () => {
    let inFlight = 0;
    let most = 0;
    const t = createTestHost([
      createPushServer({
        subject: "mailto:a@example.com",
        sender: () => ({
          send: async () => {
            most = Math.max(most, ++inFlight);
            await new Promise((r) => setTimeout(r, 30));
            inFlight--;
          },
        }),
      }),
    ]);
    const push = t.host.client(pushContract);
    for (const n of [1, 2, 3, 4, 5]) await push.commands.subscribe(t.as(n), { endpoint: `https://fcm.googleapis.com/p${n}`, keys });
    const started = Date.now();
    expect(await push.commands.notify(t.as(1, 1), { userIds: [1, 2, 3, 4, 5], title: "Hi", body: "" })).toMatchObject({ sent: 5 });
    expect(most).toBe(5);
    expect(Date.now() - started).toBeLessThan(140);
  });
});

describe("notification preferences", () => {
  function prefsSetup(clock: () => number) {
    sent.length = 0;
    const emailed: { userIds: number[]; title: string; kind: string; language?: string }[] = [];
    const t = createTestHost([
      createPushServer({
        subject: "mailto:admin@example.com",
        now: clock,
        sender: () => ({ send: async (sub, payload) => void sent.push({ endpoint: sub.endpoint, payload }) }),
        kinds: { mention: { label: { en: "Mentions", cs: "Zmínky" }, email: true }, invoice: { label: "Invoices", push: false } },
        email: (_call, m) => void emailed.push({ userIds: m.userIds, title: m.title, kind: m.kind, language: m.language }),
        // User 3 reads Czech.
        languageOf: (_call, ids) => ids.map((userId) => ({ userId, language: userId === 3 ? "cs" : "en" })),
      }),
    ]);
    return { ...t, push: t.host.client(pushContract), emailed };
  }

  it("sends each kind by the person's channels, the kind's defaults until they choose", async () => {
    const { push, as, emailed } = prefsSetup(() => Date.UTC(2026, 11, 1, 12));
    await push.commands.subscribe(as(2), { endpoint: "https://fcm.googleapis.com/p2", keys });
    expect((await push.queries.preferences(as(2, 1), { language: "cs" })).kinds).toEqual([
      { key: "general", label: "Vše ostatní", inbox: true, push: true, email: false },
      { key: "mention", label: "Zmínky", inbox: true, push: true, email: true },
      { key: "invoice", label: "Invoices", inbox: true, push: false, email: false },
    ]);
    expect(await push.commands.notify(as(1, 1), { userIds: [2], title: "Jan mentioned you", body: "", kind: "mention" })).toEqual({
      sent: 1,
      removed: 0,
      failed: 0,
      emailed: 1,
    });
    expect(emailed).toEqual([{ userIds: [2], title: "Jan mentioned you", kind: "mention", language: "en" }]);
    expect((await push.commands.notify(as(1, 1), { userIds: [2], title: "FV1 paid", body: "", kind: "invoice" })).sent).toBe(0);

    // User 2 turns mentions down to the app only, in org 1; org 2 keeps the defaults.
    await push.commands.savePreferences(as(2, 1), { kinds: [{ key: "mention", inbox: true, push: false, email: false }] });
    expect(await push.commands.notify(as(1, 1), { userIds: [2], title: "Again", body: "", kind: "mention" })).toMatchObject({ sent: 0, emailed: 0 });
    expect(await push.commands.notify(as(1, 2), { userIds: [2], title: "Elsewhere", body: "", kind: "mention" })).toMatchObject({ sent: 1, emailed: 1 });
    await push.commands.savePreferences(as(2, 1), { kinds: [{ key: "general", inbox: false, push: false, email: false }] });
    await push.commands.notify(as(1, 1), { userIds: [2], title: "Unwanted", body: "" });
    expect((await push.queries.inbox(as(2, 1), {})).items.map((i) => i.title)).toEqual(["Again", "FV1 paid", "Jan mentioned you"]);
    await expect(push.commands.savePreferences(as(2, 1), { kinds: [{ key: "nope", inbox: true, push: true, email: true }] })).rejects.toThrow(/no kind/);
  });

  it("writes a notification given per language in each person's", async () => {
    const { push, as, emailed } = prefsSetup(() => Date.UTC(2026, 11, 1, 12));
    await push.commands.subscribe(as(3), { endpoint: "https://fcm.googleapis.com/p3", keys });
    await push.commands.notify(as(1, 1), {
      userIds: [2, 3, 4],
      title: { en: "Jan mentioned you", cs: "Jan vás zmínil" },
      body: "Agility",
      kind: "mention",
    });
    expect((await push.queries.inbox(as(2, 1), {})).items.map((i) => i.title)).toEqual(["Jan mentioned you"]);
    expect((await push.queries.inbox(as(3, 1), {})).items.map((i) => [i.title, i.body])).toEqual([["Jan vás zmínil", "Agility"]]);
    expect(JSON.parse(sent.at(-1)!.payload)).toMatchObject({ title: "Jan vás zmínil" });
    // One email per language.
    expect(emailed).toEqual([
      { userIds: [2, 4], title: "Jan mentioned you", kind: "mention", language: "en" },
      { userIds: [3], title: "Jan vás zmínil", kind: "mention", language: "cs" },
    ]);
  });

  it("holds browser pushes back in quiet hours, which may run past midnight", async () => {
    let clock = Date.UTC(2026, 11, 1, 22, 30); // 23:30 in Prague
    const { push, as } = prefsSetup(() => clock);
    await push.commands.subscribe(as(2), { endpoint: "https://fcm.googleapis.com/q", keys });
    await expect(push.commands.savePreferences(as(2, 1), { quiet: { from: "22:00", to: "07:00", timeZone: "Mars/Olympus" } })).rejects.toThrow(/time zone/);
    expect((await push.commands.savePreferences(as(2, 1), { quiet: { from: "22:00", to: "07:00", timeZone: "Europe/Prague" } })).quiet).toEqual({
      from: "22:00",
      to: "07:00",
      timeZone: "Europe/Prague",
    });
    expect((await push.commands.notify(as(1, 1), { userIds: [2], title: "Late", body: "" })).sent).toBe(0);
    expect((await push.queries.inbox(as(2, 1), {})).unread).toBe(1);
    clock = Date.UTC(2026, 11, 2, 7, 0); // 08:00
    expect((await push.commands.notify(as(1, 1), { userIds: [2], title: "Morning", body: "" })).sent).toBe(1);
    expect(inQuietHours({ from: "09:00", to: "17:00", timeZone: "UTC" }, Date.UTC(2026, 0, 1, 12))).toBe(true);
    expect(inQuietHours({ from: "09:00", to: "17:00", timeZone: "UTC" }, Date.UTC(2026, 0, 1, 17))).toBe(false);
    await push.commands.savePreferences(as(2, 1), { quiet: null });
    expect((await push.queries.preferences(as(2, 1), {})).quiet).toBeNull();
  });
});
