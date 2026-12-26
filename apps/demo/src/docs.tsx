/** What each module offers, how to install it, and where to see it in the demo. */
import type { PageRef } from "@hakeee/module-host";
import { Link, useCan } from "@hakeee/module-host/web";
import { activityContract } from "@hakeee/module-activity/contract";
import { aiContract } from "@hakeee/module-ai/contract";
import { billingContract } from "@hakeee/module-billing/contract";
import { bookingsContract } from "@hakeee/module-bookings/contract";
import { calendarContract } from "@hakeee/module-calendar/contract";
import { fieldsContract } from "@hakeee/module-fields/contract";
import { timeContract } from "@hakeee/module-time/contract";
import { approvalsContract } from "@hakeee/module-approvals/contract";
import { reportsContract } from "@hakeee/module-reports/contract";
import { formsContract } from "@hakeee/module-forms/contract";
import { messagingContract } from "@hakeee/module-messaging/contract";
import { orgsContract } from "@hakeee/module-orgs/contract";
import { portalContract } from "@hakeee/module-portal/contract";
import { pushContract } from "@hakeee/module-push/contract";
import { rulesContract } from "@hakeee/module-rules/contract";
import { searchContract } from "@hakeee/module-search/contract";
import { snippetsContract } from "@hakeee/module-snippets/contract";
import { tasksContract } from "@hakeee/module-tasks/contract";
import { telemetryContract } from "@hakeee/module-telemetry/contract";
import { iamContract } from "@hakeee/module-host/iam";
import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@hakeee/ui";
import { Code } from "./Code.js";
import { demoContract } from "./contract.js";

interface ModuleDoc {
  id: string;
  name: string;
  what: string;
  pages: readonly { page: PageRef; label: string; params?: Record<string, unknown> }[];
  components: readonly { name: string; what: string; code: string }[];
  server: string;
  notes?: readonly string[];
}

const MODULES: readonly ModuleDoc[] = [
  {
    id: "iam",
    name: "IAM (in module-host) + access screens (ui)",
    what: "Users, roles and policies like AWS IAM: actions, record conditions (orgs, roles), managed policies. The access pages come from @hakeee/ui/access.",
    pages: [
      { page: iamContract.pages.users, label: "Users" },
      { page: iamContract.pages.roles, label: "Roles" },
      { page: iamContract.pages.policies, label: "Policies" },
    ],
    components: [
      {
        name: "<IamAccess>",
        what: "Loads the user's permissions for useCan, nav and pages, and names people (iam:people).",
        code: "<IamAccess>{app}</IamAccess>",
      },
    ],
    server: `const iam = createIam({ accounts, people: { orgsOf } });
createServerHost({ modules: [iam.module, ...], authorize: iam.authorize });`,
  },
  {
    id: "orgs",
    name: "@hakeee/module-orgs",
    what: "Organizations, their divisions and who belongs where (with dates and the app's own fields).",
    pages: [{ page: orgsContract.pages.list, label: "Organizations" }],
    components: [
      {
        name: "OrgSwitcher",
        what: "Picks among the user's orgs (top bar). The app sends the choice with its requests.",
        code: "<mod.Component of={orgsContract.components.OrgSwitcher} current={orgId} onSwitch={setOrgId} />",
      },
    ],
    server: "createOrgsServer()",
  },
  {
    id: "tasks",
    name: "@hakeee/module-tasks",
    what: "Projects with kanban boards and a planning timeline (a Gantt chart by person, column or task: drag to reschedule, resize, reassign or draw new tasks), a timeline of the projects, subtasks, checklists, labels, assignees and comments.",
    pages: [{ page: tasksContract.pages.projects, label: "Projects" }],
    components: [
      {
        name: "MyTasks",
        what: "The user's open tasks, soonest due first (home page).",
        code: "<mod.Component of={tasksContract.components.MyTasks} limit={5} />",
      },
    ],
    server: "createTasksServer()",
  },
  {
    id: "notes",
    name: "@hakeee/module-notes",
    what: "Notes on any record: colleagues', private (encrypted with the author's vault) or for the client, draft or final.",
    pages: [{ page: demoContract.pages.client, label: "On a client", params: { id: 1 } }],
    components: [
      {
        name: "NotesPanel",
        what: "Notes on one record. The latest shared ones are context for AI conversations about it (its context query).",
        code: '<mod.Component of={notesContract.components.NotesPanel} target="client:4" />',
      },
    ],
    server: "createNotesServer({ access: { client: (call, ref, mode) => mayISee(call, ref) } })",
  },
  {
    id: "files",
    name: "@hakeee/module-files",
    what: "Uploads attached to records: stored once by content, quotas, allowed types, authenticated downloads.",
    pages: [{ page: demoContract.pages.client, label: "On a client", params: { id: 1 } }],
    components: [
      {
        name: "FilesPanel",
        what: "Files of one record: upload by picking or dropping, archive, remove.",
        code: '<mod.Component of={filesContract.components.FilesPanel} target="client:4" />',
      },
    ],
    server: 'createFilesServer({ dir: "/var/lib/app/files", access: { client: … } })',
  },
  {
    id: "snippets",
    name: "@hakeee/module-snippets",
    what: "The team's pages, Notion-style: pages inside pages, blocks (headings, lists, to-dos, toggles, callouts, code) with / commands and markdown shortcuts, [[ links and backlinks, favourites, tags, per-org and shared libraries, several languages. A knowledge source for AI (its knowledge query), and texts inserted while writing.",
    pages: [{ page: snippetsContract.pages.library, label: "Pages" }],
    components: [
      {
        name: "SnippetPicker",
        what: "Inserts a snippet into an editor.",
        code: '<mod.Component of={snippetsContract.components.SnippetPicker} tag="topic" onInsert={(t) => setText((x) => x + t)} />',
      },
    ],
    server: "createSnippetsServer()",
  },
  {
    id: "messaging",
    name: "@hakeee/module-messaging",
    what: "Email as an outbox: templates per language that each org can reword, background sending with retries, held while no mail server is set up.",
    pages: [
      { page: messagingContract.pages.outbox, label: "Emails" },
      { page: messagingContract.pages.templates, label: "Templates" },
    ],
    components: [
      {
        name: "MessageHistory",
        what: "The emails about one person or record.",
        code: '<mod.Component of={messagingContract.components.MessageHistory} about="client:4" />',
      },
    ],
    server: 'createMessagingServer({ templates, languages: ["en", "cs"], transport: smtpTransport(…), senderOf })',
    notes: ["Other modules send with messaging.commands.send (server-only)."],
  },
  {
    id: "calendar",
    name: "@hakeee/module-calendar",
    what: "Calendar subscriptions (ICS) behind secret links: everyone arranges as many as they like from the app's sources, and decides what's in each.",
    pages: [{ page: calendarContract.pages.feeds, label: "Calendar subscriptions" }],
    components: [
      {
        name: "CalendarFeeds",
        what: "Subscribe to one record (a course, a project).",
        code: '<mod.Component of={calendarContract.components.CalendarFeeds} name="Website" parts={[{ source: "tasks", picks: { project: ["4"] } }]} />',
      },
      {
        name: "CalendarLinks",
        what: "All of one's links: arrange, change, stop. For the app's settings.",
        code: "<mod.Component of={calendarContract.components.CalendarLinks} />",
      },
    ],
    server: "createCalendarServer({ sources: { sessions: { label, fields: { who: { label, all, choices } }, events } }, timeZoneOf })",
    notes: ["Needs createWebHost({ publicUrl }) and host.publicRoutes mounted outside the login."],
  },
  {
    id: "bookings",
    name: "@hakeee/module-bookings",
    what: "Rooms, halls and equipment and their bookings: capacity (how many may overlap), opening hours, weekly repeats, a waitlist that confirms itself when a place frees up, and people's double bookings flagged. A booking can be about any record (client:4); a source for rules, the assistant, the portal and pickers.",
    pages: [
      { page: bookingsContract.pages.calendar, label: "Bookings" },
      { page: bookingsContract.pages.resources, label: "Resources" },
      { page: demoContract.pages.client, label: "On a client", params: { id: 1 } },
    ],
    components: [
      {
        name: "RecordBookings",
        what: "Upcoming bookings about a record, and booking one for it.",
        code: '<mod.Component of={bookingsContract.components.RecordBookings} about="client:4" defaultTitle="Private lesson" />',
      },
      { name: "MyBookings", what: "The caller's upcoming bookings.", code: "<mod.Component of={bookingsContract.components.MyBookings} limit={5} />" },
    ],
    server: 'createBookingsServer({ timeZone: "Europe/Prague", access: { client: (call, ref, mode) => … } })',
    notes: [
      "bookings:manageResources changes resources; bookings:manageAll changes anyone's booking (others change their own, or ones they're on).",
      "Bookings about a record the caller can't see show only as busy time.",
    ],
  },
  {
    id: "forms",
    name: "@hakeee/module-forms",
    what: "Forms people build themselves (intake questionnaires, consents and waivers, feedback): filled in by staff about a record, or by the client in the portal when asked. Signatures are the typed full name; each submission keeps its fields and a SHA-256 fingerprint, so later edits show. A source for rules, the assistant, the portal and pickers.",
    pages: [
      { page: formsContract.pages.forms, label: "Forms" },
      { page: demoContract.pages.client, label: "On a client", params: { id: 1 } },
    ],
    components: [
      {
        name: "RecordForms",
        what: "What was filled in about a record, filling one in, asking the client to in their portal.",
        code: '<mod.Component of={formsContract.components.RecordForms} about="client:4" />',
      },
    ],
    server: "createFormsServer({ access: { client: (call, ref, mode) => … } })",
    notes: [
      "forms:manage builds forms; forms:manageAll removes what was filled in.",
      "Add formsContract to createPortalServer({ sources }) so clients see the forms they were asked to fill in.",
    ],
  },
  {
    id: "activity",
    name: "@hakeee/module-activity",
    what: "Comments on any record with replies and @mentions (the people mentioned are told through the app's notify, e.g. push's inbox, if they may see the record), and a record's history: the other modules' events the app maps to it, shown with the comments. A source for rules and the assistant.",
    pages: [{ page: demoContract.pages.client, label: "On a client", params: { id: 1 } }],
    components: [
      {
        name: "ActivityFeed",
        what: "A record's history and a comment box.",
        code: '<mod.Component of={activityContract.components.ActivityFeed} target="client:4" />',
      },
      {
        name: "Comments",
        what: "A record's discussion: comments, replies, @mentions.",
        code: '<mod.Component of={activityContract.components.Comments} target="task:12" />',
      },
    ],
    server:
      'createActivityServer({ access, notify: (call, m) => …, sources: [{ contract: notesContract, event: "added", target: (p) => p.target, text: (p, lang) => "Note" }] })',
    notes: ["People change their own comments; activity:manageAll removes anyone's."],
  },
  {
    id: "billing",
    name: "@hakeee/module-billing",
    what: "Invoices and credit notes for whatever the app bills: drafts with lines from a price list, VAT from the seller's country on the taxable date (@hakeee/business), numbers from a series when issued, payments and what's still due, the payment QR banking apps read (QR Platba, EPC). A source for rules (issued, paid, voided, a due date), the assistant, the portal and pickers.",
    pages: [
      { page: billingContract.pages.invoices, label: "Invoices" },
      { page: billingContract.pages.settings, label: "Billing settings" },
      { page: demoContract.pages.client, label: "On a client", params: { id: 1 } },
    ],
    components: [
      {
        name: "RecordInvoices",
        what: "A record's invoices with what's due, and a new draft for it.",
        code: '<mod.Component of={billingContract.components.RecordInvoices} about="client:4" />',
      },
    ],
    server: 'createBillingServer({ access, customerOf: (ref, orgId) => ({ name, email, address }), country: "CZ" })',
    notes: [
      "billing:manage edits the seller's details, numbering and price list, and voids invoices; issued invoices never change (credit notes correct them).",
      "Erasing a client removes drafts only: issued invoices are accounting records the seller must keep.",
      "VAT rates and QR formats are data in @hakeee/business: check them with an accountant before production.",
    ],
  },
  {
    id: "search",
    name: "@hakeee/module-search",
    what: "Search across the app: the records of every module with a lookup query (and the app's own), asked as the caller, ranked by where the words fall in the name; the CommandPalette (Ctrl+K) adds the app's pages. Stores nothing.",
    pages: [],
    components: [
      {
        name: "CommandPalette",
        what: "A search button for the header, also Ctrl+K / ⌘K: pages and records, opened with Enter.",
        code: '<mod.Component of={searchContract.components.CommandPalette} hrefOf={(ref) => (ref.startsWith("client:") ? `/clients/${ref.slice(7)}` : null)} />',
      },
    ],
    server: "createSearchServer({ lookup: [clientsContract, tasksContract, snippetsContract, …] })",
    notes: ["Try it in the demo's header: type a client's, project's or page's name."],
  },
  {
    id: "time",
    name: "@hakeee/module-time",
    what: "Time tracking: people log time on a day (1:30, 1.5 or 90m), optionally on any record, or run a timer that stops into an entry. Totals by person, record or day, and a CSV for payroll or invoicing. A source for rules (time logged; log time) and the assistant (hours on a record).",
    pages: [{ page: timeContract.pages.week, label: "Time" }],
    components: [
      {
        name: "RecordTime",
        what: "Everyone's time on a record: total, entries, logging and the timer.",
        code: '<mod.Component of={timeContract.components.RecordTime} about="client:4" />',
      },
    ],
    server: 'createTimeServer({ access: { client: (call, ref, mode) => … }, timeZone: "Europe/Prague", personName: (id) => … })',
    notes: [
      "People see and change their own time; time:manageAll sees and changes everyone's and gets the team's totals and CSV.",
      "Everyone who may see a record sees all the time on it. Erasing a client keeps the time (it's the staff's work) without the link or the note.",
    ],
  },
  {
    id: "reports",
    name: "@hakeee/module-reports",
    what: "Dashboards: tiles of the modules' metrics (hours logged, amounts invoiced, bookings, what's outstanding or pending) and the app's own, over a period, compared with the span before, as a number or bars, with a CSV. Measured as the person looking, so totals count only what they may see.",
    pages: [{ page: reportsContract.pages.dashboards, label: "Reports" }],
    components: [
      {
        name: "MetricTile",
        what: "One metric for any page (the demo's home).",
        code: '<mod.Component of={reportsContract.components.MetricTile} source="billing" metric="invoiced" period="thisMonth" chart="bars" />',
      },
    ],
    server:
      'createReportsServer({ metrics: [billingContract, timeContract, …], own: defineMetrics({ newClients: { label, unit: "count", points } }), timeZone: "Europe/Prague" })',
    notes: [
      "A module offers metrics by declaring metricsQuery and measureQuery (@hakeee/module-kit/metrics) and implementing them with defineMetrics: points summed by day, week or month, or a value for now.",
      "reports:manage arranges the dashboards; everyone sees them.",
    ],
  },
  {
    id: "approvals",
    name: "@hakeee/module-approvals",
    what: "Approvals: someone asks one or more people to approve something, about a record or not; any of them decides, or all must approve (one rejection rejects), each with a comment. The app's kinds (refund, purchase, leave) bring their default approvers. A source for rules (asked, approved, rejected; ask for an approval), search and the assistant.",
    pages: [{ page: approvalsContract.pages.approvals, label: "Approvals" }],
    components: [
      {
        name: "RecordApprovals",
        what: "A record's requests: deciding them and asking for a new one about it.",
        code: '<mod.Component of={approvalsContract.components.RecordApprovals} about="client:4" />',
      },
      {
        name: "ApprovalsBadge",
        what: "What waits for the caller's decision, linking to the page (in the demo's header).",
        code: "<mod.Component of={approvalsContract.components.ApprovalsBadge} />",
      },
    ],
    server: 'createApprovalsServer({ access, kinds: { purchase: { label, approvers: [1, 2], mode: "all" } }, notify: (call, n) => … })',
    notes: [
      "The requester, the people asked, whoever may see the record and approvals:manage see a request; the requester or a manager withdraws it.",
      "What an approval does is the app's: rules or its own handlers react to approved and rejected.",
    ],
  },
  {
    id: "fields",
    name: "@hakeee/module-fields",
    what: "Custom fields: each organization adds its own fields (text, number, date, choices, yes/no) to the kinds of record the app offers, and fills them in per record. Removing a field hides its values until it's back. A source for rules (a record's fields changed; set a field) and the assistant (as facts).",
    pages: [
      { page: fieldsContract.pages.settings, label: "Custom fields" },
      { page: demoContract.pages.client, label: "On a client", params: { id: 1 } },
    ],
    components: [
      {
        name: "CustomFields",
        what: "A record's custom fields, edited in place.",
        code: '<mod.Component of={fieldsContract.components.CustomFields} target="client:4" />',
      },
    ],
    server: 'createFieldsServer({ types: { client: { label: { en: "Client", cs: "Klient" }, access: (call, ref, mode) => … } } })',
    notes: ["fields:manage defines the fields; the app's access rule for the type decides who reads and changes a record's values."],
  },
  {
    id: "push",
    name: "@hakeee/module-push",
    what: "Notifications: an in-app inbox per person and org, and Web Push to their browsers; other modules and rules notify through it.",
    pages: [
      { page: pushContract.pages.notifications, label: "Notifications" },
      { page: demoContract.pages.settings, label: "Settings" },
    ],
    components: [
      {
        name: "NotificationBell",
        what: "For the app's header: the unread count, the latest ones, mark all read, a link to the page.",
        code: "<mod.Component of={pushContract.components.NotificationBell} />",
      },
      { name: "PushToggle", what: "Notifications on or off in this browser.", code: "<mod.Component of={pushContract.components.PushToggle} />" },
      {
        name: "NotificationSettings",
        what: "Per kind of notification: in the app, browser, email; quiet hours.",
        code: "<mod.Component of={pushContract.components.NotificationSettings} />",
      },
    ],
    server: 'createPushServer({ subject: "mailto:admin@example.com", kinds: { mention: { label, email: true } }, email: (call, m) => … })',
    notes: [
      "notify(caller, { userIds, title, body, url }) keeps it in their inboxes in the caller's org (inbox: false for push only) and pushes to their browsers.",
      'In the service worker: import { handlePush } from "@hakeee/module-push/sw"; handlePush(self);',
    ],
  },
  {
    id: "rules",
    name: "@hakeee/module-rules",
    what: "Automation: when a module's event happens (or on a schedule, or days before or after a record's date) and conditions hold, run the modules' and the app's actions, each able to use the one before's result, as the org's automation account. Rules show as flows with their latest runs, on a map of what starts what, and what's coming up.",
    pages: [
      { page: rulesContract.pages.rules, label: "Automation" },
      { page: demoContract.pages.client, label: "On a client", params: { id: 1 } },
    ],
    components: [
      {
        name: "RecordRules",
        what: "The rules that name one record (in a condition or an action), as flows with their latest runs.",
        code: '<mod.Component of={rulesContract.components.RecordRules} record="client:1" />',
      },
    ],
    server: "createRulesServer({ automation: [tasksContract, filesContract, …], actorOf, timeZone })",
  },
  {
    id: "portal",
    name: "@hakeee/module-portal",
    what: "A portal for clients, who aren't users: staff or a rule email a magic link (once, 15 minutes) to the address the app has for the client; it opens a client session that reaches only the portal. The portal shows what the modules decide is theirs (final notes written for them, emails sent to their address, files shared with them) and the app's own sections.",
    pages: [{ page: demoContract.pages.client, label: "On a client", params: { id: 1 } }],
    components: [
      {
        name: "PortalAccess",
        what: "On a client's page: email a portal link, see their sessions and links, end access.",
        code: '<mod.Component of={portalContract.components.PortalAccess} subject="client:1" />',
      },
      {
        name: "PortalApp",
        what: 'The client\'s portal, a page of its own outside the staff app: <PortalApp baseUrl="/p/portal" /> in a LanguageProvider.',
        code: '<PortalApp baseUrl="/p/portal" />',
      },
    ],
    server:
      "createPortalServer({ subjects: { client: { contact, access } }, sources: [notesContract, messagingContract, filesContract], actorOf, deliver, url })",
  },
  {
    id: "ai",
    name: "@hakeee/module-ai",
    what: "AI drafts for people to edit, an assistant that starts from a prompt (built in, the app's tasks, or written by the org or the person), knows the records it's about (modules with a context query: clients, their notes) and refines its answers, and answers from the team's knowledge base (modules with a knowledge query, e.g. the pages) citing the pages it used. Local models by default, cloud only after the org agrees, usage logged without text; records and knowledge are read as the person asking.",
    pages: [
      { page: aiContract.pages.ask, label: "Assistant" },
      { page: aiContract.pages.prompts, label: "Prompts" },
      { page: aiContract.pages.settings, label: "AI drafting" },
    ],
    components: [
      {
        name: "DraftButton",
        what: "Puts a draft into an editor; with knowledge, from the team's pages, saying which.",
        code: '<mod.Component of={aiContract.components.DraftButton} task="sessionNote" facts={{ client: "Anna", topic: "recall" }} knowledge onDraft={setText} />',
      },
      {
        name: "Assistant",
        what: "A conversation: pick a prompt, attach records (client:1, or found by name), ask, refine (shorter, more formal…) and use the answer. Answers appear as they're written, and conversations are kept for the person to reopen (save={false} to not keep them).",
        code: '<mod.Component of={aiContract.components.Assistant} context={["client:1"]} onUse={setText} />',
      },
      {
        name: "AskKnowledge",
        what: "A question box answered from the knowledge base, with links to the pages.",
        code: '<mod.Component of={aiContract.components.AskKnowledge} tags={["handbook"]} />',
      },
    ],
    server:
      "createAiServer({ providers: [ollamaProvider({ baseUrl, model })], tasks, knowledge: [snippetsContract], context: [clientsContract, notesContract] })",
    notes: [
      "The demo uses a fake model; start it with LLM_URL (an OpenAI-compatible server) or OLLAMA_URL=http://localhost:11434 for a real one.",
      "The demo's clients are a context source too (apps/demo/server/clients.ts): a real app's clients module declares the same context query.",
    ],
  },
  {
    id: "telemetry",
    name: "@hakeee/module-telemetry",
    what: "Traces and logs from ClickHouse, where the OpenTelemetry Collector writes them (Lantern's store): hosts and their health, a search with the query in the address, one trace as a waterfall. Here: the demo's own telemetry.",
    pages: [
      { page: telemetryContract.pages.hosts, label: "Hosts", params: {} },
      { page: telemetryContract.pages.search, label: "Slow spans", params: { signal: "traces", q: "duration>50ms" } },
      { page: telemetryContract.pages.search, label: "Log errors", params: { signal: "logs", q: "severity~err" } },
    ],
    components: [],
    server: 'createTelemetryServer({ clickhouse: { url: "http://127.0.0.1:8123", user: "lantern_ro", password } })',
    notes: [
      'Queries as text, the same in the search box, links and agents: service=demo duration>250ms attr.http.route~rules has:attr.error.type "words" -noise.',
      "Every value is a ClickHouse query parameter; the SQL that ran is shown under the results.",
      "The demo reads it with LANTERN_CLICKHOUSE_PASSWORD (lantern_ro's); rows carry an org only with orgAttribute.",
    ],
  },
];

function PageLink({ page, label, params }: ModuleDoc["pages"][number]) {
  const allowed = useCan(page.action ?? "");
  if (page.action && !allowed) return <Badge variant="outline">{label} (not for you)</Badge>;
  return (
    <Link to={page} params={params ?? {}} className="text-sm underline underline-offset-4">
      {label}
    </Link>
  );
}

export function ModulesPage() {
  return (
    <main className="space-y-8">
      <header className="space-y-2">
        <h1 className="text-3xl font-semibold">Modules</h1>
        <p className="text-muted-foreground">
          Each module is a server part (tables, operations, events), a contract, and a web part: pages, and components other modules' pages show through the
          contract. Install the web parts in one host:
        </p>
        <Code>{`const host = createWebHost({
  modules: [myAppWeb, accessWeb, orgsWeb, tasksWeb, notesWeb, filesWeb, snippetsWeb, messagingWeb, calendarWeb, pushWeb, rulesWeb, aiWeb],
  baseUrl: "/m",
  publicUrl: "/p",
  strings: { tasks: { en: { nav: "Projects" } } }, // reword any module's text
});

// A page of your own app, showing other modules' components:
const mod = webModule({ contract: myAppContract, requires: [notesContract, filesContract] });
function ClientPage({ params }) {
  return <mod.Component of={notesContract.components.NotesPanel} target={\`client:\${params.id}\`} />;
}`}</Code>
      </header>
      {MODULES.map((m) => (
        <Card key={m.id} id={m.id}>
          <CardHeader>
            <CardTitle className="font-mono text-base">{m.name}</CardTitle>
            <CardDescription>{m.what}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-sm font-medium">See it:</span>
              {m.pages.map((p) => (
                <PageLink key={p.label} {...p} />
              ))}
            </div>
            {m.components.map((c) => (
              <div key={c.name} className="space-y-1">
                <p className="text-sm">
                  <span className="font-mono font-medium">{c.name}</span> — {c.what}
                </p>
                <Code>{c.code}</Code>
              </div>
            ))}
            <div className="space-y-1">
              <p className="text-sm font-medium">Server</p>
              <Code>{m.server}</Code>
            </div>
            {m.notes?.map((n) => (
              <p key={n} className="text-sm text-muted-foreground">
                {n}
              </p>
            ))}
          </CardContent>
        </Card>
      ))}
    </main>
  );
}
