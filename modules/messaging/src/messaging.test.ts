import { defineServerModule, type ServerContext } from "@hakeee/module-host/server";
import { createTestHost } from "@hakeee/testing";
import { describe, expect, it } from "vitest";
import { messagingContract } from "./contract.js";
import { createMessagingServer, type OutgoingEmail, type Transport } from "./server.js";

const templates = {
  invite: {
    label: "Invite",
    placeholders: ["name", "link", "business"],
    secret: ["link"],
    defaults: {
      cs: { subject: "Pozvánka do {business}", body: "Dobrý den, {name},\n\nodkaz: {link}\n\n{business}" },
      en: { subject: "Invite to {business}", body: "Hello {name},\n\nlink: {link}\n\n{business}" },
    },
  },
  note: {
    label: "Lesson note",
    placeholders: ["name", "note"],
    defaults: { cs: { subject: "Poznámky pro {name}", body: "{note}" }, en: { subject: "Notes for {name}", body: "{note}" } },
  },
};

let privacy: ServerContext<any, any, any>["privacy"];
const coordinator = defineServerModule({ id: "coord", setup: (ctx) => void (privacy = ctx.privacy) });

function setup(transport: Transport | null, sendElsewhere = false) {
  let clock = Date.UTC(2026, 10, 30);
  const t = createTestHost([
    createMessagingServer({
      templates,
      languages: ["cs", "en"],
      transport,
      senderOf: (orgId) => ({ from: orgId === 2 ? "events@b.example" : "info@a.example", vars: { business: orgId === 2 ? "B Events" : "A Training" } }),
      autoSend: false,
      sendElsewhere,
      now: () => clock,
    }),
    coordinator,
  ]);
  return { ...t, messaging: t.host.client(messagingContract), advance: (ms: number) => (clock += ms) };
}

const recorder = () => {
  const sent: OutgoingEmail[] = [];
  let failNext = 0;
  const transport: Transport = {
    async send(email) {
      if (failNext > 0) {
        failNext--;
        throw Object.assign(new AggregateError([new Error("connect ECONNREFUSED 127.0.0.1:25")], ""), { code: "ESOCKET" });
      }
      sent.push(email);
    },
  };
  return { sent, transport, fail: (n: number) => (failNext = n) };
};

describe("messaging", () => {
  it("renders per org and language, hides secrets from the subject and wipes them once sent", async () => {
    const { sent, transport } = recorder();
    const { messaging, as } = setup(transport);
    const { status } = await messaging.commands.send(as(1, 2), {
      to: "jana@example.com",
      toName: "Jana",
      template: "invite",
      language: "cs",
      vars: { name: "Jana", link: "https://x/invite/SECRET" },
    });
    expect(status).toBe("queued");
    const [queued] = await messaging.queries.messages(as(1, 2), {});
    expect(queued).toMatchObject({ subject: "Pozvánka do B Events", status: "queued" });
    expect(queued!.text).toContain("odkaz: [hidden]");

    expect(await messaging.commands.deliver(as(1, 2), {})).toEqual({ sent: 1, failed: 0 });
    expect(sent[0]).toMatchObject({ from: "events@b.example", to: "jana@example.com", subject: "Pozvánka do B Events" });
    expect(sent[0]!.text).toContain("https://x/invite/SECRET");
    const [delivered] = await messaging.queries.messages(as(1, 2), {});
    expect(delivered!.status).toBe("sent");
    expect(await messaging.queries.messages(as(1, 1), {})).toEqual([]);
  });

  it("shows the client in the portal what was sent to their own address about them, secrets hidden", async () => {
    const { transport } = recorder();
    const { messaging, as } = setup(transport);
    const send = (to: string, about: string) =>
      messaging.commands.send(as(1, 2), { to, template: "invite", language: "en", vars: { name: "Jana", link: "https://x/invite/SECRET" }, about });
    await send("jana@example.com", "client:4");
    await send("office@b.example", "client:4"); // about her, to the office
    await send("jana@example.com", "client:5");
    const portal = (email?: string) => messaging.queries.portal(as(9, 2), { subject: "client:4", language: "en", ...(email === undefined ? {} : { email }) });
    expect(await portal("Jana@Example.com")).toEqual([]); // not sent yet
    await messaging.commands.deliver(as(1, 2), {});
    const items = await portal("Jana@Example.com");
    expect(items.map((i) => [i.section, i.sectionLabel])).toEqual([["emails", "Emails from us"]]);
    expect(items[0]!.body).not.toContain("SECRET");
    expect(await portal()).toEqual([]);
    expect(await messaging.queries.portal(as(9, 1), { subject: "client:4", email: "jana@example.com", language: "en" })).toEqual([]);
  });

  it("holds email without a mail server and retries failures with backoff", async () => {
    const held = setup(null);
    expect(
      (await held.messaging.commands.send(held.as(1, 1), { to: "a@example.com", template: "note", language: "en", vars: { name: "A", note: "x" } })).status,
    ).toBe("held");
    await expect(held.messaging.commands.retry(held.as(1, 1), { id: 1 })).rejects.toThrow(/no mail server/);

    const r = recorder();
    const { messaging, as, advance } = setup(r.transport);
    r.fail(1);
    await messaging.commands.send(as(1, 1), { to: "a@example.com", template: "note", language: "en", vars: { name: "A", note: "x" } });
    expect(await messaging.commands.deliver(as(1, 1), {})).toEqual({ sent: 0, failed: 1 });
    const [failed] = await messaging.queries.messages(as(1, 1), {});
    expect(failed).toMatchObject({ status: "failed", attempts: 1, error: "ESOCKET: connect ECONNREFUSED 127.0.0.1:25" });
    expect(await messaging.commands.deliver(as(1, 1), {})).toEqual({ sent: 0, failed: 0 }); // not due yet
    advance(61_000);
    expect(await messaging.commands.deliver(as(1, 1), {})).toEqual({ sent: 1, failed: 0 });
  });

  it("only queues when another process on the database sends", async () => {
    const { sent, transport } = recorder();
    const { messaging, as } = setup(transport, true);
    const input = { to: "a@example.com", template: "note", language: "en", vars: { name: "A", note: "x" } };
    expect((await messaging.commands.send(as(1, 1), input)).status).toBe("queued");
    expect(await messaging.commands.deliver(as(1, 1), {})).toEqual({ sent: 0, failed: 0 });
    expect(sent).toEqual([]);
    expect((await messaging.queries.messages(as(1, 1), {}))[0]!.status).toBe("queued");
  });

  it("lets each org override templates, but never with a secret in the subject", async () => {
    const { messaging, as } = setup(null);
    await expect(messaging.commands.saveTemplate(as(1, 1), { key: "invite", language: "en", subject: "Join: {link}", body: "x" })).rejects.toThrow(
      /only go in the text/,
    );
    await messaging.commands.saveTemplate(as(1, 1), { key: "note", language: "en", subject: "Your notes, {name}", body: "{note}" });
    const one = (await messaging.queries.templates(as(1, 1), {})).find((t) => t.key === "note" && t.language === "en");
    const two = (await messaging.queries.templates(as(1, 2), {})).find((t) => t.key === "note" && t.language === "en");
    expect([one?.subject, one?.custom, two?.subject, two?.custom]).toEqual(["Your notes, {name}", true, "Notes for {name}", false]);
    await expect(messaging.commands.send(as(1, 1), { to: "a@example.com", template: "nope", language: "en", vars: {} })).rejects.toThrow(/unknown template/);
    await expect(messaging.commands.send(as(1, 1), { to: "a@example.com", template: "note", language: "de", vars: {} })).rejects.toThrow(/unknown language/);
  });

  it("links emails to a person, keeps attachments and erases by subject", async () => {
    const { messaging, as } = setup(null);
    await messaging.commands.send(as(1, 1), {
      to: "b@example.com",
      template: "note",
      language: "en",
      vars: { name: "Bára", note: "Hi" },
      ref: "booking:7",
      attachments: [{ filename: "a.pdf", contentType: "application/pdf", base64: "JVBERg==" }],
    });
    await messaging.commands.send(as(1, 1), { to: "c@example.com", template: "note", language: "en", vars: { name: "Other", note: "About Bára" } });
    expect(await messaging.commands.link(as(1, 1), { ref: "booking:7", about: "client:4" })).toEqual({ linked: 1 });
    expect((await messaging.queries.messages(as(1, 1), { about: "client:4" }))[0]?.attachments).toEqual(["a.pdf"]);
    const [erased] = await privacy.run("erase", as(1, 1), "client", 4, { terms: ["Bára"] });
    expect(erased!.result).toMatchObject({ removed: 1, review: [{ ref: "message:2" }] });
  });
});

describe("messaging for rules and AI", () => {
  it("announces sent emails and ones it gave up on, sends templates as the automation account, and lists emails for AI", async () => {
    const heard: string[] = [];
    const listener = defineServerModule({
      id: "listener",
      requires: [messagingContract],
      setup: (ctx) => {
        ctx.on(messagingContract, "sent", (call, p) => void heard.push(`sent ${p.to} ${p.subject} as ${call.userId} org ${p.orgId}`));
        ctx.on(messagingContract, "failed", (_c, p) => void heard.push(`failed ${p.to} after ${p.attempts}`));
      },
    });
    const { sent, transport, fail } = recorder();
    let clock = Date.UTC(2026, 10, 30);
    const t = createTestHost([
      createMessagingServer({
        templates,
        languages: ["cs", "en"],
        transport,
        senderOf: () => ({ from: "info@a.example", vars: { business: "A" } }),
        autoSend: false,
        now: () => clock,
      }),
      listener,
    ]);
    const messaging = t.host.client(messagingContract);
    const catalog = await messaging.queries.automation(t.as(1, 1), { language: "en" });
    expect(catalog.actions[0]!.params[0]!.choices).toEqual([
      { value: "invite", label: "Invite" },
      { value: "note", label: "Lesson note" },
    ]);

    const { result } = await messaging.commands.automate(t.as(9, 1), {
      action: "send",
      params: { template: "note", to: "jana@example.com", vars: "name = Jana\nnote = Great work", about: "client:4" },
      payload: {},
      language: "cs",
      ruleId: 1,
    });
    expect(result).toEqual({ messageId: expect.any(Number) });
    await messaging.commands.deliver(t.as(9, 1), {});
    expect(sent.map((e) => [e.to, e.subject, e.text])).toEqual([["jana@example.com", "Poznámky pro Jana", "Great work"]]);
    expect(heard).toEqual(["sent jana@example.com Poznámky pro Jana as 9 org 1"]);
    await expect(
      messaging.commands.automate(t.as(9, 1), { action: "send", params: { template: "note", to: "{email}" }, payload: {}, language: "en", ruleId: 1 }),
    ).rejects.toThrow(/not an email address/);

    fail(10);
    await messaging.commands.send(t.as(9, 1), { to: "petr@example.com", template: "note", language: "en", vars: { name: "Petr", note: "x" } });
    for (let i = 0; i < 6; i++) {
      await messaging.commands.deliver(t.as(9, 1), {});
      clock += 13 * 3_600_000;
    }
    expect(heard.at(-1)).toBe("failed petr@example.com after 6");

    const [item] = await messaging.queries.context(t.as(1, 1), { refs: ["client:4"], language: "en" });
    expect(item).toMatchObject({ ref: "client:4", title: "Emails", text: "2026-11-30 sent: Poznámky pro Jana" });
  });
});
