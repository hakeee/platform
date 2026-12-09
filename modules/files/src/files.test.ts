import { defineServerModule, type ServerContext } from "@hakeee/module-host/server";
import { createTestHost } from "@hakeee/testing";
import Fastify from "fastify";
import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { filesContract } from "./contract.js";
import { createFilesServer } from "./server.js";

// Users 1 and 2 see client 4 and every task; user 3 sees tasks only.
const access = { client: (call: { userId: number }) => call.userId !== 3, task: () => true };
const attached: string[] = [];
let privacy: ServerContext<any, any, any>["privacy"];
const helper = defineServerModule({
  id: "helper",
  requires: [filesContract],
  setup: (ctx) => {
    privacy = ctx.privacy;
    ctx.on(filesContract, "attached", (_call, p) => void attached.push(`${p.name}@${p.ref}`));
  },
});
const authorize = async (caller: { userId: number }, action: string) => action !== "files:manageAll" || caller.userId === 1;
const b64 = (s: string) => Buffer.from(s).toString("base64");

function setup(extra: { quotaBytes?: number; maxBytes?: number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "files-"));
  const t = createTestHost([createFilesServer({ dir, access, ...extra }), helper], { authorize: authorize as never });
  return { ...t, dir, files: t.host.client(filesContract) };
}

describe("files", () => {
  it("stores bytes once by hash and checks access through the attached records", async () => {
    attached.length = 0;
    const { files, as, dir } = setup();
    const a = await files.commands.upload(as(2, 1), { ref: "client:4", name: "contract.pdf", mimeType: "application/pdf", base64: b64("%PDF same") });
    const b = await files.commands.upload(as(2, 1), { ref: "task:7", name: "copy.pdf", mimeType: "application/pdf", base64: b64("%PDF same") });
    expect(a.sha256).toBe(b.sha256);
    expect(readdirSync(join(dir, "1", a.sha256.slice(0, 2)))).toEqual([a.sha256]);
    expect(attached).toEqual(["contract.pdf@client:4", "copy.pdf@task:7"]);

    expect((await files.queries.list(as(1, 1), { ref: "client:4" })).map((f) => f.name)).toEqual(["contract.pdf"]);
    await expect(files.queries.list(as(3, 1), { ref: "client:4" })).rejects.toThrow(/no such record/);
    await expect(files.queries.get(as(3, 1), { id: a.id })).rejects.toThrow(/no such file/);
    expect((await files.queries.get(as(3, 1), { id: b.id })).name).toBe("copy.pdf");
    expect(Buffer.from((await files.queries.content(as(1, 1), { id: a.id })).base64, "base64").toString()).toBe("%PDF same");
    await expect(files.queries.get(as(2, 2), { id: a.id })).rejects.toThrow(/no such file/);
    expect(await files.queries.usage(as(2, 1), {})).toMatchObject({ bytes: 9, files: 2 });
  });

  it("refuses risky types, empty and oversized files, and full storage", async () => {
    const { files, as } = setup({ quotaBytes: 10 });
    await expect(files.commands.upload(as(2, 1), { ref: "task:1", name: "x.svg", mimeType: "image/svg+xml", base64: b64("<svg/>") })).rejects.toThrow(
      /aren't accepted/,
    );
    await expect(files.commands.upload(as(2, 1), { ref: "task:1", name: "x.txt", mimeType: "text/plain", base64: "" })).rejects.toThrow(/empty/);
    await files.commands.upload(as(2, 1), { ref: "task:1", name: "a.txt", mimeType: "text/plain", base64: b64("12345678") });
    await expect(files.commands.upload(as(2, 1), { ref: "task:1", name: "b.txt", mimeType: "text/plain", base64: b64("abcdefgh") })).rejects.toThrow(/full/);
  });

  it("erases a client's files but keeps those attached elsewhere", async () => {
    const { files, as, dir } = setup();
    const only = await files.commands.upload(as(2, 1), { ref: "client:4", name: "id.jpg", mimeType: "image/jpeg", base64: b64("jpeg bytes") });
    const shared = await files.commands.upload(as(2, 1), { ref: "client:4", name: "invoice.pdf", mimeType: "application/pdf", base64: b64("invoice") });
    await files.commands.link(as(2, 1), { id: shared.id, ref: "task:9" });
    const result = await privacy.run("erase", as(1, 1), "client", 4);
    expect(result).toEqual([{ module: "files", result: { removed: 1, kept: [{ count: 1, why: "also attached to other records" }] } }]);
    expect(
      readdirSync(join(dir, "1"), { recursive: true })
        .map(String)
        .some((p) => p.endsWith(only.sha256)),
    ).toBe(false);
    expect((await files.queries.get(as(1, 1), { id: shared.id })).links).toEqual(["task:9"]);
  });
});

describe("files for rules and AI", () => {
  it("says what was attached, attaches as the automation account, and lists files for AI", async () => {
    const { files, as } = setup();
    const a = await files.commands.upload(as(2, 1), { ref: "client:4", name: "contract.pdf", mimeType: "application/pdf", base64: b64("%PDF rules") });
    const catalog = await files.queries.automation(as(2, 1), { language: "cs" });
    expect(catalog.triggers.map((t) => [t.key, t.label])).toEqual([["attached", "Soubor se připojí k záznamu"]]);
    expect(catalog.actions.map((x) => x.key)).toEqual(["link"]);

    // Pickers find only files the caller may read: user 3 can't see client 4's until it's on task 9 too.
    expect(await files.queries.lookup(as(2, 1), { query: "contr" })).toEqual([{ ref: `file:${a.id}`, typeLabel: "File", label: "contract.pdf", hint: "1 kB" }]);
    expect(await files.queries.lookup(as(3, 1), { query: "contr" })).toEqual([]);
    await files.commands.automate(as(1, 1), { action: "link", params: { file: String(a.id), to: "task:9" }, payload: {}, language: "en", ruleId: 1 });
    expect((await files.queries.lookup(as(3, 1), { refs: [`file:${a.id}`] })).map((f) => f.label)).toEqual(["contract.pdf"]);
    expect((await files.queries.get(as(1, 1), { id: a.id })).links).toEqual(["client:4", "task:9"]);
    // User 3 sees the file through task 9 now, but not client 5.
    await expect(
      files.commands.automate(as(3, 1), { action: "link", params: { file: String(a.id), to: "client:5" }, payload: {}, language: "en", ruleId: 1 }),
    ).rejects.toThrow(/no such record/);

    const [item] = await files.queries.context(as(2, 1), { refs: ["client:4", "client:5"], language: "en" });
    expect(item).toMatchObject({ ref: "client:4", title: "Files", facts: { count: 1 } });
    expect(item!.text).toMatch(/^- contract\.pdf \(application\/pdf, 1 kB, \d{4}-\d{2}-\d{2}\)$/);
    expect(await files.queries.context(as(3, 1), { refs: ["client:4"], language: "en" })).toEqual([]);
  });

  it("shares a file with the client in the portal on one record only, for those who may change that record", async () => {
    const { files, as } = setup();
    const a = await files.commands.upload(as(2, 1), { ref: "client:4", name: "plan.pdf", mimeType: "application/pdf", base64: b64("%PDF plan") });
    await files.commands.link(as(2, 1), { id: a.id, ref: "task:9" });
    const portal = (subject: string) => files.queries.portal(as(9, 1), { subject, language: "en" });
    expect(await portal("client:4")).toEqual([]);

    await expect(files.commands.setShared(as(3, 1), { id: a.id, ref: "client:4", shared: true })).rejects.toThrow(/no such record/);
    await expect(files.commands.setShared(as(2, 1), { id: a.id, ref: "client:5", shared: true })).rejects.toThrow(/isn't attached/);
    expect((await files.commands.setShared(as(2, 1), { id: a.id, ref: "client:4", shared: true })).shared).toEqual(["client:4"]);

    expect(await portal("client:4")).toEqual([
      {
        id: String(a.id),
        section: "files",
        sectionLabel: "Files",
        title: "plan.pdf",
        date: a.createdAt,
        file: { name: "plan.pdf", mimeType: "application/pdf", size: 9 },
      },
    ]);
    // Shared on the client, not on the task; and nothing for other clients or orgs.
    expect(await portal("task:9")).toEqual([]);
    expect(await files.queries.portal(as(9, 2), { subject: "client:4", language: "en" })).toEqual([]);
    expect(Buffer.from((await files.queries.portalFile(as(9, 1), { subject: "client:4", id: String(a.id) })).base64, "base64").toString()).toBe("%PDF plan");
    await expect(files.queries.portalFile(as(9, 1), { subject: "client:5", id: String(a.id) })).rejects.toThrow(/no such file/);

    await files.commands.setArchived(as(2, 1), { id: a.id, archived: true });
    expect(await portal("client:4")).toEqual([]);
  });
});

describe("upload and download routes", () => {
  it("streams uploads to disk by hash and downloads them, without the vault", async () => {
    attached.length = 0;
    const t = setup({ maxBytes: 64 * 1024 });
    const app = Fastify();
    await app.register(t.host.routes, { prefix: "/m" });
    // No unlock: the routes need only a login.
    const as = (user: number, org = 1) => ({ "x-test-user": String(user), "x-test-org": String(org) });
    const upload = (user: number, query: string, payload: Buffer | string, type = "application/pdf") =>
      app.inject({ method: "POST", url: `/m/files/upload?${query}`, headers: { ...as(user), "content-type": type }, payload });

    const bytes = Buffer.alloc(40 * 1024, "a");
    const ok = await upload(2, "ref=client:4&name=" + encodeURIComponent("smlouva č.1.pdf"), bytes);
    expect(ok.statusCode).toBe(200);
    const file = ok.json();
    expect(file).toMatchObject({ name: "smlouva č.1.pdf", mimeType: "application/pdf", size: bytes.length, links: ["client:4"], uploadedBy: 2 });
    expect(attached).toEqual(["smlouva č.1.pdf@client:4"]);
    expect(Buffer.from((await t.files.queries.content(t.as(2, 1), { id: file.id })).base64, "base64").equals(bytes)).toBe(true);

    const down = await app.inject({ method: "GET", url: `/m/files/download/${file.id}`, headers: as(1) });
    expect(down.statusCode).toBe(200);
    expect(down.headers["content-length"]).toBe(String(bytes.length));
    expect(down.headers["content-disposition"]).toBe("attachment; filename*=UTF-8''smlouva%20%C4%8D.1.pdf");
    expect(down.rawPayload.equals(bytes)).toBe(true);
    expect((await app.inject({ method: "GET", url: `/m/files/download/${file.id}`, headers: as(3) })).statusCode).toBe(404);

    // Refusals: what the record allows, the type, the size, a missing name; nothing stays half-written.
    expect((await upload(3, "ref=client:4&name=a.pdf", "x")).statusCode).toBe(404);
    expect((await upload(2, "ref=task:1&name=a.svg", "<svg/>", "image/svg+xml")).statusCode).toBe(415);
    expect((await upload(2, "ref=task:1&name=big.pdf", Buffer.alloc(65 * 1024))).statusCode).toBe(413);
    expect((await upload(2, "ref=task:1&name=empty.pdf", "")).statusCode).toBe(400);
    expect((await upload(2, "ref=task:1", "x")).statusCode).toBe(400);
    expect((await upload(2, "ref=bad&name=a.pdf", "x")).statusCode).toBe(400);
    expect(readdirSync(join(t.dir, "1", ".uploads"))).toEqual([]);

    // A body larger than it says is cut off at the cap as it arrives.
    const sneaky = await app.inject({
      method: "POST",
      url: "/m/files/upload?ref=task:1&name=s.pdf",
      headers: { ...as(2), "content-type": "application/pdf", "transfer-encoding": "chunked" },
      payload: Buffer.alloc(70 * 1024),
    });
    expect(sneaky.statusCode).toBe(413);
    expect(readdirSync(join(t.dir, "1", ".uploads"))).toEqual([]);
    expect(existsSync(join(t.dir, "1", file.sha256.slice(0, 2), file.sha256))).toBe(true);
    await app.close();
  });
});
