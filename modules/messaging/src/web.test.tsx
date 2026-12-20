import { button, byLabel, click, mountWeb, submit, type, unmountWeb, until } from "@hakeee/testing/web";
import { defineContract } from "@hakeee/module-host";
import { createWebHost, memoryHistory, webModule, type PageProps } from "@hakeee/module-host/web";
import { createTestHost } from "@hakeee/testing";
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { messagingContract } from "./contract.js";
import { createMessagingServer, type Transport } from "./server.js";
import { messagingWeb } from "./web.js";

const templates = {
  invite: {
    label: "Pozvánka",
    placeholders: ["name", "link", "business"],
    secret: ["link"],
    defaults: {
      cs: { subject: "Pozvánka do {business}", body: "Dobrý den, {name},\n\nodkaz: {link}" },
      en: { subject: "Invite to {business}", body: "Hello {name},\n\nlink: {link}" },
    },
  },
  note: { label: "Poznámky z lekce", placeholders: ["name", "note"], defaults: { cs: { subject: "Poznámky pro {name}", body: "{note}" } } },
};

// An app's client page with the client's emails on it.
const clientsContract = defineContract({ id: "clients", version: 1, pages: { detail: { path: "/clients/:id", params: z.object({ id: z.coerce.number() }) } } });
const clients = webModule({ contract: clientsContract, requires: [messagingContract] });
const clientsWeb = clients.define({
  pages: {
    detail: ({ params }: PageProps<typeof clientsContract.pages.detail>) => (
      <clients.Component of={messagingContract.components.MessageHistory} about={`client:${params.id}`} />
    ),
  },
});

afterEach(unmountWeb);

function setup(path: string, transport: Transport | null, access?: (caller: { userId: number }, action: string) => boolean) {
  const t = createTestHost(
    [
      createMessagingServer({
        templates,
        languages: ["cs", "en"],
        transport,
        senderOf: () => ({ from: "info@a.example", vars: { business: "A Training" } }),
        autoSend: false,
      }),
    ],
    access ? { authorize: (async (caller: { userId: number }, action: string) => access(caller, action)) as never } : {},
  );
  t.sqlite.prepare("UPDATE user SET display_name = ? WHERE id = ?").run("Tereza", 3);
  const messaging = t.host.client(messagingContract);
  const mount = (userId = 2) =>
    mountWeb(t, { serve: [messagingContract], modules: [clientsWeb, messagingWeb], path, language: "cs", userId, ...(access ? { access } : {}) });
  return { ...t, messaging, mount };
}

const text = () => document.body.textContent ?? "";
const row = (id: number) => document.querySelector<HTMLElement>(`[data-message="${id}"]`)!;

describe("outbox", () => {
  it("shows held emails without their secrets, filters by status, and sends them once a server is set up", async () => {
    let failing = true;
    const transport: Transport = {
      send: async (email) => {
        if (failing && email.to === "jana@example.com") throw new Error("connect ECONNREFUSED");
      },
    };
    const { messaging, as, mount } = setup("/messages", transport);
    const invite = await messaging.commands.send(as(3, 1), {
      to: "jana@example.com",
      toName: "Jana",
      template: "invite",
      language: "cs",
      vars: { name: "Jana", link: "https://app.example/i/SECRET" },
    });
    const note = await messaging.commands.send(as(2, 1), {
      to: "petr@example.com",
      template: "note",
      language: "cs",
      vars: { name: "Petr", note: "Skvělá práce." },
    });
    await messaging.commands.deliver(as(2, 1), {});
    // The invite failed; the note went out.
    mount();

    await until(() => expect(text()).toContain("Pozvánka do A Training"));
    expect(text()).toContain("Odesílá se z adresy info@a.example.");
    expect(row(note.id).textContent).toContain("Odesláno");
    expect(row(note.id).textContent).toContain("napsal(a) vy");
    expect(row(invite.id).textContent).toContain("Selhalo");
    // Names load on their own (<PersonName>): "#3" until then.
    await until(() => expect(row(invite.id).textContent).toContain("napsal(a) Tereza"));
    expect(row(invite.id).textContent).toContain("Chyba: connect ECONNREFUSED");
    expect(row(invite.id).textContent).toContain("Komu: Jana <jana@example.com>");

    await click(button("Zobrazit", row(invite.id)));
    expect(row(invite.id).textContent).toContain("odkaz: [hidden]");
    expect(text()).not.toContain("SECRET");

    await click(button("Selhalo"));
    await until(() => {
      expect(document.querySelector(`[data-message="${note.id}"]`)).toBeNull();
      expect(row(invite.id)).not.toBeNull();
    });

    await click(button("Odeslat znovu", row(invite.id)));
    await until(() => expect(row(invite.id).textContent).toContain("2 pokusy"));
    failing = false;
    await click(button("Odeslat znovu", row(invite.id)));
    await until(() => expect(text()).toContain("Žádné e-maily v tomto stavu."));
    await click(button("Vše"));
    await until(() => expect(row(invite.id).textContent).toContain("Odesláno"));
  });

  it("says when no mail server is set up", async () => {
    const { messaging, as, mount } = setup("/messages", null);
    const held = await messaging.commands.send(as(2, 1), { to: "petr@example.com", template: "note", language: "cs", vars: { name: "Petr", note: "x" } });
    mount();
    await until(() => expect(text()).toContain("Není nastavený poštovní server"));
    await click(button("Odeslat znovu", row(held.id)));
    await until(() => expect(text()).toContain("Poštovní server zatím není nastavený."));
  });
});

describe("MessageHistory", () => {
  it("lists only the emails about the record", async () => {
    const { messaging, as, mount } = setup("/clients/4", null);
    await messaging.commands.send(as(2, 1), {
      to: "a@example.com",
      template: "note",
      language: "cs",
      vars: { name: "Klient 4", note: "x" },
      about: "client:4",
    });
    await messaging.commands.send(as(2, 1), {
      to: "b@example.com",
      template: "note",
      language: "cs",
      vars: { name: "Klient 5", note: "x" },
      about: "client:5",
    });
    mount();
    await until(() => expect(text()).toContain("Poznámky pro Klient 4"));
    expect(text()).not.toContain("Klient 5");
  });
});

describe("templates", () => {
  it("rewords a template for the org, inserts placeholders, refuses secrets in the subject, and resets", async () => {
    const { messaging, as, mount } = setup("/messages/templates", null);
    mount();
    await until(() => expect(byLabel<HTMLInputElement>("Předmět").value).toBe("Pozvánka do {business}"));
    expect(text()).toContain("Výchozí text");

    await type(byLabel("Předmět"), "Vítejte v {business} {link}");
    await submit(byLabel("Předmět"));
    await until(() => expect(text()).toContain("Tajná značka (odkaz) smí být jen v textu"));

    await type(byLabel("Předmět"), "Vítejte v {business}");
    await type(byLabel("Text"), "Ahoj {name}, ");
    await click(byLabel("Vložit {link}"));
    expect(byLabel<HTMLTextAreaElement>("Text").value).toBe("Ahoj {name}, {link}");
    await submit(byLabel("Předmět"));
    await until(() => expect(text()).toContain("Uloženo."));
    await until(() => expect(text()).toContain("Upraveno pro vaši organizaci"));
    const cs = (await messaging.queries.templates(as(2, 1), {})).find((x) => x.key === "invite" && x.language === "cs")!;
    expect(cs).toMatchObject({ subject: "Vítejte v {business}", body: "Ahoj {name}, {link}", custom: true });

    // English is still the built-in text.
    await click(button("English"));
    await until(() => expect(byLabel<HTMLInputElement>("Předmět").value).toBe("Invite to {business}"));
    await click(button("Čeština"));
    await until(() => expect(byLabel<HTMLInputElement>("Předmět").value).toBe("Vítejte v {business}"));

    await click(button("Vrátit výchozí text"));
    await until(() => expect(byLabel<HTMLInputElement>("Předmět").value).toBe("Pozvánka do {business}"));
    expect(byLabel<HTMLTextAreaElement>("Text").value).toBe("Dobrý den, {name},\n\nodkaz: {link}");

    await act(async () => {
      const select = byLabel<HTMLSelectElement>("Šablona");
      select.value = "note";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await until(() => expect(byLabel<HTMLInputElement>("Předmět").value).toBe("Poznámky pro {name}"));
  });

  it("shows templates read-only to people who may not change them", async () => {
    const { mount } = setup("/messages/templates", null, (_caller, action) => !["messaging:saveTemplate", "messaging:resetTemplate"].includes(action));
    mount();
    await until(() => expect(byLabel<HTMLInputElement>("Předmět").readOnly).toBe(true));
    expect(document.querySelector('button[type="submit"]')).toBeNull();
    expect(text()).not.toContain("Zástupné značky");
  });

  it("is translated completely", () => {
    const host = createWebHost({ modules: [messagingWeb], baseUrl: "/m", history: memoryHistory("/") });
    expect(host.missingStrings(["en", "cs"])).toEqual({});
  });
});
