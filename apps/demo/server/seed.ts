/**
 * A small made-up company to look at: two studios (orgs), five people with
 * different roles, and a bit of everything in each module. Dates are relative
 * to today, so the demo always looks current.
 */
import { activityContract } from "@hakeee/module-activity/contract";
import { aiContract } from "@hakeee/module-ai/contract";
import { billingContract } from "@hakeee/module-billing/contract";
import { bookingsContract } from "@hakeee/module-bookings/contract";
import { calendarContract } from "@hakeee/module-calendar/contract";
import { fieldsContract } from "@hakeee/module-fields/contract";
import { timeContract } from "@hakeee/module-time/contract";
import { approvalsContract } from "@hakeee/module-approvals/contract";
import { reportsContract } from "@hakeee/module-reports/contract";
import { filesContract } from "@hakeee/module-files/contract";
import { formsContract } from "@hakeee/module-forms/contract";
import { iamContract } from "@hakeee/module-host/iam";
import type { Iam } from "@hakeee/module-host/iam/server";
import type { ServerHost } from "@hakeee/module-host/server";
import { messagingContract } from "@hakeee/module-messaging/contract";
import { notesContract } from "@hakeee/module-notes/contract";
import { orgsContract } from "@hakeee/module-orgs/contract";
import { pushContract } from "@hakeee/module-push/contract";
import { rulesContract } from "@hakeee/module-rules/contract";
import type { Block } from "@hakeee/module-snippets/blocks";
import { snippetsContract } from "@hakeee/module-snippets/contract";
import { tasksContract } from "@hakeee/module-tasks/contract";

export const PEOPLE = [
  { id: 1, name: "Hana Nováková", email: "hana@praha.example", title: "Owner · root, both studios" },
  { id: 2, name: "Jan Svoboda", email: "jan@praha.example", title: "Manager · admin role, Praha (Training and Seminars divisions)" },
  { id: 3, name: "Tereza Dvořáková", email: "tereza@praha.example", title: "Trainer · staff role, Praha (Training division)" },
  { id: 4, name: "Petr Černý", email: "petr@praha.example", title: "Accountant · viewer role, Praha" },
  { id: 5, name: "Eva Králová", email: "eva@brno.example", title: "Trainer · staff role, Brno" },
] as const;

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toLocaleDateString("sv-SE");
const b64 = (text: string) => Buffer.from(text).toString("base64");
// A 1×1 PNG and a minimal PDF, so the files panel has more than text files.
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const PDF = b64("%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n");

export async function seed(host: ServerHost, _iam: Iam, sessionOf: (userId: number) => string) {
  const as = (userId: number, orgId?: number) => ({ userId, sessionId: sessionOf(userId), ...(orgId === undefined ? {} : { orgId }) });
  const owner = as(1, 1);

  // --- orgs and access ---
  const orgs = host.client(orgsContract);
  const praha = await orgs.commands.create(as(1), { slug: "praha", name: "Studio Praha", kind: "studio" });
  const brno = await orgs.commands.create(as(1), { slug: "brno", name: "Studio Brno", kind: "studio" });
  const training = await orgs.commands.saveDivision(as(1), { orgId: praha.id, name: { en: "Training", cs: "Výcvik" } });
  const seminars = await orgs.commands.saveDivision(as(1), { orgId: praha.id, name: { en: "Seminars", cs: "Semináře" } });
  await orgs.commands.saveMember(as(1), { orgId: praha.id, userId: 1 });
  await orgs.commands.saveMember(as(1), { orgId: brno.id, userId: 1 });
  await orgs.commands.saveMember(as(1), {
    orgId: praha.id,
    userId: 2,
    attributes: { contract: "HPP", hours: 40, first_aid: true, review: day(60) },
    divisionIds: [training.id, seminars.id],
  });
  await orgs.commands.saveMember(as(1), { orgId: praha.id, userId: 3, divisionIds: [training.id], activeFrom: day(-400) });
  await orgs.commands.saveMember(as(1), { orgId: praha.id, userId: 4, attributes: { contract: "OSVČ", hours: 8 }, activeTo: day(180) });
  await orgs.commands.saveMember(as(1), { orgId: brno.id, userId: 5 });

  const iam = host.client(iamContract);
  await iam.commands.setUserRoles(as(1), { userId: 2, roles: ["admin"] });
  await iam.commands.setUserRoles(as(1), { userId: 3, roles: ["staff"] });
  await iam.commands.setUserRoles(as(1), { userId: 4, roles: ["viewer"] });
  await iam.commands.setUserRoles(as(1), { userId: 5, roles: ["staff"] });

  // --- pages: the team's knowledge base and reusable texts ---
  const snippets = host.client(snippetsContract);
  let n = 0;
  const b = (type: Block["type"], text: string, extra: Partial<Block> = {}): Block => ({ id: `seed${n++}`, type, text, ...extra });
  const page = (input: Parameters<typeof snippets.commands.create>[1]) => snippets.commands.create(owner, input);

  const handbook = await page({
    title: { en: "Training handbook", cs: "Příručka výcviku" },
    icon: "📚",
    content: {
      en: [
        b("paragraph", "How we train: the methods every trainer uses, so clients hear the same thing from all of us."),
        b("callout", "Reward what you want to see; never punish a dog for coming to you.", { icon: "💡" }),
      ],
      cs: [
        b("paragraph", "Jak trénujeme: metody, které používá každý trenér, aby klienti slyšeli od všech totéž."),
        b("callout", "Odměňujte to, co chcete vidět; psa nikdy netrestejte za to, že k vám přišel.", { icon: "💡" }),
      ],
    },
  });
  const recall = await page({
    parentId: handbook.id,
    title: { en: "Recall", cs: "Přivolání" },
    icon: "🐕",
    tags: ["topic"],
    content: {
      en: [
        b("paragraph", "Comes when called, first on a long line."),
        b("heading2", "Steps"),
        b("numbered", "Say the dog's name once, in a happy voice, and run a few steps away."),
        b("numbered", "Reward **every** return with something better than what the dog left."),
        b("numbered", "Practise indoors, then in the garden, then on a *long line* outside."),
        b("heading2", "On a long line"),
        b("paragraph", "Use a 10 m line on a harness. Call only when you're sure the dog will come; if not, walk closer first."),
        b("toggle", "Common mistakes"),
        b("bullet", "Calling the dog to end the fun (putting the lead on, going home).", { indent: 1 }),
        b("bullet", "Repeating the call: the dog learns it can wait.", { indent: 1 }),
      ],
      cs: [
        b("paragraph", "Přiběhne na zavolání, nejdřív na dlouhém vodítku."),
        b("heading2", "Postup"),
        b("numbered", "Zavolejte jméno psa jednou, vesele, a popoběhněte pár kroků pryč."),
        b("numbered", "Odměňte **každý** návrat něčím lepším, než co pes opustil."),
        b("numbered", "Trénujte doma, pak na zahradě, pak venku na *dlouhé šňůře*."),
        b("heading2", "Na dlouhé šňůře"),
        b("paragraph", "Použijte 10m šňůru na postroji. Volejte jen tehdy, když víte, že pes přijde; jinak se nejdřív přibližte."),
        b("toggle", "Časté chyby"),
        b("bullet", "Přivolání jako konec zábavy (připnutí vodítka, cesta domů).", { indent: 1 }),
        b("bullet", "Opakované volání: pes se naučí, že může počkat.", { indent: 1 }),
      ],
    },
  });
  const lead = await page({
    parentId: handbook.id,
    title: { en: "Loose-lead walking", cs: "Chůze na volném vodítku" },
    icon: "🦮",
    tags: ["topic"],
    content: {
      en: [
        b("paragraph", "Walks beside you without pulling."),
        b("bullet", "Stop the moment the lead goes tight; go on when it's loose."),
        b("bullet", "Reward at your knee, so that's where the dog wants to be."),
        b("paragraph", `Builds on [[page:${recall.id}]]: a dog that comes back pulls less.`),
      ],
      cs: [
        b("paragraph", "Jde vedle vás a netahá."),
        b("bullet", "Zastavte se, jakmile se vodítko napne; pokračujte, když povolí."),
        b("bullet", "Odměňujte u kolena, aby tam pes chtěl být."),
        b("paragraph", `Navazuje na [[page:${recall.id}]]: pes, který se vrací, méně táhne.`),
      ],
    },
  });
  await page({
    parentId: handbook.id,
    title: { en: "Settle on a mat", cs: "Klid na podložce" },
    icon: "🧘",
    tags: ["topic"],
    content: {
      en: [
        b("paragraph", "Lies down and relaxes on the mat while you talk."),
        b("todo", "Bring the dog's own mat to class", { checked: true }),
        b("todo", "Practise during meals at home"),
      ],
      cs: [
        b("paragraph", "Lehne si a uvolní se na podložce, zatímco mluvíte."),
        b("todo", "Přineste na lekci vlastní podložku psa", { checked: true }),
        b("todo", "Trénujte doma během jídla"),
      ],
    },
  });
  await page({
    title: { en: "How we write lesson notes", cs: "Jak píšeme poznámky z lekcí" },
    icon: "📝",
    content: {
      en: [
        b("paragraph", "A note goes to the client after every lesson. Keep it short and warm."),
        b("numbered", "What went well today: one concrete moment."),
        b("numbered", "What to practise at home, with the steps from the handbook."),
        b("numbered", "What we'll do next time."),
        b("quote", "Write to the client, not about the dog: “Rex came back every time you called him on the line.”"),
        b("paragraph", `Topics: [[page:${recall.id}]], [[page:${lead.id}]].`),
      ],
      cs: [
        b("paragraph", "Po každé lekci posíláme klientovi poznámku. Krátce a vlídně."),
        b("numbered", "Co se dnes povedlo: jeden konkrétní okamžik."),
        b("numbered", "Co trénovat doma, s postupem z příručky."),
        b("numbered", "Co uděláme příště."),
        b("quote", "Pište klientovi, ne o psovi: „Rex se vrátil pokaždé, když jste ho na šňůře zavolala.“"),
        b("paragraph", `Témata: [[page:${recall.id}]], [[page:${lead.id}]].`),
      ],
    },
  });
  await page({
    title: { en: "Puppy course plan" },
    icon: "🎓",
    content: {
      en: [
        b("heading2", "Eight weeks"),
        b("numbered", "Name, attention, settling in"),
        b("numbered", `Recall indoors — see [[page:${recall.id}]]`),
        b("numbered", "Lead walking basics"),
        b("numbered", "Meeting other dogs calmly"),
        b("divider", ""),
        b("todo", "Order clickers", { checked: true }),
        b("todo", "Book the hall for Saturdays"),
      ],
    },
  });
  await page({
    title: { en: "Thanks for your message", cs: "Děkujeme za zprávu" },
    body: { en: "Thank you for your message, we'll get back to you within a day.", cs: "Děkujeme za zprávu, ozveme se do druhého dne." },
    tags: ["reply"],
  });
  // Hana's own notes: only she sees them (switch to Hana; the others don't).
  await snippets.commands.create(owner, {
    private: true,
    icon: "🔒",
    title: { en: "My notes for the season", cs: "Moje poznámky k sezóně" },
    body: { en: "Ask Jan about a second trainer for Saturdays.", cs: "Zeptat se Jana na druhého trenéra na soboty." },
  });
  // Kept for the Seminars division: Jan and Hana see it, Tereza (Training only) doesn't.
  await snippets.commands.create(owner, {
    divisionId: seminars.id,
    icon: "🎤",
    title: { en: "Seminar speakers", cs: "Řečníci na semináře" },
    body: { en: "Confirm the spring speakers by the end of January.", cs: "Potvrdit jarní řečníky do konce ledna." },
  });
  await snippets.commands.create(owner, {
    shared: true,
    title: { en: "Opening hours", cs: "Otevírací doba" },
    icon: "🕘",
    body: { en: "We're open Monday to Friday, 9–18.", cs: "Máme otevřeno v pondělí až pátek, 9–18." },
    tags: ["reply"],
  });
  await snippets.commands.create(owner, {
    shared: true,
    title: { en: "Safety rules", cs: "Bezpečnostní pravidla" },
    icon: "⚠️",
    content: {
      en: [
        b("bullet", "Dogs on lead in the car park."),
        b("bullet", "Water and shade at every outdoor lesson."),
        b("bullet", "Stop a lesson when it's above 28 °C."),
      ],
      cs: [b("bullet", "Na parkovišti psi na vodítku."), b("bullet", "Voda a stín na každé venkovní lekci."), b("bullet", "Nad 28 °C lekci přerušte.")],
    },
  });
  await snippets.commands.setFavorite(owner, { id: handbook.id, favorite: true });

  // --- tasks ---
  const tasks = host.client(tasksContract);
  const course = await tasks.commands.saveProject(owner, {
    name: "Spring course",
    description: "Puppy and beginners' groups, March–May.",
    ownerId: 1,
    startDate: day(-14),
    dueDate: day(45),
    columns: [
      { id: "todo", name: "To do" },
      { id: "doing", name: "In progress" },
      { id: "done", name: "Done" },
    ],
  });
  const site = await tasks.commands.saveProject(owner, { name: "New website", ownerId: 2, startDate: day(-5), dueDate: day(40) });
  const t1 = await tasks.commands.createTask(owner, {
    projectId: course.id,
    title: "Book the hall for Saturdays",
    priority: "high",
    startDate: day(-9),
    dueDate: day(-2),
    assigneeIds: [2],
    labels: ["venue"],
  });
  await tasks.commands.createTask(owner, {
    projectId: course.id,
    title: "Write the course plan",
    description: "Eight sessions; recall, lead walking and settling in the first four.",
    startDate: day(-3),
    dueDate: day(5),
    assigneeIds: [3],
    labels: ["content"],
    checklist: [
      { text: "Sessions 1–4", done: true },
      { text: "Sessions 5–8", done: false },
      { text: "Homework sheets", done: false },
    ],
  });
  const t3 = await tasks.commands.createTask(owner, {
    projectId: course.id,
    title: "Order clickers and treat pouches",
    startDate: day(6),
    dueDate: day(12),
    assigneeIds: [1, 3],
    priority: "low",
  });
  await tasks.commands.createTask(owner, {
    projectId: course.id,
    title: "Announce the course",
    startDate: day(-1),
    dueDate: day(1),
    assigneeIds: [1],
    priority: "urgent",
    labels: ["marketing"],
    links: ["client:1"],
  });
  await tasks.commands.createTask(owner, { projectId: course.id, parentId: t1.id, title: "Ask the school about the gym" });
  await tasks.commands.moveTask(owner, { id: t3.id, column: "doing", position: 0 });
  const done = await tasks.commands.createTask(owner, {
    projectId: course.id,
    title: "Set the price",
    assigneeIds: [2],
    startDate: day(-12),
    dueDate: day(-6),
  });
  await tasks.commands.moveTask(owner, { id: done.id, column: "done", position: 0 });
  await tasks.commands.addComment(as(2, 1), { taskId: t1.id, text: "The hall is free from 9 to 12, I'm waiting for their offer." });
  await tasks.commands.addComment(as(3, 1), { taskId: t1.id, text: "Could we have 13–16 instead? The puppies are calmer after lunch." });
  const photos = await tasks.commands.createTask(owner, {
    projectId: site.id,
    title: "Photos of the training field",
    assigneeIds: [3],
    startDate: day(8),
    dueDate: day(20),
  });
  const prices = await tasks.commands.createTask(owner, {
    projectId: site.id,
    title: "Price list page",
    assigneeIds: [2],
    startDate: day(2),
    dueDate: day(16),
  });
  const form = await tasks.commands.createTask(owner, { projectId: site.id, title: "Booking form" });
  // The booking form waits for the price list; the price list page for the photos (it starts too early: a red arrow).
  await tasks.commands.updateTask(owner, { id: form.id, blockedBy: [prices.id] });
  await tasks.commands.updateTask(owner, { id: prices.id, blockedBy: [photos.id] });
  await tasks.commands.createTask(as(5, 2), {
    projectId: (await tasks.commands.saveProject(as(5, 2), { name: "Brno open day" })).id,
    title: "Print flyers",
    assigneeIds: [5],
    dueDate: day(3),
  });

  // --- notes on client 1 ---
  const notes = host.client(notesContract);
  await notes.commands.add(as(3, 1), {
    target: "client:1",
    visibility: "staff",
    text: "Rex is nervous around bikes; keep distance at the start of each session.",
  });
  await notes.commands.add(as(2, 1), { target: "client:1", visibility: "staff", text: "Paid for the spring course on the 3rd." });
  await notes.commands.add(as(3, 1), {
    target: "client:1",
    visibility: "client",
    status: "draft",
    text: "Great progress today! Practise recall twice a day, five minutes each, on the long line.",
  });
  await notes.commands.add(as(3, 1), {
    target: "client:1",
    visibility: "client",
    text: "Lesson 3: Rex held a sit-stay for 20 seconds with a bike passing at ten metres. Next time we'll halve the distance.",
  });
  await notes.commands.addPrivate(owner, { target: "client:1", text: "Ask about the second dog before offering the family discount." });

  // --- files on client 1 ---
  const files = host.client(filesContract);
  const plan = await files.commands.upload(as(3, 1), {
    ref: "client:1",
    name: "training-plan.txt",
    mimeType: "text/plain",
    base64: b64("Week 1: name game, hand target\nWeek 2: recall on a long line\n"),
  });
  // Shown to Anna in the portal; the contract and photo stay with staff.
  await files.commands.setShared(as(3, 1), { id: plan.id, ref: "client:1", shared: true });
  await files.commands.upload(as(2, 1), { ref: "client:1", name: "contract.pdf", mimeType: "application/pdf", base64: PDF });
  await files.commands.upload(as(3, 1), { ref: "client:1", name: "rex.png", mimeType: "image/png", base64: PNG });

  // --- emails ---
  const messaging = host.client(messagingContract);
  await messaging.commands.send(as(2, 1), {
    to: "anna@example.com",
    toName: "Anna Malá",
    template: "welcome",
    language: "cs",
    vars: { name: "Anna", link: "https://praha.example/invite/s3cret-token" },
    about: "client:1",
  });
  await messaging.commands.send(as(3, 1), {
    to: "anna@example.com",
    toName: "Anna Malá",
    template: "note",
    language: "cs",
    vars: { name: "Anna", note: "Skvělý pokrok! Trénujte přivolání dvakrát denně." },
    about: "client:1",
  });
  await messaging.commands.send(as(3, 1), {
    to: "old.address@bounce.example",
    toName: "Karel Veselý",
    template: "note",
    language: "en",
    vars: { name: "Karel", note: "See you next week." },
    about: "client:2",
  });
  await messaging.commands.saveTemplate(owner, {
    key: "note",
    language: "en",
    subject: "Your notes from today, {name}",
    body: "Hi {name},\n\n{note}\n\nSee you soon,\n{business}",
  });

  // --- calendar, rules, AI ---
  await host.client(calendarContract).commands.create(owner, { name: "My tasks", parts: [{ source: "tasks", picks: { whose: ["me"] } }] });
  const rules = host.client(rulesContract);
  await rules.commands.save(owner, {
    name: "Email the office when a client gets a document",
    trigger: "files.attached",
    conditions: [{ path: "refType", op: "eq", value: "client" }],
    actions: [{ type: "messaging.send", params: { template: "fileAdded", to: "office@praha.example", vars: "file = {name}", about: "{ref}" } }],
  });
  await rules.commands.save(owner, {
    name: "Tell Hana about new notes on Anna",
    trigger: "notes.added",
    conditions: [{ path: "target", op: "eq", value: "client:1" }],
    actions: [{ type: "push.notify", params: { people: ["1"], title: "A new note on Anna", body: "{text}" } }],
  });
  await rules.commands.save(owner, {
    name: "Tell Hana when a course task is done",
    trigger: "tasks.completed",
    conditions: [{ path: "projectId", op: "eq", value: course.id }],
    actions: [{ type: "push.notify", params: { people: ["1"], title: "A task is done", body: "{title} in {project}", kind: "task" } }],
  });
  await rules.commands.save(owner, {
    name: "Remind the assignees a day after a task was due",
    trigger: "tasks.due",
    timing: { offsetDays: 1, time: "08:00" },
    conditions: [],
    actions: [
      { type: "ai.write", params: { instruction: "A short, friendly reminder that the task {title} in {project} was due {dueDate}.", about: "{ref}" } },
      { type: "push.notify", params: { people: ["{assigneeIds}"], title: "Overdue: {title}", body: "{last.text}", kind: "task" } },
    ],
  });
  await rules.commands.save(owner, {
    name: "Tell people when a waitlisted booking gets its place",
    trigger: "bookings.confirmed",
    conditions: [],
    actions: [
      {
        type: "push.notify",
        params: { people: ["{bookedBy}"], title: "You got the {resource}", body: "{title} on {date} at {time} is confirmed.", kind: "booking" },
      },
    ],
  });
  await rules.commands.save(owner, {
    name: "Tell the trainers when a client signs a form in the portal",
    trigger: "forms.submitted",
    conditions: [{ path: "via", op: "eq", value: "portal" }],
    actions: [{ type: "push.notify", params: { people: ["1", "3"], title: "{form} is back", body: "Signed by {signedBy}", kind: "form" } }],
  });
  await rules.commands.save(owner, {
    name: "Remind the client's trainer when someone comments on a client",
    trigger: "activity.commented",
    conditions: [{ path: "targetType", op: "eq", value: "client" }],
    actions: [{ type: "push.notify", params: { people: ["3"], title: "New comment on {target}", body: "{text}" } }],
  });
  await rules.commands.save(owner, {
    name: "Tell Hana three days after an invoice falls due unpaid",
    trigger: "billing.due",
    timing: { offsetDays: 3, time: "09:00" },
    conditions: [],
    actions: [{ type: "push.notify", params: { people: ["1"], title: "Unpaid: {number}", body: "{customer} still owes {due} {currency}.", kind: "invoice" } }],
  });
  await rules.commands.save(owner, {
    name: "Monday digest of the spring course",
    trigger: "rules.schedule",
    timing: { every: "week", days: [0], time: "08:00" },
    conditions: [],
    actions: [
      { type: "ai.write", params: { instruction: "Summarise for the team what is open and late this week, in a few lines.", about: `project:${course.id}` } },
      { type: "messaging.send", params: { template: "digest", to: "office@praha.example", vars: "text = {last.text}" } },
    ],
  });
  await rules.commands.save(owner, {
    name: "Congratulate clients on their anniversary with us",
    trigger: "clients.anniversary",
    timing: { offsetDays: 0, time: "09:00" },
    conditions: [{ path: "years", op: "in", value: [1, 2, 5, 10] }],
    actions: [
      { type: "ai.write", params: { instruction: "A short, warm note to {name} and {dog}: {years} years of training with us.", about: "{ref}" } },
      { type: "messaging.send", params: { template: "note", to: "{email}", vars: "name = {name}\nnote = {last.text}", about: "{ref}" } },
    ],
  });
  const ai = host.client(aiContract);
  await ai.commands.draft(as(3, 1), { task: "sessionNote", language: "en", facts: { client: "Anna and Rex", topic: "recall" } });

  // --- AI prompts: the org's, and one of Eva's own ---
  await ai.commands.savePrompt(owner, {
    name: "Lesson note for the client",
    description: "After a lesson: what went well, one thing to practise, in our house style.",
    system:
      "You write the note a dog trainer sends a client after a lesson. Write to the client, not about the dog. Two or three short paragraphs: what went well, one thing to practise at home with how often, and a warm sign-off. Follow the team's pages on how we write lesson notes and on the training methods.",
    scope: "org",
    knowledge: true,
  });
  await ai.commands.savePrompt(owner, {
    name: "Reply to a client",
    description: "A short, friendly answer to a client's message.",
    system:
      "You write short, friendly replies to clients of a dog school. Use the client's first name, answer what they asked, and offer a next step. No more than five sentences.",
    scope: "org",
    knowledge: true,
  });
  await ai.commands.savePrompt(as(3, 1), {
    name: "Plan the next lesson",
    description: "Eva's own: a 45-minute plan from the client's goals and notes.",
    system:
      "You plan a 45-minute dog training lesson as a short list: warm-up, two or three exercises with minutes, and what to watch for. Base it on the client's goals and latest notes, and on the team's methods.",
    scope: "mine",
    knowledge: true,
  });

  // --- bookings: rooms and equipment per studio, a weekly course, a lesson for Anna, a clash and a waitlist ---
  const bookings = host.client(bookingsContract);
  const everyDay = [0, 1, 2, 3, 4, 5, 6];
  const hall = await bookings.commands.saveResource(owner, {
    name: "Big hall",
    kind: "room",
    capacity: 1,
    color: "teal",
    open: { from: "07:00", to: "21:00", days: everyDay },
  });
  const field = await bookings.commands.saveResource(owner, {
    name: "Agility field",
    kind: "outdoor",
    description: "Two full agility courses side by side.",
    capacity: 2,
    color: "olive",
    open: { from: "07:00", to: "20:00", days: everyDay },
  });
  await bookings.commands.saveResource(owner, {
    name: "Seminar room",
    kind: "room",
    capacity: 1,
    color: "indigo",
    open: { from: "08:00", to: "18:00", days: [0, 1, 2, 3, 4] },
  });
  await bookings.commands.book(as(3, 1), {
    resourceId: field.id,
    date: day(1),
    time: "17:00",
    durationMinutes: 60,
    title: "Agility A (course)",
    people: [3],
    repeat: { everyWeeks: 1, until: day(1 + 7 * 7) },
  });
  await bookings.commands.book(as(3, 1), {
    resourceId: hall.id,
    date: day(2),
    time: "10:00",
    durationMinutes: 60,
    title: "Private lesson: Anna and Rex",
    about: "client:1",
    people: [3],
  });
  // Tereza is on both: the calendar flags the clash.
  await bookings.commands.book(as(2, 1), { resourceId: hall.id, date: day(1), time: "17:30", durationMinutes: 60, title: "Puppy class", people: [3] });
  // The hall is taken then: Jan waits for a place.
  await bookings.commands.book(as(2, 1), { resourceId: hall.id, date: day(2), time: "10:30", durationMinutes: 90, title: "Grooming workshop", waitlist: true });
  const brnoHall = await bookings.commands.saveResource(as(1, brno.id), {
    name: "Training hall",
    kind: "room",
    open: { from: "08:00", to: "20:00", days: everyDay },
  });
  await bookings.commands.book(as(5, brno.id), { resourceId: brnoHall.id, date: day(3), time: "09:00", durationMinutes: 60, title: "Obedience", people: [5] });

  // --- forms: an intake questionnaire filled in for Anna, a waiver waiting for her in the portal, and feedback ---
  const forms = host.client(formsContract);
  const intake = await forms.commands.saveForm(owner, {
    name: "Intake questionnaire",
    description: "Before the first lesson: so the trainer knows the dog.",
    portal: true,
    fields: [
      { key: "dog", label: "Dog's name", kind: "text", required: true },
      { key: "breed", label: "Breed", kind: "text" },
      { key: "born", label: "Born", kind: "date" },
      { key: "goals", label: "What to work on", kind: "multiChoice", choices: ["Recall", "Lead walking", "Calm at home", "Agility"], required: true },
      { key: "worries", label: "Anything the trainer should know?", kind: "longText", help: "Fears, injuries, other dogs at home." },
    ],
  });
  const waiver = await forms.commands.saveForm(owner, {
    name: "Liability waiver",
    description: "Please read and sign before the first lesson.",
    portal: true,
    fields: [
      {
        key: "terms",
        label: "Terms",
        kind: "info",
        help: "Dogs stay on the lead outside the training area. The owner is responsible for the dog at all times.",
      },
      { key: "vaccinated", label: "My dog is vaccinated", kind: "yesNo", required: true },
      { key: "photos", label: "Photos from lessons may go on the studio's website", kind: "yesNo" },
      { key: "agree", label: "I've read and agree to the terms", kind: "yesNo", required: true },
      { key: "sign", label: "Signature", kind: "signature", required: true },
    ],
  });
  await forms.commands.saveForm(owner, {
    name: "Lesson feedback",
    fields: [
      { key: "rating", label: "How was it?", kind: "choice", choices: ["Great", "Good", "Could be better"], required: true },
      { key: "comment", label: "Anything to add?", kind: "longText" },
    ],
  });
  await forms.commands.submit(as(3, 1), {
    formId: intake.id,
    about: "client:1",
    answers: { dog: "Rex", breed: "Border collie", born: "2024-03-14", goals: ["Recall", "Agility"], worries: "Barks at bicycles." },
  });
  await forms.commands.request(as(3, 1), { formId: waiver.id, about: "client:1", due: day(5) });

  // --- billing: Praha pays VAT, Brno doesn't; Anna has a paid invoice, an overdue one and a draft ---
  const billing = host.client(billingContract);
  await billing.commands.saveSettings(owner, {
    name: "Studio Praha s.r.o.",
    address: "Hlavní 5\n110 00 Praha 1",
    companyId: "27074358",
    vatId: "CZ27074358",
    vatPayer: true,
    country: "CZ",
    iban: "CZ6508000000192000145399",
    footer: "Zapsáno v obchodním rejstříku u Městského soudu v Praze (made-up data).",
  });
  await billing.commands.saveSettings(as(1, brno.id), {
    name: "Studio Brno",
    address: "Dlouhá 2, 602 00 Brno",
    country: "CZ",
    vatPayer: false,
    iban: "CZ6508000000192000145399",
  });
  const privateLesson = await billing.commands.saveItem(owner, { name: "Private lesson", unit: "h", unitPrice: 600, vatRate: 21 });
  const agility = await billing.commands.saveItem(owner, { name: "Agility course (8 lessons)", unitPrice: 3200, vatRate: 21 });
  await billing.commands.saveItem(owner, { name: "Training book", unit: "pc", unitPrice: 350, vatRate: 12 });
  const line = (item: { name: string; unit: string; unitPrice: number; vatRate: number }, quantity = 1) => ({
    text: item.name,
    quantity,
    unit: item.unit,
    unitPrice: item.unitPrice,
    vatRate: item.vatRate,
  });
  const paidInvoice = await billing.commands.issue(as(3, 1), {
    id: (await billing.commands.saveDraft(as(3, 1), { about: "client:1", issueDate: day(-40), lines: [line(agility)] })).id,
  });
  await billing.commands.recordPayment(as(3, 1), { invoiceId: paidInvoice.id, amount: paidInvoice.total, date: day(-35), note: "Bank transfer" });
  await billing.commands.issue(as(3, 1), {
    id: (await billing.commands.saveDraft(as(3, 1), { about: "client:1", issueDate: day(-20), dueDate: day(-6), lines: [line(privateLesson, 2)] })).id,
  });
  await billing.commands.saveDraft(as(3, 1), { about: "client:1", lines: [line(privateLesson)] });

  // --- custom fields: Praha keeps a client's level, membership, newsletter and emergency contact ---
  const fields = host.client(fieldsContract);
  await fields.commands.saveDefinitions(owner, {
    type: "client",
    fields: [
      { key: "level", label: "Level", kind: "choice", choices: ["Beginner", "Intermediate", "Advanced"] },
      { key: "member_since", label: "Member since", kind: "date" },
      { key: "newsletter", label: "Newsletter", kind: "yesNo" },
      { key: "emergency", label: "Emergency contact", kind: "text", help: "Name and phone." },
    ],
  });
  await fields.commands.saveDefinitions(owner, { type: "task", fields: [{ key: "estimate", label: "Estimate (hours)", kind: "number" }] });
  await fields.commands.setValues(as(3, 1), {
    ref: "client:1",
    values: { level: "Intermediate", member_since: "2024-03-14", newsletter: true, emergency: "Petr Malý, 777 123 456" },
  });

  // --- time: Tereza's lessons and prep with Anna this week and last, Jan's admin; Tereza's timer runs ---
  const time = host.client(timeContract);
  for (const [user, offset, minutes, about, note, billable] of [
    [3, -8, 60, "client:1", "Private lesson", true],
    [3, -7, 30, "client:1", "Training plan", false],
    [3, -1, 90, "client:1", "Private lesson + recall", true],
    [3, 0, 45, "client:2", "Puppy class", true],
    [2, -2, 120, null, "Course schedule", false],
    [2, 0, 30, "client:1", "Call about the agility course", false],
  ] as const)
    await time.commands.log(as(user, 1), { date: day(offset), minutes, about, note, billable });
  await time.commands.start(as(3, 1), { about: "client:2", note: "Puppy class prep" });

  // --- approvals: Tereza asks Hana about a refund for Anna and both managers about a purchase; Jan approved her leave ---
  const approvals = host.client(approvalsContract);
  await approvals.commands.ask(as(3, 1), {
    kind: "refund",
    about: "client:1",
    title: "Refund one lesson to Anna",
    details: "Rex was ill on the day; 600 CZK back or a free lesson.",
  });
  const tunnel = await approvals.commands.ask(as(3, 1), { kind: "purchase", title: "A second agility tunnel", details: "4 200 CZK, for the Saturday course." });
  await approvals.commands.decide(as(2, 1), { id: tunnel.id, approve: true, comment: "Yes, the course is full." });
  const leave = await approvals.commands.ask(as(3, 1), { kind: "leave", title: "Friday off", details: day(4) });
  await approvals.commands.decide(as(2, 1), { id: leave.id, approve: true });

  // --- reports: Praha's overview and its money ---
  const reports = host.client(reportsContract);
  await reports.commands.saveDashboard(owner, {
    name: "Overview",
    tiles: [
      { id: "invoiced", source: "billing", metric: "invoiced", period: "12m", chart: "bars" },
      { id: "outstanding", source: "billing", metric: "outstanding", period: "thisMonth", chart: "number" },
      { id: "hours", source: "time", metric: "hours", period: "30d", chart: "bars" },
      { id: "bookings", source: "bookings", metric: "bookings", period: "thisMonth", chart: "bars" },
      { id: "pending", source: "approvals", metric: "pending", period: "thisMonth", chart: "number" },
      { id: "clients", source: "app", metric: "clients", period: "thisMonth", chart: "number" },
    ],
  });
  await reports.commands.saveDashboard(owner, {
    name: "Money",
    tiles: [
      { id: "invoiced", source: "billing", metric: "invoiced", period: "thisMonth", chart: "bars" },
      { id: "received", source: "billing", metric: "received", period: "thisMonth", chart: "bars" },
      { id: "overdue", source: "billing", metric: "overdue", period: "thisMonth", chart: "number" },
      { id: "billable", source: "time", metric: "billable", period: "thisMonth", chart: "number" },
    ],
  });

  // --- comments on Anna, one mentioning Jan (it lands in his bell) ---
  const activity = host.client(activityContract);
  const lesson = await activity.commands.comment(as(3, 1), { target: "client:1", text: "Rex's recall is much better. Next: the stay with distractions." });
  await activity.commands.comment(as(2, 1), { target: "client:1", text: "Nice! Let's offer her the agility course.", parentId: lesson.id });
  await activity.commands.comment(as(3, 1), { target: "client:1", text: "@Jan Svoboda could you send Anna the course dates?", mentions: [2] });

  // --- notifications (the bell): what rules and the app sent, some already read ---
  const push = host.client(pushContract);
  const notify = (orgId: number, userIds: number[], title: string, body: string, url?: string) =>
    push.commands.notify(as(1, orgId), { userIds, title, body, ...(url ? { url } : {}) });
  await notify(praha.id, [1, 2, 3, 4], "Welcome to Studio Praha", "Notifications from the app and its rules land here.", "/demo/settings");
  await push.commands.markRead(as(1, praha.id), { all: true });
  await notify(praha.id, [1, 3], "A task is done", "Book the hall for the seminar in Seminars", "/tasks");
  await notify(praha.id, [1, 2], "A new note on Anna", "Recall is much better; practise the stay at home.", "/demo/clients/1");
  await notify(praha.id, [1, 2, 3], "Overdue: Order new agility tunnels", "It was due two days ago.");
  await notify(brno.id, [1, 5], "Welcome to Studio Brno", "Each studio has its own notifications: switch the studio at the top.");
}
