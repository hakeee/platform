/**
 * The demo's own web module: its pages compose the modules' components the
 * way a real app's pages would (a client record with notes, files, emails and
 * an editor with snippets and AI), next to the ui gallery and the docs.
 */
import { attuneContract } from "@hakeee/module-attune/contract";
import { captureContract } from "@hakeee/module-capture/contract";
import { Link, PersonName, contribute, useMe, usePeople, webModule, type PageProps } from "@hakeee/module-host/web";
import { prototypesContract } from "@hakeee/module-prototypes/contract";
import { activityContract } from "@hakeee/module-activity/contract";
import { aiContract } from "@hakeee/module-ai/contract";
import { billingContract } from "@hakeee/module-billing/contract";
import { bookingsContract } from "@hakeee/module-bookings/contract";
import { calendarContract } from "@hakeee/module-calendar/contract";
// `Expr` is named here so the inferred `demoWeb` type below can be declared portably (TS2883).
import { telemetryContract, type Expr } from "@hakeee/module-telemetry/contract";
import { fieldsContract } from "@hakeee/module-fields/contract";
import { timeContract } from "@hakeee/module-time/contract";
import { approvalsContract } from "@hakeee/module-approvals/contract";
import { reportsContract } from "@hakeee/module-reports/contract";
import { filesContract } from "@hakeee/module-files/contract";
import { formsContract } from "@hakeee/module-forms/contract";
import { messagingContract } from "@hakeee/module-messaging/contract";
import { notesContract } from "@hakeee/module-notes/contract";
import { orgsContract } from "@hakeee/module-orgs/contract";
import { portalContract } from "@hakeee/module-portal/contract";
import { profileContract } from "@hakeee/module-profile/contract";
import { pushContract } from "@hakeee/module-push/contract";
import { rulesContract } from "@hakeee/module-rules/contract";
import { searchContract } from "@hakeee/module-search/contract";
import { snippetsContract } from "@hakeee/module-snippets/contract";
import { tasksContract } from "@hakeee/module-tasks/contract";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Field,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
  useToast,
} from "@hakeee/ui";
import { useState } from "react";
import { CLIENTS } from "./clients.js";
import { Code } from "./Code.js";
import { demoContract } from "./contract.js";

export { demoContract } from "./contract.js";
import { ModulesPage } from "./docs.js";
import { GalleryPage } from "./gallery/Gallery.js";

export const demo = webModule({
  contract: demoContract,
  requires: [
    orgsContract,
    profileContract,
    tasksContract,
    bookingsContract,
    formsContract,
    activityContract,
    billingContract,
    searchContract,
    fieldsContract,
    timeContract,
    approvalsContract,
    reportsContract,
    notesContract,
    filesContract,
    messagingContract,
    snippetsContract,
    aiContract,
    calendarContract,
    pushContract,
    rulesContract,
    portalContract,
    attuneContract,
    captureContract,
    prototypesContract,
    telemetryContract,
  ],
});

export { CLIENTS } from "./clients.js";

// --- home -----------------------------------------------------------------------------

function HomePage() {
  const me = useMe();
  const sections = [
    { to: demoContract.pages.gallery, title: "UI components", text: "Every @hakeee/ui component with its variants and the code to use it." },
    { to: demoContract.pages.modules, title: "Modules", text: "What each module offers: pages, components for your pages, and how to install them." },
    {
      to: demoContract.pages.client,
      params: { id: 1 },
      title: "A client record",
      text: "One app page composed from module components: notes, files, emails, snippets and AI drafts.",
    },
    { to: demoContract.pages.settings, title: "Settings", text: "Notifications: the bell, the inbox, this browser's push; calendar subscriptions." },
  ] as const;
  return (
    <main className="space-y-8">
      <header className="space-y-2">
        <h1 className="text-3xl font-semibold">Platform demo</h1>
        <p className="text-muted-foreground">
          Every ui component and every module, running against a real server with a made-up dog training company: two studios, five people with different roles.
          It's documentation to read and an inspiration for real pages. Everything works; restarting the demo resets the data.
        </p>
      </header>
      {me !== undefined && (
        <section className="space-y-3" aria-label="For you">
          {/* Where they were last time, the one open suggestion, and their pins: attune, as the person looking. */}
          <demo.Component of={attuneContract.components.ResumeCard} except={["/"]} />
          <demo.Component of={attuneContract.components.Suggestion} surface="home" />
          <demo.Component of={attuneContract.components.Pinned} surface="home" />
          <demo.Component of={captureContract.components.CaptureBox} kinds={["idea", "feeling", "task"]} />
          {/* Reminders from the person's prototypes whose time has come. */}
          <demo.Component of={prototypesContract.components.DueReminders} />
        </section>
      )}
      <Alert variant="info">
        <AlertTitle>Try being someone else</AlertTitle>
        <AlertDescription>
          Pick a person at the top. Hana (root) sees everything, Jan administers, Tereza works day to day, Petr may only read and sees only his studio's people,
          Eva works in the other studio. Buttons and pages appear and disappear with what each may do; the server checks every call anyway.
        </AlertDescription>
      </Alert>
      <div className="grid gap-4 sm:grid-cols-2">
        {sections.map((s) => (
          <Card key={s.title}>
            <CardHeader>
              <CardTitle>
                <Link to={s.to} params={"params" in s ? s.params : {}} className="hover:underline">
                  {s.title}
                </Link>
              </CardTitle>
              <CardDescription>{s.text}</CardDescription>
            </CardHeader>
          </Card>
        ))}
      </div>
      {me !== undefined && (
        <section className="space-y-3">
          <h2 className="text-xl font-semibold">This month</h2>
          <div className="grid gap-4 sm:grid-cols-3">
            <demo.Component of={reportsContract.components.MetricTile} source="time" metric="hours" period="thisMonth" />
            <demo.Component of={reportsContract.components.MetricTile} source="bookings" metric="bookings" period="thisMonth" />
            <demo.Component of={reportsContract.components.MetricTile} source="billing" metric="outstanding" />
          </div>
          <p className="text-xs text-muted-foreground">
            <code>{`<mod.Component of={reportsContract.components.MetricTile} source="time" metric="hours" period="thisMonth" />`}</code>: as the person looking
            (Tereza's hours are hers; Hana's are everyone's). Dashboards are under Reports.
          </p>
        </section>
      )}
      <section className="space-y-3">
        <h2 className="text-xl font-semibold">
          Your tasks
          {me !== undefined && (
            <span className="text-muted-foreground">
              , <PersonName id={me} />
            </span>
          )}
        </h2>
        <p className="text-sm text-muted-foreground">The tasks module's MyTasks component, as an app's home page shows it:</p>
        <Code>{`<mod.Component of={tasksContract.components.MyTasks} limit={5} />`}</Code>
        <Card>
          <CardContent className="pt-6">
            <demo.Component of={tasksContract.components.MyTasks} limit={5} />
          </CardContent>
        </Card>
      </section>
      <section className="space-y-3">
        <h2 className="text-xl font-semibold">Your bookings</h2>
        <Code>{`<mod.Component of={bookingsContract.components.MyBookings} limit={5} />`}</Code>
        <Card>
          <CardContent className="pt-6">
            <demo.Component of={bookingsContract.components.MyBookings} limit={5} />
          </CardContent>
        </Card>
      </section>
    </main>
  );
}

// --- clients --------------------------------------------------------------------------

function ClientsPage() {
  return (
    <main className="space-y-6">
      <h1 className="text-2xl font-semibold">Clients</h1>
      <p className="text-sm text-muted-foreground">
        An app's own records. Their pages show other modules' components; the modules only know them as references like client:1.
      </p>
      <ul className="divide-y rounded-lg border">
        {CLIENTS.map((c) => (
          <li key={c.id} className="flex flex-wrap items-center gap-3 p-3">
            <Link to={demoContract.pages.client} params={{ id: c.id }} className="font-medium hover:underline">
              {c.name}
            </Link>
            <span className="text-sm text-muted-foreground">with {c.dog}</span>
            <span className="text-sm text-muted-foreground">{c.email}</span>
          </li>
        ))}
      </ul>
    </main>
  );
}

function ClientPage({ params }: PageProps<typeof demoContract.pages.client>) {
  const client = CLIENTS.find((c) => c.id === params.id);
  if (!client) return <p>No such client.</p>;
  const ref = `client:${client.id}`;
  return (
    <main className="space-y-6">
      <Link to={demoContract.pages.clients} className="text-sm text-muted-foreground hover:underline">
        ← Clients
      </Link>
      <header className="flex flex-wrap items-baseline gap-3">
        <h1 className="text-2xl font-semibold">{client.name}</h1>
        <Badge variant="secondary">{client.dog}</Badge>
        <span className="text-sm text-muted-foreground">{client.email}</span>
      </header>
      <div className="rounded-lg border p-4">
        <demo.Component of={fieldsContract.components.CustomFields} target={ref} />
        <p className="pt-2 text-xs text-muted-foreground">
          <code>{`<mod.Component of={fieldsContract.components.CustomFields} target="${ref}" />`}</code>: the studio's own fields, defined under Custom fields.
        </p>
      </div>
      <Tabs defaultValue="activity">
        <TabsList>
          <TabsTrigger value="activity">Activity</TabsTrigger>
          <TabsTrigger value="notes">Notes</TabsTrigger>
          <TabsTrigger value="bookings">Bookings</TabsTrigger>
          <TabsTrigger value="forms">Forms</TabsTrigger>
          <TabsTrigger value="invoices">Invoices</TabsTrigger>
          <TabsTrigger value="time">Time</TabsTrigger>
          <TabsTrigger value="approvals">Approvals</TabsTrigger>
          <TabsTrigger value="files">Files</TabsTrigger>
          <TabsTrigger value="emails">Emails</TabsTrigger>
          <TabsTrigger value="write">Write to them</TabsTrigger>
          <TabsTrigger value="portal">Portal</TabsTrigger>
          <TabsTrigger value="rules">Automation</TabsTrigger>
        </TabsList>
        <TabsContent value="activity" className="space-y-4 pt-4">
          <Code>{`<mod.Component of={activityContract.components.ActivityFeed} target="${ref}" />
// server: createActivityServer({ access, notify: (call, m) => push.notify(…), sources: [{ contract: notesContract, event: "added", target: (p) => p.target, text }] })`}</Code>
          <demo.Component of={activityContract.components.ActivityFeed} target={ref} />
          <p className="text-sm text-muted-foreground">
            Type @ in a comment to mention someone: they get it in their bell. Notes, files, emails, bookings and forms about the client show here as they
            happen. Comments alone: <code>activityContract.components.Comments</code>.
          </p>
        </TabsContent>
        <TabsContent value="notes" className="space-y-4 pt-4">
          <Code>{`<mod.Component of={notesContract.components.NotesPanel} target="${ref}" />`}</Code>
          <demo.Component of={notesContract.components.NotesPanel} target={ref} />
        </TabsContent>
        <TabsContent value="bookings" className="space-y-4 pt-4">
          <Code>{`<mod.Component of={bookingsContract.components.RecordBookings} about="${ref}" defaultTitle="Private lesson: ${client.name.split(" ")[0]}" />`}</Code>
          <demo.Component of={bookingsContract.components.RecordBookings} about={ref} defaultTitle={`Private lesson: ${client.name.split(" ")[0]}`} />
          <p className="text-sm text-muted-foreground">
            Bookings about a client show in their portal too. The whole week, by resource, is under Bookings in the menu.
          </p>
        </TabsContent>
        <TabsContent value="forms" className="space-y-4 pt-4">
          <Code>{`<mod.Component of={formsContract.components.RecordForms} about="${ref}" />`}</Code>
          <demo.Component of={formsContract.components.RecordForms} about={ref} />
          <p className="text-sm text-muted-foreground">
            Anna has a liability waiver waiting in her portal (Portal tab: send her a link, it's printed in the API's console). When she signs it, a rule
            notifies Hana and Tereza. Forms are built under Forms in the menu.
          </p>
        </TabsContent>
        <TabsContent value="approvals" className="space-y-4 pt-4">
          <Code>{`<mod.Component of={approvalsContract.components.RecordApprovals} about="${ref}" />
// server: createApprovalsServer({ access, kinds: { refund: { label, approvers: [1] } }, notify: (call, n) => push.notify(…) })`}</Code>
          <demo.Component of={approvalsContract.components.RecordApprovals} about={ref} />
          <p className="text-sm text-muted-foreground">
            Tereza asked Hana about a refund for Anna: switch to Hana to decide it. The people asked hear through the bell, the header shows what waits for
            them, and rules can react when something is approved.
          </p>
        </TabsContent>
        <TabsContent value="time" className="space-y-4 pt-4">
          <Code>{`<mod.Component of={timeContract.components.RecordTime} about="${ref}" />
// server: createTimeServer({ access, timeZone: "Europe/Prague", personName })`}</Code>
          <demo.Component of={timeContract.components.RecordTime} about={ref} />
          <p className="text-sm text-muted-foreground">
            Everyone's time on the client, with a timer that stops into an entry. Each person's week, and the team's totals with a CSV for those who may manage
            everyone's time, are under Time.
          </p>
        </TabsContent>
        <TabsContent value="invoices" className="space-y-4 pt-4">
          <Code>{`<mod.Component of={billingContract.components.RecordInvoices} about="${ref}" />
// server: createBillingServer({ access, customerOf: (ref) => ({ name, email }) })`}</Code>
          <demo.Component of={billingContract.components.RecordInvoices} about={ref} />
          <p className="text-sm text-muted-foreground">
            Issued invoices show in the client's portal with what's due and the bank details, and in their activity. A rule tells Hana three days after one
            falls due unpaid. The seller's details, numbering and price list are under Billing settings.
          </p>
        </TabsContent>
        <TabsContent value="files" className="space-y-4 pt-4">
          <Code>{`<mod.Component of={filesContract.components.FilesPanel} target="${ref}" share />`}</Code>
          <demo.Component of={filesContract.components.FilesPanel} target={ref} share />
        </TabsContent>
        <TabsContent value="emails" className="space-y-4 pt-4">
          <Code>{`<mod.Component of={messagingContract.components.MessageHistory} about="${ref}" />`}</Code>
          <demo.Component of={messagingContract.components.MessageHistory} about={ref} />
        </TabsContent>
        <TabsContent value="write" className="space-y-4 pt-4">
          <Writer client={client} />
        </TabsContent>
        <TabsContent value="portal" className="space-y-4 pt-4">
          <Code>{`<mod.Component of={portalContract.components.PortalAccess} subject="${ref}" />`}</Code>
          <demo.Component of={portalContract.components.PortalAccess} subject={ref} />
          <p className="text-sm text-muted-foreground">
            The demo has no real mail: the link is printed in the API's console. It opens /portal, the client's own page, which shows the notes written for
            them, emails sent to their address, files shared with them (Files tab) and the app's own section about their dog.
          </p>
        </TabsContent>
        <TabsContent value="rules" className="space-y-4 pt-4">
          <Code>{`<mod.Component of={rulesContract.components.RecordRules} record="${ref}" />`}</Code>
          <demo.Component of={rulesContract.components.RecordRules} record={ref} />
        </TabsContent>
      </Tabs>
    </main>
  );
}

/** An app's editor with the snippet picker and the AI draft button beside it, drawing on the team's pages; and the assistant, about this client. */
function Writer({ client }: { client: (typeof CLIENTS)[number] }) {
  const [text, setText] = useState("");
  const ref = `client:${client.id}`;
  return (
    <div className="space-y-4">
      <Code>{`<mod.Component of={snippetsContract.components.SnippetPicker} tag="topic" onInsert={(t) => setText((x) => x + t)} />
<mod.Component of={aiContract.components.DraftButton} task="sessionNote" facts={{ client: "${client.name} and ${client.dog}", topic: "recall" }}
  knowledge onDraft={setText} />   // draws on the team's pages and says which`}</Code>
      <Field label={`Note for ${client.name}`} hint="The app decides what happens with the text: save it as a note, send it as an email…">
        <Textarea rows={8} value={text} onChange={(e) => setText(e.target.value)} />
      </Field>
      <div className="flex flex-wrap items-start gap-3">
        <demo.Component
          of={snippetsContract.components.SnippetPicker}
          tag="topic"
          label="Insert a topic"
          onInsert={(t) => setText((x) => (x ? `${x}\n${t}` : t))}
        />
        <demo.Component
          of={aiContract.components.DraftButton}
          task="sessionNote"
          facts={{ client: `${client.name} and ${client.dog}`, topic: "recall" }}
          material={text ? [text] : []}
          knowledge
          onDraft={setText}
        />
      </div>
      <Code>{`<mod.Component of={aiContract.components.Assistant} context={["${ref}"]} onUse={setText} />
// server: createAiServer({ context: [clientsContract, notesContract], … }): the client's facts and their latest notes go along`}</Code>
      <div className="rounded-lg border p-4">
        <demo.Component of={aiContract.components.Assistant} title={`Assistant, about ${client.name}`} context={[ref]} onUse={setText} />
      </div>
      <p className="text-xs text-muted-foreground">
        No AI here? AI is off for this org, or a person without ai:draft is looking. Settings are under AI drafting in the menu; prompts under Assistant →
        Manage prompts.
      </p>
    </div>
  );
}

// --- settings -------------------------------------------------------------------------

function SettingsPage() {
  const tasks = demo.useModule(tasksContract);
  const projects = tasks.queries.projects.useQuery({});
  const push = demo.useModule(pushContract);
  const people = usePeople() ?? [];
  const me = useMe();
  const [sent, setSent] = useState<string | null>(null);
  const [to, setTo] = useState<number | undefined>(undefined);
  const toast = useToast();
  const project = projects.data?.[0];
  const send = async (target: number | undefined) => {
    const result = (await (await fetch(`/demo-api/notify-me${target ? `?to=${target}` : ""}`, { method: "POST" })).json()) as { sent: number };
    await push.queries.inbox.invalidate();
    const whose = target && target !== me ? `${people.find((p) => p.id === target)?.name ?? "Their"}'s inbox` : "your inbox (the bell at the top)";
    setSent(`In ${whose}; pushed to ${result.sent} browser(s).`);
    if (target && target !== me) toast({ title: "Sent", description: `In ${whose}.`, variant: "success" });
  };
  return (
    <main className="space-y-10">
      <h1 className="text-2xl font-semibold">Settings</h1>
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Language</h2>
        <p className="text-sm text-muted-foreground">
          Each person's language, the same in every studio and on every device (the profile module). The app follows it, and push writes notifications given per
          language (`title: {"{ en, cs }"}`) in each recipient's: switch to Czech and send yourself a test notification below.
        </p>
        <Code>{`<mod.Component of={profileContract.components.LanguagePicker} />
<ProfileLanguage onLanguage={setLanguage} />                    // in the app, inside ModuleHostProvider
// server: createProfileServer({ languages: ["en", "cs"] });
//         createPushServer({ languageOf: (call, userIds) => profile.queries.languages(call, { userIds }) })`}</Code>
        <demo.Component of={profileContract.components.LanguagePicker} />
      </section>
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Notifications in the app</h2>
        <p className="text-sm text-muted-foreground">
          Everything push.notify sends, from the app or a rule's "Notify people" action, also lands in the person's inbox in the current studio, whether or not
          a browser is subscribed. The bell sits in this demo's header; its panel links to the full page. Other people's bells look for new ones every 30
          seconds and when the tab gets focus. Petr (viewer) may read his but not mark them read.
        </p>
        <Code>{`<mod.Component of={pushContract.components.NotificationBell} />          // the header: unread count, latest, mark all read
<Link to={pushContract.pages.notifications}>Notifications</Link>            // the page: filter, mark, remove, older ones
// server: push.commands.notify(caller, { userIds, title, body, url: "/lessons/4" })  (inbox: false for push only)`}</Code>
        <div className="flex flex-wrap items-center gap-3 rounded-lg border p-3">
          <span className="text-sm text-muted-foreground">Here, as a stand-alone bell:</span>
          <demo.Component of={pushContract.components.NotificationBell} limit={5} />
          <Link to={pushContract.pages.notifications} className="text-sm underline">
            All notifications
          </Link>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="secondary" size="sm" onClick={() => void send(undefined)}>
            Send me a test notification
          </Button>
          <select
            aria-label="Send to a colleague"
            className="h-9 rounded-md border border-input bg-background px-2 text-sm"
            value={to ?? ""}
            onChange={(e) => setTo(e.target.value ? Number(e.target.value) : undefined)}
          >
            <option value="">A colleague…</option>
            {people
              .filter((p) => p.id !== me)
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
          </select>
          <Button variant="secondary" size="sm" disabled={!to} onClick={() => void send(to)}>
            Send to them
          </Button>
          {sent && <span className="text-sm text-muted-foreground">{sent}</span>}
        </div>
      </section>
      <section className="space-y-3">
        <Code>{`<mod.Component of={pushContract.components.NotificationSettings} />
// server: createPushServer({ kinds: { mention: { label, email: true } }, email: (call, m) => … }); notify({ kind: "mention", … })`}</Code>
        <demo.Component of={pushContract.components.NotificationSettings} />
        <p className="text-sm text-muted-foreground">
          Per kind: in the app (the bell), this browser's pushes, email (sent through messaging's outbox here). Quiet hours hold browser pushes back; the bell
          still gets them. Preferences are per studio.
        </p>
      </section>
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Notifications in this browser</h2>
        <Code>{`<mod.Component of={pushContract.components.PushToggle} description="…" />`}</Code>
        <demo.Component
          of={pushContract.components.PushToggle}
          description="Reminders and news from your rules (see Automation). The demo's service worker is public/sw.js."
        />
      </section>
      {project && (
        <section className="space-y-3">
          <Code>{`<mod.Component of={calendarContract.components.CalendarFeeds} name={project.name} parts={[{ source: "tasks", picks: { project: [String(project.id)] } }]} title="…" />`}</Code>
          <demo.Component
            of={calendarContract.components.CalendarFeeds}
            name={project.name}
            parts={[{ source: "tasks", picks: { project: [String(project.id)] } }]}
            title={`Due dates of “${project.name}” in your calendar`}
          />
        </section>
      )}
      <p className="text-sm text-muted-foreground">
        All your subscriptions:{" "}
        <Link to={calendarContract.pages.feeds} className="underline">
          Calendar subscriptions
        </Link>
        .
      </p>
    </main>
  );
}

/** The demo web module: its pages and nav. */
/** On each idea in the capture inbox: sketch a prototype from it (prototypes' `SketchButton`). */
function SketchIdea({ entry }: { entry: { id: number; kind: string; text: string } }) {
  if (entry.kind !== "idea") return null;
  return <demo.Component of={prototypesContract.components.SketchButton} text={entry.text} ideaIds={[entry.id]} />;
}

export const demoWeb = demo.define({
  contributions: [contribute(captureContract.slots["entry.actions"], SketchIdea)],
  pages: { home: HomePage, gallery: GalleryPage, modules: ModulesPage, clients: ClientsPage, client: ClientPage, settings: SettingsPage },
  nav: [
    { label: "Start", to: demoContract.pages.home, order: 1 },
    { label: "UI components", to: demoContract.pages.gallery, order: 2 },
    { label: "Modules", to: demoContract.pages.modules, order: 3 },
    { label: "Clients", to: demoContract.pages.clients, activeOn: [demoContract.pages.client], order: 4 },
    { label: "Settings", to: demoContract.pages.settings, order: 5 },
  ],
});
