import { createTestHost } from "@hakeee/testing";
import { describe, expect, it } from "vitest";
import { pushContract } from "./contract.js";
import { createPushServer, isPushService } from "./server.js";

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
