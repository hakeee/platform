import { button, click, mountWeb, unmountWeb, until } from "@hakeee/testing/web";
import { LanguageProvider } from "@hakeee/i18n/react";
import { defineContract } from "@hakeee/module-host";
import { defineServerModule } from "@hakeee/module-host/server";
import { portalFormsQuery, portalQuery, portalSubmitCommand } from "@hakeee/module-kit/portal";
import { createWebHost, memoryHistory, webModule, type PageProps } from "@hakeee/module-host/web";
import { createTestHost } from "@hakeee/testing";
import Fastify from "fastify";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { portalContract } from "./contract.js";
import { createPortalServer, type PortalMessage } from "./server.js";
import { PortalApp, portalWeb } from "./web.js";

// The app's client page, with the portal panel on it.
const clientsContract = defineContract({
  id: "clients",
  version: 1,
  pages: { detail: { path: "/clients/:id", params: z.object({ id: z.coerce.number() }) } },
});
const clients = webModule({ contract: clientsContract, requires: [portalContract] });
function ClientPage({ params }: PageProps<typeof clientsContract.pages.detail>) {
  return <clients.Component of={portalContract.components.PortalAccess} subject={`client:${params.id}`} />;
}
const clientsWeb = clients.define({ pages: { detail: ClientPage } });

let root: Root | undefined;
let realFetch: typeof fetch | undefined;
afterEach(() => {
  unmountWeb();
  act(() => root?.unmount());
  root = undefined;
  if (realFetch) globalThis.fetch = realFetch;
  history.replaceState(null, "", "/");
});

// A form for the client to sign, like the forms module's.
const consentContract = defineContract({
  id: "consent",
  version: 1,
  queries: { portal: portalQuery, portalForms: portalFormsQuery },
  commands: { portalSubmit: portalSubmitCommand },
});
const signed: unknown[] = [];
const consent = defineServerModule({
  contract: consentContract,
  implement: () => ({
    queries: {
      portal: () => [],
      portalForms: () =>
        signed.length
          ? []
          : [
              {
                id: "1",
                title: "Souhlas s focením",
                description: "Fotky z lekcí na našem webu.",
                fields: [
                  { key: "ok", label: "Souhlasím", kind: "yesNo" as const, required: true },
                  { key: "sign", label: "Podpis", kind: "signature" as const, required: true },
                ],
              },
            ],
    },
    commands: { portalSubmit: (_c, { answers }) => (signed.push(answers), { ok: true as const }) },
  }),
});

function setup() {
  const sent: PortalMessage[] = [];
  signed.length = 0;
  const t = createTestHost([
    consent,
    createPortalServer({
      sources: [consentContract],
      subjects: { client: { contact: (ref) => (ref.id === "4" ? { email: "anna@example.com", name: "Anna" } : null), access: () => true } },
      sections: {
        profile: { label: { en: "Your dog", cs: "Váš pes" }, items: () => [{ id: "dog", title: "Rex", body: "Border collie\nRecall: 8 of 10" }] },
      },
      actorOf: (orgId) => ({ userId: 9, sessionId: "automation", orgId }),
      deliver: (_call, m) => void sent.push(m),
      url: () => "http://localhost/portal",
      title: () => "Studio Praha",
    }),
  ]);
  return { ...t, sent, portal: t.host.client(portalContract) };
}

describe("portal access on a client's page", () => {
  it("emails a link and shows when, then ends access", async () => {
    const t = setup();
    mountWeb(t, { serve: [portalContract], modules: [clientsWeb, portalWeb], path: "/clients/4", language: "cs", userId: 2 });
    await until(() => expect(document.body.textContent).toContain("Nepřihlášen."));
    await click(button("Poslat odkaz do portálu"));
    await until(() => expect(document.querySelector('[role="status"]')?.textContent).toMatch(/^Odesláno na a\*\*\*@example\.com\. Odkaz platí do /));
    expect(t.sent).toHaveLength(1);
    await until(() => expect(document.querySelector("[data-links]")?.textContent).toContain("na a***@example.com"));
    // The link itself never reaches the staff page.
    expect(document.body.innerHTML).not.toContain(t.sent[0]!.url.split("#")[1]);

    await click(button("Ukončit přístup"));
    await click(button("Ukončit přístup", document.querySelector("section")!));
    await until(() => expect(document.querySelector('[role="status"]')?.textContent).toBe("Přístup ukončen."));
  });

  it("says when the client has no address", async () => {
    const t = setup();
    mountWeb(t, { serve: [portalContract], modules: [clientsWeb, portalWeb], path: "/clients/5", language: "cs", userId: 2 });
    await until(() => expect(button("Poslat odkaz do portálu")).toBeTruthy());
    await click(button("Poslat odkaz do portálu"));
    await until(() => expect(document.body.textContent).toContain("Klient nemá e-mailovou adresu."));
  });
});

describe("the client's portal", () => {
  /** The browser's fetch, served by the real routes, with a cookie jar. */
  async function browser(t: ReturnType<typeof setup>) {
    const app = Fastify();
    await app.register(t.host.publicRoutes, { prefix: "/p" });
    let cookie = "";
    realFetch = globalThis.fetch;
    globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
      const res = await app.inject({
        method: (init.method ?? "GET") as "GET",
        url,
        headers: { ...(init.headers as Record<string, string>), ...(cookie ? { cookie } : {}) },
        ...(init.body ? { payload: String(init.body) } : {}),
      });
      const set = res.headers["set-cookie"];
      if (set) cookie = String(set).includes("Max-Age=0") ? "" : String(set).split(";")[0]!;
      return new Response(res.statusCode === 204 ? null : res.body, {
        status: res.statusCode,
        headers: { "content-type": String(res.headers["content-type"] ?? "") },
      });
    }) as typeof fetch;
  }
  const open = async (hash: string) => {
    history.replaceState(null, "", `/portal${hash}`);
    const el = document.createElement("div");
    document.body.append(el);
    await act(async () => {
      root = createRoot(el);
      root.render(
        <LanguageProvider language="cs">
          <PortalApp baseUrl="/p/portal" />
        </LanguageProvider>,
      );
    });
  };

  it("signs in from the link, drops the token from the address bar, shows what's shared, and signs out", async () => {
    const t = setup();
    await browser(t);
    await t.portal.commands.invite(t.as(2, 1), { subject: "client:4" });
    await open(`#${t.sent[0]!.url.split("#")[1]}`);
    await until(() => expect(document.body.textContent).toContain("Dobrý den, Anna"));
    expect(location.hash).toBe("");
    expect(document.body.textContent).toContain("Studio Praha");
    expect(document.querySelector('[data-section="profile"]')?.textContent).toContain("Váš pesRexBorder collie\nRecall: 8 of 10");

    await click(button("Odhlásit se"));
    await until(() => expect(document.body.textContent).toContain("Jste odhlášeni."));
  });

  it("lets the client fill in and sign a form, checked before it's sent", async () => {
    const t = setup();
    await browser(t);
    await t.portal.commands.invite(t.as(2, 1), { subject: "client:4" });
    await open(`#${t.sent[0]!.url.split("#")[1]}`);
    const section = await until(() => {
      const found = document.querySelector('[data-section="forms"]');
      expect(found).not.toBeNull();
      return found!;
    });
    expect(section.textContent).toContain("K vyplněníSouhlas s focením");
    await click(button("Vyplnit"));
    await click(button("Odeslat"));
    await until(() => expect(document.body.textContent).toContain("Některé odpovědi je potřeba opravit."));
    expect(document.body.textContent).toContain("Vyplňte prosím.");
    expect(signed).toEqual([]);

    await click(document.querySelector('[role="checkbox"]')!);
    const name = document.querySelector<HTMLInputElement>('input[autocomplete="name"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(name, "Anna Malá");
      name.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click(button("Odeslat"));
    await until(() => expect(document.body.textContent).toContain("Děkujeme, máme to."));
    expect(signed).toEqual([{ ok: true, sign: "Anna Malá" }]);
    await until(() => expect(document.querySelector('[data-section="forms"]')).toBeNull());
  });

  it("says when a link has expired or was used", async () => {
    const t = setup();
    await browser(t);
    await open(`#${"x".repeat(43)}`);
    await until(() => expect(document.body.textContent).toContain("Platnost odkazu vypršela, nebo už byl použit."));
    expect(document.body.textContent).toContain("Požádejte nás o nový odkaz do portálu.");
  });

  it("is translated completely", () => {
    const host = createWebHost({ modules: [portalWeb], baseUrl: "/m", history: memoryHistory("/") });
    expect(host.missingStrings(["en", "cs"])).toEqual({});
  });
});
