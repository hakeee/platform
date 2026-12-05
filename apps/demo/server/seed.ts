/**
 * A small made-up company to look at: two studios (orgs), five people with
 * different roles, and a bit of everything in each module. Dates are relative
 * to today, so the demo always looks current.
 */
import { aiContract } from "@hakeee/module-ai/contract";
import { calendarContract } from "@hakeee/module-calendar/contract";
import { filesContract } from "@hakeee/module-files/contract";
import { iamContract } from "@hakeee/module-host/iam";
import type { Iam } from "@hakeee/module-host/iam/server";
import type { ServerHost } from "@hakeee/module-host/server";
import { messagingContract } from "@hakeee/module-messaging/contract";
import { notesContract } from "@hakeee/module-notes/contract";
import { orgsContract } from "@hakeee/module-orgs/contract";
import { rulesContract } from "@hakeee/module-rules/contract";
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
  await orgs.commands.saveMember(as(1), { orgId: praha.id, userId: 2, attributes: { contract: "employee" }, divisionIds: [training.id, seminars.id] });
  await orgs.commands.saveMember(as(1), { orgId: praha.id, userId: 3, divisionIds: [training.id], activeFrom: day(-400) });
  await orgs.commands.saveMember(as(1), { orgId: praha.id, userId: 4, attributes: { contract: "external" }, activeTo: day(180) });
  await orgs.commands.saveMember(as(1), { orgId: brno.id, userId: 5 });

  const iam = host.client(iamContract);
  await iam.commands.setUserRoles(as(1), { userId: 2, roles: ["admin"] });
  await iam.commands.setUserRoles(as(1), { userId: 3, roles: ["staff"] });
  await iam.commands.setUserRoles(as(1), { userId: 4, roles: ["viewer"] });
  await iam.commands.setUserRoles(as(1), { userId: 5, roles: ["staff"] });

  // --- snippets ---
  const snippets = host.client(snippetsContract);
  const topics = [
    [{ en: "Recall", cs: "Přivolání" }, { en: "Comes when called, first on a long line.", cs: "Přiběhne na zavolání, nejdřív na dlouhém vodítku." }],
    [{ en: "Loose-lead walking", cs: "Chůze na volném vodítku" }, { en: "Walks beside you without pulling.", cs: "Jde vedle vás a netahá." }],
    [{ en: "Settle on a mat", cs: "Klid na podložce" }, { en: "Lies down and relaxes on the mat while you talk.", cs: "Lehne si a uvolní se na podložce, zatímco mluvíte." }],
  ] as const;
  for (const [i, [title, body]] of topics.entries()) await snippets.commands.create(owner, { title, body, tags: ["topic"], sort: i });
  await snippets.commands.create(owner, { title: { en: "Thanks for your message" }, body: { en: "Thank you for your message, we'll get back to you within a day." }, tags: ["reply"] });
  await snippets.commands.create(owner, { shared: true, title: { en: "Opening hours", cs: "Otevírací doba" }, body: { en: "We're open Monday to Friday, 9–18.", cs: "Máme otevřeno v pondělí až pátek, 9–18." }, tags: ["reply"] });

  // --- tasks ---
  const tasks = host.client(tasksContract);
  const course = await tasks.commands.saveProject(owner, { name: "Spring course", description: "Puppy and beginners' groups, March–May.", ownerId: 1, startDate: day(-14), dueDate: day(45), columns: [{ id: "todo", name: "To do" }, { id: "doing", name: "In progress" }, { id: "done", name: "Done" }] });
  const site = await tasks.commands.saveProject(owner, { name: "New website", ownerId: 2, startDate: day(-5), dueDate: day(40) });
  const t1 = await tasks.commands.createTask(owner, { projectId: course.id, title: "Book the hall for Saturdays", priority: "high", startDate: day(-9), dueDate: day(-2), assigneeIds: [2], labels: ["venue"] });
  await tasks.commands.createTask(owner, { projectId: course.id, title: "Write the course plan", description: "Eight sessions; recall, lead walking and settling in the first four.", startDate: day(-3), dueDate: day(5), assigneeIds: [3], labels: ["content"], checklist: [{ text: "Sessions 1–4", done: true }, { text: "Sessions 5–8", done: false }, { text: "Homework sheets", done: false }] });
  const t3 = await tasks.commands.createTask(owner, { projectId: course.id, title: "Order clickers and treat pouches", startDate: day(6), dueDate: day(12), assigneeIds: [1, 3], priority: "low" });
  await tasks.commands.createTask(owner, { projectId: course.id, title: "Announce the course", startDate: day(-1), dueDate: day(1), assigneeIds: [1], priority: "urgent", labels: ["marketing"], links: ["client:1"] });
  await tasks.commands.createTask(owner, { projectId: course.id, parentId: t1.id, title: "Ask the school about the gym" });
  await tasks.commands.moveTask(owner, { id: t3.id, column: "doing", position: 0 });
  const done = await tasks.commands.createTask(owner, { projectId: course.id, title: "Set the price", assigneeIds: [2], startDate: day(-12), dueDate: day(-6) });
  await tasks.commands.moveTask(owner, { id: done.id, column: "done", position: 0 });
  await tasks.commands.addComment(as(2, 1), { taskId: t1.id, text: "The hall is free from 9 to 12, I'm waiting for their offer." });
  await tasks.commands.addComment(as(3, 1), { taskId: t1.id, text: "Could we have 13–16 instead? The puppies are calmer after lunch." });
  await tasks.commands.createTask(owner, { projectId: site.id, title: "Photos of the training field", assigneeIds: [3], startDate: day(8), dueDate: day(20) });
  await tasks.commands.createTask(owner, { projectId: site.id, title: "Price list page", assigneeIds: [2], startDate: day(2), dueDate: day(16) });
  await tasks.commands.createTask(owner, { projectId: site.id, title: "Booking form" });
  await tasks.commands.createTask(as(5, 2), { projectId: (await tasks.commands.saveProject(as(5, 2), { name: "Brno open day" })).id, title: "Print flyers", assigneeIds: [5], dueDate: day(3) });

  // --- notes on client 1 ---
  const notes = host.client(notesContract);
  await notes.commands.add(as(3, 1), { target: "client:1", visibility: "staff", text: "Rex is nervous around bikes; keep distance at the start of each session." });
  await notes.commands.add(as(2, 1), { target: "client:1", visibility: "staff", text: "Paid for the spring course on the 3rd." });
  await notes.commands.add(as(3, 1), { target: "client:1", visibility: "client", status: "draft", text: "Great progress today! Practise recall twice a day, five minutes each, on the long line." });
  await notes.commands.addPrivate(owner, { target: "client:1", text: "Ask about the second dog before offering the family discount." });

  // --- files on client 1 ---
  const files = host.client(filesContract);
  await files.commands.upload(as(3, 1), { ref: "client:1", name: "training-plan.txt", mimeType: "text/plain", base64: b64("Week 1: name game, hand target\nWeek 2: recall on a long line\n") });
  await files.commands.upload(as(2, 1), { ref: "client:1", name: "contract.pdf", mimeType: "application/pdf", base64: PDF });
  await files.commands.upload(as(3, 1), { ref: "client:1", name: "rex.png", mimeType: "image/png", base64: PNG });

  // --- emails ---
  const messaging = host.client(messagingContract);
  await messaging.commands.send(as(2, 1), { to: "anna@example.com", toName: "Anna Malá", template: "welcome", language: "cs", vars: { name: "Anna", link: "https://praha.example/invite/s3cret-token" }, about: "client:1" });
  await messaging.commands.send(as(3, 1), { to: "anna@example.com", toName: "Anna Malá", template: "note", language: "cs", vars: { name: "Anna", note: "Skvělý pokrok! Trénujte přivolání dvakrát denně." }, about: "client:1" });
  await messaging.commands.send(as(3, 1), { to: "old.address@bounce.example", toName: "Karel Veselý", template: "note", language: "en", vars: { name: "Karel", note: "See you next week." }, about: "client:2" });
  await messaging.commands.saveTemplate(owner, { key: "note", language: "en", subject: "Your notes from today, {name}", body: "Hi {name},\n\n{note}\n\nSee you soon,\n{business}" });

  // --- calendar, rules, AI ---
  await host.client(calendarContract).commands.create(owner, { kind: "tasks" });
  const rules = host.client(rulesContract);
  await rules.commands.save(owner, {
    name: "Email the office when a client gets a document",
    trigger: "files.attached",
    conditions: [{ path: "ref", op: "startsWith", value: "client:" }],
    actions: [{ type: "email", params: { to: "office@praha.example", file: "{name}" } }],
  });
  await rules.commands.save(owner, {
    name: "Tell Hana when a course task is done",
    trigger: "tasks.completed",
    conditions: [{ path: "projectId", op: "eq", value: course.id }],
    actions: [{ type: "notify", params: { userId: "1", title: "A task is done", body: "Task {taskId} in the spring course" } }],
  });
  await host.client(aiContract).commands.draft(as(3, 1), { task: "sessionNote", language: "en", facts: { client: "Anna and Rex", topic: "recall" } });
}
