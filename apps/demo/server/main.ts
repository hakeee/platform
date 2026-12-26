/**
 * The demo's API: every platform module in one module-host, with the built-in
 * IAM, on an in-memory SQLite database seeded with a small made-up company.
 * Restarting gives a fresh copy.
 *
 * No real login: the web app's person switcher sets the `demo_user` and
 * `demo_org` cookies, and every vault is unlocked. Don't deploy this.
 */
import {
  fakeEmbedder,
  fakeProvider,
  ollamaEmbedder,
  ollamaProvider,
  openAiCompatibleEmbedder,
  limitProvider,
  openAiCompatibleProvider,
  openAiCompatibleTranscriber,
  type Embedder,
  type Provider,
} from "@hakeee/ai";
import { createActivityServer } from "@hakeee/module-activity/server";
import { activityContract } from "@hakeee/module-activity/contract";
import { createAiServer } from "@hakeee/module-ai/server";
import { createAttuneServer } from "@hakeee/module-attune/server";
import { createCaptureServer } from "@hakeee/module-capture/server";
import { collectionsContract } from "@hakeee/module-collections/contract";
import { createCollectionsServer } from "@hakeee/module-collections/server";
import { createBillingServer } from "@hakeee/module-billing/server";
import { billingContract } from "@hakeee/module-billing/contract";
import { createBookingsServer } from "@hakeee/module-bookings/server";
import { bookingsContract } from "@hakeee/module-bookings/contract";
import { createCalendarServer } from "@hakeee/module-calendar/server";
import { createFieldsServer } from "@hakeee/module-fields/server";
import { fieldsContract } from "@hakeee/module-fields/contract";
import { createTimeServer } from "@hakeee/module-time/server";
import { createApprovalsServer } from "@hakeee/module-approvals/server";
import { createReportsServer } from "@hakeee/module-reports/server";
import { defineMetrics } from "@hakeee/module-kit/metrics";
import { approvalsContract } from "@hakeee/module-approvals/contract";
import { timeContract } from "@hakeee/module-time/contract";
import { createFilesServer } from "@hakeee/module-files/server";
import { createFormsServer } from "@hakeee/module-forms/server";
import { formsContract } from "@hakeee/module-forms/contract";
import { createIam } from "@hakeee/module-host/iam/server";
import { createServerHost, type Caller } from "@hakeee/module-host/server";
import { createMessagingServer, type Transport } from "@hakeee/module-messaging/server";
import { createNotesServer } from "@hakeee/module-notes/server";
import { createOrgsServer } from "@hakeee/module-orgs/server";
import { createPortalServer } from "@hakeee/module-portal/server";
import { portalContract } from "@hakeee/module-portal/contract";
import { createPushServer } from "@hakeee/module-push/server";
import { profileContract } from "@hakeee/module-profile/contract";
import { createProfileServer } from "@hakeee/module-profile/server";
import { createRulesServer } from "@hakeee/module-rules/server";
import { createSearchServer } from "@hakeee/module-search/server";
import { snippetsContract } from "@hakeee/module-snippets/contract";
import { orgsContract } from "@hakeee/module-orgs/contract";
import { aiContract } from "@hakeee/module-ai/contract";
import { createSnippetsServer } from "@hakeee/module-snippets/server";
import { createTasksServer } from "@hakeee/module-tasks/server";
import { createTelemetryServer } from "@hakeee/module-telemetry/server";
import { tasksContract } from "@hakeee/module-tasks/contract";
import { filesContract } from "@hakeee/module-files/contract";
import { messagingContract } from "@hakeee/module-messaging/contract";
import { pushContract } from "@hakeee/module-push/contract";
import { prototypesContract } from "@hakeee/module-prototypes/contract";
import { createPrototypesServer, providerModel, type PrototypeModel } from "@hakeee/module-prototypes/server";
import { attuneContract } from "@hakeee/module-attune/contract";
import { captureContract } from "@hakeee/module-capture/contract";
import { createLegacyScope, createVaultScope, deriveScopeKeys, generateDek, type VaultHandle } from "@hakeee/vault-service";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { otelRelay } from "@hakeee/otel/relay";
import Fastify, { type FastifyRequest } from "fastify";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { notesContract } from "@hakeee/module-notes/contract";
import { CLIENTS, clientsContract } from "../src/clients.js";
import { clientsServer } from "./clients.js";
import { PEOPLE, seed } from "./seed.js";

// PORT (devhost gives one) is the web server's; the API takes the port after it.
const PORT = Number(process.env.DEMO_API_PORT ?? (process.env.PORT ? Number(process.env.PORT) + 1 : 5180));
const WEB_ORIGIN = process.env.DEMO_WEB_ORIGIN ?? process.env.DEVHOST_URL ?? `http://localhost:${process.env.PORT ?? 5190}`;

// --- database and "accounts" --------------------------------------------------------------

const sqlite = new Database(":memory:");
sqlite.exec("CREATE TABLE user (id INTEGER PRIMARY KEY, display_name TEXT NOT NULL, email TEXT NOT NULL, created_at INTEGER NOT NULL)");
for (const p of PEOPLE) sqlite.prepare("INSERT INTO user VALUES (?, ?, ?, ?)").run(p.id, p.name, p.email, Date.now());
const db = drizzle(sqlite);

const deks = new Map<number, Buffer>(PEOPLE.map((p) => [p.id, generateDek()]));
const sessionOf = (userId: number) => `demo-${userId}`;
const vaultFor = (sessionId: string): VaultHandle | undefined => {
  const userId = Number(sessionId.replace("demo-", ""));
  const dek = deks.get(userId);
  return dek && { userId, scope: (name: string) => createVaultScope(name, deriveScopeKeys(dek, name)), legacy: createLegacyScope(dek) };
};

function cookie(request: FastifyRequest, name: string): string | undefined {
  for (const part of (request.headers.cookie ?? "").split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return decodeURIComponent(value.join("="));
  }
  return undefined;
}
const userOf = (request: FastifyRequest) => {
  const id = Number(cookie(request, "demo_user") ?? 1);
  return PEOPLE.some((p) => p.id === id) ? id : 1;
};
const memberOf = (userId: number, orgId: number) => !!sqlite.prepare("SELECT 1 FROM orgs_member WHERE user_id = ? AND org_id = ?").get(userId, orgId);
const orgsOf = (userIds: readonly number[]) => {
  const out = new Map<number, number[]>();
  for (const id of userIds)
    out.set(
      id,
      (sqlite.prepare("SELECT org_id AS orgId FROM orgs_member WHERE user_id = ?").all(id) as { orgId: number }[]).map((r) => r.orgId),
    );
  return out;
};

// --- modules ------------------------------------------------------------------------------

const iam = createIam({
  accounts: {
    list: () => sqlite.prepare("SELECT id, email, display_name AS displayName FROM user").all() as { id: number; email: string; displayName: string }[],
  },
  rootEmail: PEOPLE[0]!.email,
  policies: {
    // Everyday work: everything except administration.
    StaffAccess: {
      description: "Day-to-day work in every module; no administration (access, orgs, rules, templates, AI settings, shared library).",
      document: {
        version: 1,
        statements: [
          {
            effect: "allow",
            actions: ["*"],
            notActions: [
              "iam:*",
              "*:manage*",
              "orgs:create",
              "orgs:update",
              "orgs:saveDivision",
              "orgs:saveMember",
              "orgs:removeMember",
              "rules:save",
              "rules:setEnabled",
              "rules:remove",
              "messaging:saveTemplate",
              "messaging:resetTemplate",
              "ai:saveSettings",
            ],
          },
        ],
      },
    },
    // A person's own space: what the app learned about them, their inbox, their lists. Every operation acts on the
    // caller's own data only, so everyone gets it, read-only roles included.
    PersonalSpace: {
      description: "Your own space: suggestions the app makes you, your inbox, your collections, your prototypes.",
      document: {
        version: 1,
        statements: [
          { effect: "allow", actions: ["attune:*", "capture:*", "collections:*", "prototypes:*"] },
          // Reviewing what people share is the owner's (admins have it through AdministratorAccess).
          { effect: "deny", actions: ["prototypes:reviews", "prototypes:decideShare", "prototypes:brief", "prototypes:removeTemplate"] },
        ],
      },
    },
  },
  starterRoles: {
    admin: { description: "Full access.", policies: ["AdministratorAccess"] },
    staff: { description: "Day-to-day work, sees everyone's name.", policies: ["StaffAccess", "PeopleDirectory"] },
    viewer: {
      description: "Reads everything; sees only the names of people in the same organization.",
      policies: ["ReadOnlyAccess", "PeopleInMyOrg", "PersonalSpace"],
    },
  },
  people: { orgsOf },
});

// Records the demo's pages show notes and files on: clients 1-6 (see seed.ts). Everyone may.
const anyClient = { client: () => true, task: () => true };

const outbox: { to: string; subject: string }[] = [];
const transport: Transport = {
  async send(email) {
    // Addresses at bounce.example fail, so the outbox shows what a failure looks like.
    if (email.to.endsWith("@bounce.example")) throw new Error("550 5.1.1 mailbox unavailable");
    outbox.push({ to: email.to, subject: email.subject });
    console.log(`[mail] to ${email.to}: ${email.subject}`);
  },
};

// Search by meaning in pages: LLM_EMBED_MODEL on the LLM_URL server, or Ollama's OLLAMA_EMBED_MODEL (default bge-m3, many
// languages); without a model, a fake that knows a few words of the handbook mean the same ("won't come back" finds Recall).
const embedder: Embedder =
  process.env.LLM_URL && process.env.LLM_EMBED_MODEL
    ? openAiCompatibleEmbedder({ id: "local", baseUrl: process.env.LLM_URL, model: process.env.LLM_EMBED_MODEL, kind: "local" })
    : process.env.OLLAMA_URL
      ? ollamaEmbedder({ baseUrl: process.env.OLLAMA_URL, model: process.env.OLLAMA_EMBED_MODEL ?? "bge-m3" })
      : fakeEmbedder({
          synonyms: [
            ["recall", "come", "přivolání", "přijde", "přiběhne", "nechodí"],
            ["lead", "leash", "pulls", "pulling", "vodítko", "vodítku", "tahá"],
            ["price", "cost", "costs", "ceník", "kolik", "stojí"],
          ],
        });

// AI_ROUTER_URL (Repo Atlas's ai-router): auto-picks per task unless AI_ROUTER_MODEL pins one.
// LLM_URL: a local server speaking the OpenAI API (colibri, llama.cpp, LM Studio); OLLAMA_URL: Ollama; neither: a fake model.
// A local server with one slot takes one request at a time (LLM_CONCURRENT, default 1); the rest wait their turn here.
const providers: Provider[] = process.env.AI_ROUTER_URL
  ? [
      limitProvider(
        openAiCompatibleProvider({ id: "router", baseUrl: process.env.AI_ROUTER_URL, model: process.env.AI_ROUTER_MODEL || undefined, kind: "local" }),
        {
          concurrent: Number(process.env.LLM_CONCURRENT ?? 1),
        },
      ),
    ]
  : process.env.LLM_URL
    ? [
        limitProvider(openAiCompatibleProvider({ id: "local", baseUrl: process.env.LLM_URL, model: process.env.LLM_MODEL ?? "default", kind: "local" }), {
          concurrent: Number(process.env.LLM_CONCURRENT ?? 1),
        }),
      ]
    : process.env.OLLAMA_URL
      ? [
          ollamaProvider({
            baseUrl: process.env.OLLAMA_URL,
            model: process.env.OLLAMA_MODEL ?? "qwen3.5:4b",
            // Reasoning models think first; OLLAMA_THINK=1 keeps it, otherwise drafts come much faster.
            ...(process.env.OLLAMA_THINK === undefined ? { think: false } : { think: process.env.OLLAMA_THINK === "1" }),
          }),
        ]
      : [
          fakeProvider(
            (request) => {
              const system = request.messages[0]?.content ?? "";
              // A conversation (the Assistant): instructions, records and passages are all in the system message.
              if (/Write in \w+\.$/.test(system)) {
                const czech = system.endsWith("Write in Czech.");
                const about = [...system.matchAll(/^## (.+)$/gm)].map((m) => m[1]);
                const pages = [...system.matchAll(/^\[(\d+)\] ([^\n]+)$/gm)].slice(0, 3).map((m) => `[${m[1]}] ${m[2]}`);
                const last = request.messages.at(-1)?.content ?? "";
                return czech
                  ? `(Demo model) Napsal(a) jste: „${last}“.\nTýká se: ${about.join(", ") || "nic"}.\nStránky: ${pages.join("; ") || "žádné"}.\n\nSe skutečným modelem (LLM_URL nebo OLLAMA_URL) by tu byla odpověď.`
                  : `(Demo model) You wrote: “${last}”.\nAbout: ${about.join(", ") || "nothing"}.\nPages: ${pages.join("; ") || "none"}.\n\nWith a real model (LLM_URL or OLLAMA_URL) the answer would be here.`;
              }
              const asked = request.messages[1]?.content ?? "";
              const czech = asked.includes("Write in Czech");
              // Knowledge passages ("[1] Title — Heading\ntext"): answer from the first, citing it, like a real model is asked to.
              const passages = [...asked.matchAll(/^\[(\d+)\] ([^\n]+)\n([^\n]+)/gm)].map((m) => ({ n: m[1]!, title: m[2]!, text: m[3]! }));
              if (passages.length && request.messages[0]?.content.includes("[1]")) {
                const lines = passages.slice(0, 3).map((p) => `- ${p.text} [${p.n}]`);
                return `${czech ? "Podle znalostní báze:" : "From the knowledge base:"}\n${lines.join("\n")}\n\n${czech ? "(Demo model: jen cituje úryvky. Pro skutečnou odpověď spusťte demo s LLM_URL nebo OLLAMA_URL.)" : "(The demo model only quotes the passages. Start the demo with LLM_URL or OLLAMA_URL for a real answer.)"}`;
              }
              if (/general knowledge|obecných znalostí/.test(request.messages[0]?.content ?? ""))
                return czech
                  ? "(Demo model: ve stránkách o tom nic není a obecné znalosti nemá. Se skutečným modelem, LLM_URL nebo OLLAMA_URL, by tu byla obecná odpověď.)"
                  : "(Demo model: there's nothing on this in your pages, and it has no general knowledge. A real model, LLM_URL or OLLAMA_URL, would answer here.)";
              const tip = passages[0] ? (czech ? `\n\nNa doma: ${passages[0].text}` : `\n\nTo practise at home: ${passages[0].text}`) : "";
              const fact = /- (?:client|topic|subject): (.+)/.exec(asked)?.[1] ?? (czech ? "dnešní lekce" : "today's session");
              return czech
                ? `Dobrý den,\n\nděkujeme za ${fact}. Šlo to skvěle a příště navážeme tam, kde jsme skončili.${tip}\n\n(Koncept od demo modelu: spusťte demo s LLM_URL nebo OLLAMA_URL pro skutečný model.)`
                : `Hello,\n\nthank you for ${fact}. It went well, and next time we'll pick up where we left off.${tip}\n\n(A draft from the demo model: start the demo with LLM_URL or OLLAMA_URL for a real one.)`;
            },
            { delayMs: 600 },
          ),
        ];

/**
 * The model prototypes sketch with: the demo's real one when there is one, else a canned sketch (a climbing log,
 * and a small app for it when asked for code), so the whole flow can be tried without a model.
 */
const DEMO_BUNDLE = {
  title: "Climbing log",
  description: "Log each session, see how often you climb, and ask for a tip.",
  pieces: [
    {
      kind: "collection",
      key: "log",
      name: "Climbs",
      fields: [
        { key: "route", label: "Route", kind: "text", required: true },
        { key: "grade", label: "Grade", kind: "choice", choices: ["5a", "5b", "6a", "6b", "7a"] },
        { key: "sent", label: "Sent it", kind: "yesNo" },
      ],
    },
    { kind: "quickAdd", collection: "$log" },
    { kind: "chart", collection: "$log", label: "Climbs per week", by: "week", span: 8 },
    { kind: "list", collection: "$log", label: "Latest climbs", limit: 5 },
    { kind: "prompt", key: "coach", label: "What should I try next?", text: "Look at my climbs and suggest what to try next.", collection: "$log" },
    { kind: "note", key: "goals", label: "Goals", text: "Send a 6a this winter." },
    { kind: "reminder", text: "Log this week's climbs", weekdays: [0], time: "18:00" },
    { kind: "pin", when: { weekday: 2, part: 3 } },
  ],
};
const DEMO_APP = {
  ...DEMO_BUNDLE,
  pieces: [
    DEMO_BUNDLE.pieces[0],
    {
      kind: "app",
      capabilities: [{ kind: "read", collection: "$log" }, { kind: "add", collection: "$log" }, { kind: "store" }],
      html: `<style>.row{display:flex;gap:8px;margin:6px 0}.n{font-size:2rem;font-weight:600}</style>
<p>Sessions this week: <span class="n" id="n">…</span></p>
<div class="row"><input id="route" placeholder="Route"><button id="add">Log a climb</button></div>
<ul id="list"></ul>
<script>
const show = async () => {
  const entries = await app.entries("$log", 50);
  const week = Date.now() - 7 * 864e5;
  document.getElementById("n").textContent = entries.filter((e) => Date.parse(e.createdAt) > week).length;
  document.getElementById("list").innerHTML = "";
  for (const e of entries.slice(0, 5)) { const li = document.createElement("li"); li.textContent = e.values.route; document.getElementById("list").append(li); }
};
document.getElementById("add").onclick = async () => {
  const route = document.getElementById("route").value.trim();
  if (!route) return;
  await app.add("$log", { route });
  document.getElementById("route").value = "";
  show();
};
show();
</script>`,
    },
  ],
};
const prototypeModel: PrototypeModel =
  providers[0] && (process.env.AI_ROUTER_URL || process.env.LLM_URL || process.env.OLLAMA_URL)
    ? providerModel(providers[0])
    : {
        name: "demo",
        kind: "local",
        generate: async (_call, request) => {
          if (request.system.includes("find themes")) {
            const ids = [...request.prompt.matchAll(/^(\d+):/gm)].map((m) => Number(m[1]));
            return { text: JSON.stringify({ themes: ids.length >= 3 ? [{ title: "Ideas", ideaIds: ids }] : [] }) };
          }
          if (request.system.includes("You write small personal apps")) return { text: JSON.stringify(DEMO_APP) };
          if (request.system.includes("You design small personal features")) return { text: JSON.stringify(DEMO_BUNDLE) };
          return { text: "(Demo model) Try a route one grade up, and log how it went. Start the demo with LLM_URL or OLLAMA_URL for a real answer." };
        },
      };

const push = createPushServer({
  subject: "mailto:demo@example.com",
  // What people choose channels for (Settings → What you're notified about).
  kinds: {
    mention: { label: { en: "Mentions in comments", cs: "Zmínky v komentářích" }, email: true },
    booking: { label: { en: "Bookings", cs: "Rezervace" } },
    form: { label: { en: "Forms clients sent", cs: "Formuláře od klientů" } },
    invoice: { label: { en: "Unpaid invoices", cs: "Neuhrazené faktury" }, push: false, email: true },
    task: { label: { en: "Tasks", cs: "Úkoly" } },
    approval: { label: { en: "Approvals", cs: "Schvalování" }, email: true },
    reminder: { label: { en: "Reminders from your prototypes", cs: "Připomínky z vašich prototypů" } },
  },
  // Notifications given per language reach each person in theirs (Settings → Language).
  languageOf: (call, userIds) => host.client(profileContract).queries.languages(call, { userIds }),
  // The email channel: the people's addresses are the app's; messaging sends it.
  email: async (call, m) => {
    for (const id of m.userIds) {
      const person = PEOPLE.find((p) => p.id === id);
      if (!person) continue;
      await host.client(messagingContract).commands.send(call, {
        to: person.email,
        toName: person.name,
        template: "notification",
        language: m.language,
        vars: { title: m.title, body: m.body, link: m.url ? `${WEB_ORIGIN}${m.url}` : WEB_ORIGIN },
      });
    }
  },
});

const host = createServerHost({
  modules: [
    iam.module,
    // Each person's language, the same in every studio: the app follows it, push writes in it.
    createProfileServer({ languages: ["en", "cs"] }),
    // The app learns each person's habits and proposes pins and defaults on the home page; nothing changes unasked.
    // Prototypes is a suggestion source: sketches from a person's ideas, "share this?", "remove this?".
    createAttuneServer({ surfaces: ["home"], sources: [prototypesContract] }),
    // Small features the AI builds for one person from their ideas: lists, quick adds, charts, prompts, notes,
    // reminders, pins; or sandboxed code that reaches only what they grant. Reminders go out through push.
    createPrototypesServer({
      model: prototypeModel,
      collections: collectionsContract,
      attune: attuneContract,
      ideas: { source: captureContract, kinds: ["idea"] },
      notify: (call, m) =>
        host
          .client(pushContract)
          .commands.notify(call, { userIds: [call.userId], kind: "reminder", title: m.title, body: m.body, url: m.href })
          .then(() => undefined),
    }),
    // A thought inbox that works offline and locked: sealed on the device, opened on unlock.
    createCaptureServer({
      kinds: { idea: { en: "Idea", cs: "Nápad" }, feeling: { en: "Feeling", cs: "Pocit" }, task: { en: "To do", cs: "Úkol" } },
    }),
    // Each person's own lists with their own fields, encrypted with their vault.
    createCollectionsServer(),
    // Typed membership attributes: the org page edits them, rules test them ("someone joins on a DPP").
    createOrgsServer({
      attributes: [
        { key: "contract", label: { en: "Contract", cs: "Smlouva" }, kind: "choice", choices: ["HPP", "DPP", "DPČ", "OSVČ"], required: true },
        { key: "hours", label: { en: "Hours a week", cs: "Hodin týdně" }, kind: "number" },
        { key: "first_aid", label: { en: "First aid course", cs: "Kurz první pomoci" }, kind: "yesNo" },
        { key: "review", label: { en: "Next review", cs: "Příští hodnocení" }, kind: "date" },
      ],
    }),
    createSnippetsServer({
      embedder,
      // Pages kept for a division of the org: its divisions and memberships come from the orgs module.
      divisions: {
        list: async (call, language) =>
          call.orgId
            ? (await host.client(orgsContract).queries.get(call, { orgId: call.orgId })).divisions
                .filter((d) => !d.archived)
                .map((d) => ({ id: d.id, name: d.name[language] ?? Object.values(d.name)[0] ?? "" }))
            : [],
        mine: async (call) => {
          if (!call.orgId) return null;
          const m = await host.client(orgsContract).queries.membership(call, { orgId: call.orgId, userId: call.userId });
          // No divisions: they work in the whole org. Not a member: none.
          return m ? (m.divisionIds.length ? m.divisionIds : null) : [];
        },
      },
    }),
    clientsServer,
    createNotesServer({ access: anyClient }),
    createTasksServer(),
    // Rooms and equipment; bookings can be about a client (anyClient decides who may see which).
    createBookingsServer({ timeZone: "Europe/Prague", access: anyClient }),
    // Intake forms and waivers, filled in by staff about a client or by the client in the portal.
    createFormsServer({ access: anyClient }),
    // Each studio's own fields on clients and tasks.
    createFieldsServer({
      types: {
        client: { label: { en: "Client", cs: "Klient" }, access: anyClient.client },
        task: { label: { en: "Task", cs: "Úkol" }, access: anyClient.task },
      },
    }),
    // Time on clients and tasks, a timer per person; the CSV names people.
    createTimeServer({ timeZone: "Europe/Prague", access: anyClient, personName: (id) => PEOPLE.find((p) => p.id === id)?.name ?? `#${id}` }),
    // Requests to approve (refunds, purchases, leave); the people asked and the requester hear through the bell.
    createApprovalsServer({
      access: anyClient,
      kinds: {
        refund: { label: { en: "Refund", cs: "Vrácení peněz" }, approvers: [1] },
        purchase: { label: { en: "Purchase", cs: "Nákup" }, approvers: [1, 2], mode: "all" },
        leave: { label: { en: "Leave", cs: "Volno" }, approvers: [2] },
      },
      notify: (call, n) =>
        host.client(pushContract).commands.notify(call, {
          kind: "approval",
          userIds: n.userIds,
          title:
            n.what === "asked"
              ? `${PEOPLE.find((p) => p.id === n.by)?.name ?? "Someone"} asks you to approve`
              : `${n.what === "approved" ? "Approved" : "Rejected"}: ${n.title}`,
          body: n.what === "asked" ? n.title : n.comment || n.title,
          url: "/approvals",
        }),
    }),
    // Invoices for clients: the customer's details come from the app's records.
    createBillingServer({
      access: anyClient,
      customerOf: (ref) => {
        const c = CLIENTS.find((x) => String(x.id) === ref.id);
        return c ? { name: c.name, email: c.email } : null;
      },
      send: async (call, { invoice, to, language, file }) => {
        await host.client(messagingContract).commands.send(call, {
          to,
          toName: invoice.customer.name,
          template: "invoice",
          language,
          vars: { name: invoice.customer.name, number: invoice.number ?? "" },
          about: invoice.about,
          ref: `invoice:${invoice.id}`,
          attachments: [{ filename: file.filename, contentType: file.mimeType, base64: file.base64 }],
        });
      },
    }),
    // Comments with @mentions on clients and tasks, and each client's history from the other modules' events.
    createActivityServer({
      access: anyClient,
      // Mentions land in push's inbox (the bell), linking to the record.
      notify: (call, m) =>
        host.client(pushContract).commands.notify(call, {
          kind: "mention",
          userIds: m.userIds,
          title: `${PEOPLE.find((p) => p.id === m.authorId)?.name ?? "Someone"} mentioned you`,
          body: m.text.slice(0, 500),
          ...(m.target.startsWith("client:") ? { url: `/demo/clients/${m.target.slice(7)}` } : {}),
        }),
      sources: [
        {
          contract: notesContract,
          event: "added",
          target: (p: { target: string }) => p.target,
          text: (p: { visibility: string }, lang) =>
            lang === "cs" ? (p.visibility === "client" ? "Poznámka pro klienta" : "Poznámka") : p.visibility === "client" ? "Note for the client" : "Note",
          actor: (p: { authorId: number }) => p.authorId,
        },
        {
          contract: filesContract,
          event: "attached",
          target: (p: { ref: string }) => p.ref,
          text: (p: { name: string }, lang) => `${lang === "cs" ? "Soubor" : "File"}: ${p.name}`,
          actor: (p: { by: number }) => p.by,
        },
        {
          contract: messagingContract,
          event: "sent",
          target: (p: { about: string | null }) => p.about,
          text: (p: { subject: string }, lang) => `${lang === "cs" ? "E-mail" : "Email"}: ${p.subject}`,
        },
        {
          contract: bookingsContract,
          event: "booked",
          target: (p: { about: string | null }) => p.about,
          text: (p: { title: string; date: string; time: string }, lang) => `${lang === "cs" ? "Rezervace" : "Booked"}: ${p.title}, ${p.date} ${p.time}`,
          actor: (p: { bookedBy: number | null }) => p.bookedBy,
        },
        {
          contract: bookingsContract,
          event: "cancelled",
          target: (p: { about: string | null }) => p.about,
          text: (p: { title: string; date: string }, lang) => `${lang === "cs" ? "Zrušeno" : "Cancelled"}: ${p.title}, ${p.date}`,
          actor: (p: { by: number }) => p.by,
        },
        {
          contract: approvalsContract,
          event: "requested",
          target: (p: { about: string | null }) => p.about,
          text: (p: { title: string }, lang) => `${lang === "cs" ? "Žádost o schválení" : "Approval asked"}: ${p.title}`,
          actor: (p: { requestedBy: number }) => p.requestedBy,
        },
        {
          contract: approvalsContract,
          event: "decided",
          target: (p: { about: string | null }) => p.about,
          text: (p: { title: string; approve: boolean }, lang) =>
            `${p.approve ? (lang === "cs" ? "Schváleno" : "Approved") : lang === "cs" ? "Zamítnuto" : "Rejected"}: ${p.title}`,
          actor: (p: { by: number }) => p.by,
        },
        {
          contract: timeContract,
          event: "logged",
          target: (p: { about: string | null }) => p.about,
          text: (p: { minutes: number; note: string }, lang) =>
            `${lang === "cs" ? "Čas" : "Time"}: ${Math.floor(p.minutes / 60)}:${String(p.minutes % 60).padStart(2, "0")}${p.note ? `, ${p.note}` : ""}`,
          actor: (p: { userId: number }) => p.userId,
        },
        {
          contract: fieldsContract,
          event: "updated",
          target: (p: { ref: string }) => p.ref,
          text: (p: { changed: string[] }, lang) => `${lang === "cs" ? "Změněné údaje" : "Details changed"} (${p.changed.length})`,
          actor: (p: { by: number }) => p.by,
        },
        {
          contract: billingContract,
          event: "issued",
          target: (p: { about: string | null }) => p.about,
          text: (p: { number: string; total: number; currency: string }, lang) =>
            `${lang === "cs" ? "Faktura" : "Invoice"} ${p.number}: ${p.total} ${p.currency}`,
        },
        {
          contract: billingContract,
          event: "paid",
          target: (p: { about: string | null }) => p.about,
          text: (p: { number: string }, lang) => `${lang === "cs" ? "Uhrazena faktura" : "Invoice paid"} ${p.number}`,
        },
        {
          contract: formsContract,
          event: "submitted",
          target: (p: { about: string | null }) => p.about,
          text: (p: { form: string; signedBy: string | null }, lang) =>
            `${lang === "cs" ? "Formulář" : "Form"}: ${p.form}${p.signedBy ? ` (${lang === "cs" ? "podepsáno" : "signed"}: ${p.signedBy})` : ""}`,
          actor: (p: { submittedBy: number | null }) => p.submittedBy,
        },
      ],
    }),
    createFilesServer({ dir: mkdtempSync(join(tmpdir(), "platform-demo-files-")), access: anyClient, maxBytes: 5 * 1024 * 1024 }),
    createMessagingServer({
      templates: {
        welcome: {
          label: "Welcome",
          placeholders: ["name", "business", "link"],
          secret: ["link"],
          defaults: {
            en: { subject: "Welcome to {business}", body: "Hello {name},\n\nset up your account here: {link}\n\n{business}" },
            cs: { subject: "Vítejte v {business}", body: "Dobrý den, {name},\n\núčet si nastavíte zde: {link}\n\n{business}" },
          },
        },
        note: {
          label: "Session note",
          placeholders: ["name", "note", "business"],
          defaults: {
            en: { subject: "Notes from today, {name}", body: "Hello {name},\n\n{note}\n\n{business}" },
            cs: { subject: "Poznámky z dneška, {name}", body: "Dobrý den, {name},\n\n{note}\n\n{business}" },
          },
        },
        invoice: {
          label: "Invoice",
          placeholders: ["name", "number", "business"],
          defaults: {
            en: { subject: "Invoice {number}", body: "Hello {name},\n\nyour invoice {number} is attached.\n\n{business}" },
            cs: { subject: "Faktura {number}", body: "Dobrý den, {name},\n\nv příloze posíláme fakturu {number}.\n\n{business}" },
          },
        },
        digest: {
          label: "Digest",
          placeholders: ["text", "business"],
          defaults: {
            en: { subject: "This week at {business}", body: "{text}\n\n{business}" },
            cs: { subject: "Tento týden v {business}", body: "{text}\n\n{business}" },
          },
        },
        portalLink: {
          label: "Portal link",
          placeholders: ["name", "url", "business"],
          secret: ["url"],
          defaults: {
            en: {
              subject: "Your portal at {business}",
              body: "Hello {name},\n\nyour notes, emails and documents from us: {url}\n\nThe link works once, for 15 minutes.\n\n{business}",
            },
            cs: {
              subject: "Váš portál v {business}",
              body: "Dobrý den, {name},\n\nvaše poznámky, e-maily a dokumenty od nás: {url}\n\nOdkaz funguje jednou, 15 minut.\n\n{business}",
            },
          },
        },
        notification: {
          label: "A notification",
          placeholders: ["title", "body", "link", "business"],
          defaults: {
            en: { subject: "{title}", body: "{body}\n\n{link}\n\n{business}" },
            cs: { subject: "{title}", body: "{body}\n\n{link}\n\n{business}" },
          },
        },
        fileAdded: {
          label: "A document was added",
          placeholders: ["name", "file", "business"],
          defaults: {
            en: { subject: "New document: {file}", body: "Hello,\n\n{file} was added to your records.\n\n{business}" },
            cs: { subject: "Nový dokument: {file}", body: "Dobrý den,\n\nk vašim záznamům přibyl dokument {file}.\n\n{business}" },
          },
        },
      },
      languages: ["en", "cs"],
      transport,
      senderOf: (orgId) => ({
        from: orgId === 2 ? "hello@brno.example" : "hello@praha.example",
        vars: { business: orgId === 2 ? "Studio Brno" : "Studio Praha" },
      }),
    }),
    createCalendarServer({
      timeZoneOf: () => "Europe/Prague",
      sources: {
        tasks: {
          label: { en: "Tasks with a due date", cs: "Úkoly s termínem" },
          fields: {
            whose: {
              label: { en: "Whose", cs: "Čí" },
              all: { en: "Everyone's", cs: "Všech" },
              initial: ["me"],
              choices: () => [{ value: "me", label: { en: "Mine", cs: "Moje" } }],
            },
            project: {
              label: { en: "Project", cs: "Projekt" },
              all: { en: "All projects", cs: "Všechny projekty" },
              choices: async (owner, orgId) =>
                (await host.client(tasksContract).queries.projects({ ...owner, orgId }, {})).map((p) => ({ value: String(p.id), label: p.name })),
            },
          },
          details: { description: { label: { en: "Description", cs: "Popis" }, initial: true } },
          events: async (owner, picks, orgId, details) => {
            const call = { ...owner, orgId };
            const tasks = host.client(tasksContract).queries;
            const mine = picks.whose ? new Set((await tasks.mine(call, {})).map((t) => t.id)) : null;
            const projects = picks.project?.map(Number) ?? (await tasks.projects(call, {})).map((p) => p.id);
            const boards = await Promise.all(projects.map((projectId) => tasks.board(call, { projectId })));
            return boards
              .flatMap((b) => b.tasks)
              .filter((t) => t.dueDate && (!mine || mine.has(t.id)))
              .map((t) => ({
                uid: `task-${t.id}@demo`,
                date: t.dueDate!,
                allDay: true as const,
                summary: t.title,
                url: `${WEB_ORIGIN}/tasks/projects/${t.projectId}`,
                ...(details.has("description") && t.description ? { description: t.description } : {}),
              }));
          },
        },
      },
    }),
    push,
    // Dashboards of the modules' metrics and the app's own (clients), measured as the person looking.
    createReportsServer({
      timeZone: "Europe/Prague",
      metrics: [billingContract, timeContract, bookingsContract, formsContract, approvalsContract, collectionsContract],
      own: defineMetrics({
        newClients: { label: { en: "New clients", cs: "Noví klienti" }, unit: "count", points: () => CLIENTS.map((c) => ({ date: c.since, value: 1 })) },
        clients: { label: { en: "Clients", cs: "Klienti" }, unit: "count", current: () => CLIENTS.length },
      }),
    }),
    // Ctrl+K: every module's records and the app's clients, found as the caller.
    createSearchServer({
      lookup: [
        clientsContract,
        collectionsContract,
        tasksContract,
        snippetsContract,
        bookingsContract,
        formsContract,
        billingContract,
        approvalsContract,
        filesContract,
        orgsContract,
      ],
    }),
    createRulesServer({
      // Every module's triggers and actions: tasks, files, notes, emails, pages, memberships, notifications, AI.
      automation: [
        tasksContract,
        bookingsContract,
        formsContract,
        activityContract,
        billingContract,
        fieldsContract,
        timeContract,
        approvalsContract,
        filesContract,
        notesContract,
        messagingContract,
        snippetsContract,
        orgsContract,
        pushContract,
        aiContract,
        portalContract,
      ],
      // Records to pick and name in rules beside the modules' own: the app's clients.
      lookup: [clientsContract],
      // Rules act as the owner here; a real app gives them their own account.
      // A date on the app's own records: rules can run on, before or after it.
      triggers: {
        "clients.anniversary": {
          kind: "date",
          label: "A client's anniversary with us",
          fields: [
            { path: "ref", label: "The client", kind: "ref" },
            { path: "name", label: "Name" },
            { path: "dog", label: "Dog" },
            { path: "email", label: "Email" },
            { path: "years", label: "Years with us", kind: "number" },
          ],
          idFrom: ["clientId"],
          due: (_call, dates) =>
            CLIENTS.flatMap((c) =>
              dates
                .filter((d) => d.slice(5) === c.since.slice(5) && d > c.since)
                .map((date) => ({
                  clientId: c.id,
                  ref: `client:${c.id}`,
                  name: c.name,
                  dog: c.dog,
                  email: c.email,
                  years: Number(date.slice(0, 4)) - Number(c.since.slice(0, 4)),
                  date,
                })),
            ),
        },
      },
      actorOf: (orgId) => ({ userId: 1, sessionId: sessionOf(1), orgId }),
      timeZone: "Europe/Prague",
    }),
    // The client portal: clients get a magic link by email and see what's theirs to see.
    createPortalServer({
      subjects: {
        client: {
          contact: (ref) => {
            const c = CLIENTS.find((x) => String(x.id) === ref.id);
            return c ? { email: c.email, name: c.name.split(" ")[0]! } : null;
          },
          access: anyClient.client,
        },
      },
      sources: [notesContract, messagingContract, filesContract, bookingsContract, formsContract, billingContract],
      sections: {
        dog: {
          label: { en: "Your dog", cs: "Váš pes" },
          items: (ref) =>
            CLIENTS.filter((c) => String(c.id) === ref.id).map((c) => ({ id: "dog", title: `${c.dog}, ${c.breed}`, body: `${c.course}\n${c.goals}` })),
        },
      },
      actorOf: (orgId) => ({ userId: 1, sessionId: sessionOf(1), orgId }),
      deliver: async (call, m) => {
        await host.client(messagingContract).commands.send(call, {
          to: m.to,
          toName: m.name,
          template: "portalLink",
          language: m.language,
          vars: { name: m.name, url: m.url },
          about: m.subject,
        });
        // The demo has no real mail: the link goes to the console so you can open it. Never do this in an app.
        console.log(`[portal] link for ${m.subject}: ${m.url}`);
      },
      url: () => `${WEB_ORIGIN}/portal`,
      title: (orgId) => (orgId === 2 ? "Studio Brno" : "Studio Praha"),
    }),
    createAiServer({
      providers,
      // Speaking instead of typing (the Dictate buttons): AI_ROUTER_URL auto-picks the audio model
      // (whisper.cpp by default); else SPEECH_URL is a server with /v1/audio/transcriptions,
      // e.g. ai-kit's `pnpm llama` (LFM3-Omni, http://127.0.0.1:9931, SPEECH_MODEL=omni).
      ...(process.env.AI_ROUTER_URL || process.env.SPEECH_URL
        ? {
            speech: {
              transcriber: openAiCompatibleTranscriber({
                id: "speech",
                baseUrl: process.env.AI_ROUTER_URL ?? process.env.SPEECH_URL!,
                model: process.env.AI_ROUTER_URL ? process.env.AI_ROUTER_SPEECH_MODEL || undefined : (process.env.SPEECH_MODEL ?? "omni"),
                kind: "local",
              }),
            },
          }
        : {}),
      // The settings picker's model list comes from the router when there is one.
      modelSourceUrl: process.env.AI_ROUTER_URL ?? process.env.LLM_URL,
      // A local model on a CPU can take a while.
      timeoutMs: process.env.AI_ROUTER_URL || process.env.LLM_URL || process.env.OLLAMA_URL ? 120_000 : undefined,
      tasks: {
        sessionNote: {
          id: "session-note",
          label: "Session note for a client",
          system: "Write a short, warm note to a client about today's session. Plain text, no headings.",
          facts: ["client", "topic"],
        },
        reply: { id: "reply", label: "Reply to a message", system: "Write a short, polite reply. Plain text.", facts: ["subject"] },
      },
      // The team's pages are the knowledge base: drafts can draw on them, and "Ask" answers from them.
      knowledge: [snippetsContract],
      // Conversations about a client get the client's facts and their latest shared notes.
      context: [
        clientsContract,
        collectionsContract,
        notesContract,
        tasksContract,
        bookingsContract,
        formsContract,
        timeContract,
        approvalsContract,
        filesContract,
        messagingContract,
        snippetsContract,
        orgsContract,
      ],
      // Clients' own say: Anna agreed to AI, the others weren't asked, so (with the org's default, "only with
      // their yes") their details stay out until they agree or the org counts "unless they said no" (/ai).
      consent: { types: ["client"], of: (_call, refs) => Object.fromEntries(refs.map((r) => [r, r === "client:1" ? true : null])) },
    }),
    // The demo's own traces and logs, read back from the ClickHouse the Collector writes (Lantern's store) as its
    // read-only user: LANTERN_CLICKHOUSE_PASSWORD (and LANTERN_CLICKHOUSE_URL). Without them its pages say they can't read.
    createTelemetryServer({
      clickhouse: {
        url: process.env.LANTERN_CLICKHOUSE_URL ?? "http://127.0.0.1:8123",
        user: process.env.LANTERN_CLICKHOUSE_USER ?? "lantern_ro",
        password: process.env.LANTERN_CLICKHOUSE_PASSWORD ?? "",
      },
    }),
  ],
  db: db as never,
  vaultFor,
  requireCaller: (request) => {
    const userId = userOf(request);
    return { userId, sessionId: sessionOf(userId) };
  },
  requireVault: (request) => {
    const userId = userOf(request);
    return { userId, sessionId: sessionOf(userId), vault: vaultFor(sessionOf(userId))! };
  },
  authorize: (caller, action, resource) => iam.authorize(caller, action, resource),
  sharedTables: ["user"],
  orgs: {
    resolve: (request, caller) => {
      const org = Number(cookie(request, "demo_org"));
      return org && memberOf(caller.userId, org) ? org : undefined;
    },
  },
  live: { origins: [WEB_ORIGIN] },
});
host.migrate();
await seed(host, iam, sessionOf);

// --- HTTP ---------------------------------------------------------------------------------

const app = Fastify({ logger: false, bodyLimit: 8 * 1024 * 1024 });
await app.register(import("@fastify/websocket"));
await app.register(host.routes, { prefix: "/m" });
// Browser spans (module-host's web host, started by @hakeee/otel/web in src/main.tsx) reach the
// Collector through the API: nothing when no OTLP endpoint is set. The demo has no login (no cookie is
// person 1), so every caller may send; a real app passes its own check (vault-service's requireCaller).
await app.register(otelRelay({ allow: () => true }), { prefix: "/m/_otel" });
await app.register(host.publicRoutes, { prefix: "/p" });

/** Demo-only: who's who, and a notification to yourself or a colleague (push.notify is server-only). */
app.get("/demo/people", async () => PEOPLE.map(({ id, name, title }) => ({ id, name, title, orgs: orgsOf([id]).get(id) ?? [] })));
app.post("/demo/notify-me", async (request) => {
  const userId = userOf(request);
  const org = Number(cookie(request, "demo_org"));
  const caller: Caller = { userId, sessionId: sessionOf(userId), ...(org && memberOf(userId, org) ? { orgId: org } : {}) };
  const to = Number((request.query as { to?: string }).to ?? userId);
  const sender = PEOPLE.find((p) => p.id === userId)!.name;
  return host.client(pushContract).commands.notify(caller, {
    userIds: [PEOPLE.some((p) => p.id === to) ? to : userId],
    // In the recipient's language (their profile), whoever sends it.
    title: to === userId ? { en: "Hello from the demo", cs: "Ahoj z ukázky" } : { en: `${sender} says hello`, cs: `${sender} vás zdraví` },
    body:
      to === userId
        ? {
            en: "This is in your inbox (the bell), and in your browsers if notifications are on.",
            cs: "Je to ve vašich oznámeních (zvoneček) a v prohlížečích, kde máte oznámení zapnutá.",
          }
        : { en: "Sent from the demo's Settings page.", cs: "Posláno ze stránky Nastavení v ukázce." },
    url: "/demo/settings",
  });
});

host.jobs.start({ pollMs: 1000 });
await app.listen({ port: PORT, host: "127.0.0.1" });
console.log(`demo API on http://localhost:${PORT} (web: ${WEB_ORIGIN})`);
