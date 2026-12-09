import { OperationError } from "@hakeee/module-host";
import { defineServerModule, type Caller } from "@hakeee/module-host/server";
import { iso, parseRef, resolveOptions, type ModuleOptions, type RefAccess } from "@hakeee/module-kit";
import { defineAutomation, type Label } from "@hakeee/module-kit/automation";
import { defineRecords } from "@hakeee/module-kit/records";
import { and, desc, eq, inArray, like } from "drizzle-orm";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { Transform, type Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { filesContract, ref as refSchema, type FileInfo } from "./contract.js";

const L = (en: string, cs: string): Label => ({ en, cs });
const sizeText = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} kB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);
import * as schema from "./schema.js";

const { filesFile, filesLink } = schema;
type Row = typeof filesFile.$inferSelect;

/** Types browsers display inline are risky to serve from the app's origin (HTML, SVG run script), so only these are accepted. */
export const DEFAULT_MIME_TYPES = [
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "text/plain",
  "text/csv",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/msword",
  "application/zip",
];

export interface FilesOptions extends ModuleOptions {
  /** Where the bytes go: `<dir>/<org>/<hash prefix>/<hash>`. */
  dir: string;
  /** Who may read (or attach to) each kind of record. Types with no rule are refused. */
  access: Readonly<Record<string, RefAccess>>;
  maxBytes?: number;
  /** Bytes per org; null = no quota. */
  quotaBytes?: number | null;
  mimeTypes?: readonly string[];
  /** Privacy: which ref type is the client subject (`client:<id>`). Default `client`. */
  clientRef?: string;
}

export function createFilesServer(options: FilesOptions) {
  const { orgOf, now } = resolveOptions(options);
  const maxBytes = options.maxBytes ?? 20 * 1024 * 1024;
  const quota = options.quotaBytes === undefined ? 5 * 1024 ** 3 : options.quotaBytes;
  const mimeTypes = new Set(options.mimeTypes ?? DEFAULT_MIME_TYPES);
  const clientRef = options.clientRef ?? "client";
  const pathOf = (orgId: number, sha: string) => join(options.dir, String(orgId), sha.slice(0, 2), sha);

  return defineServerModule({
    contract: filesContract,
    schema,
    migrationsFolder: fileURLToPath(new URL("../migrations", import.meta.url)),
    implement: (ctx) => {
      const { db } = ctx;
      const linksOf = (ids: number[]) => (ids.length ? db.select().from(filesLink).where(inArray(filesLink.fileId, ids)).all() : []);
      const toDto = (r: Row, links = linksOf([r.id])): FileInfo => ({
        id: r.id,
        name: r.name,
        mimeType: r.mimeType,
        size: r.size,
        sha256: r.sha256,
        uploadedBy: r.uploadedBy,
        createdAt: iso(r.createdAt),
        links: links
          .filter((l) => l.fileId === r.id)
          .map((l) => l.ref)
          .sort(),
        shared: links
          .filter((l) => l.fileId === r.id && l.shared)
          .map((l) => l.ref)
          .sort(),
        archived: r.archived,
      });
      const mayAccess = async (call: Caller, ref: string, mode: "read" | "write") => {
        const parsed = parseRef(ref);
        const rule = parsed && options.access[parsed.type];
        return !!rule && !!parsed && (await rule(call, parsed, mode));
      };
      const requireRef = async (call: Caller, ref: string, mode: "read" | "write") => {
        if (!(await mayAccess(call, ref, mode))) throw new OperationError(404, "no such record");
      };
      /** A file in the caller's org they may read: uploader, manager, or access to any record it's attached to. */
      const fileFor = async (call: Caller, id: number) => {
        const row = db
          .select()
          .from(filesFile)
          .where(and(eq(filesFile.id, id), eq(filesFile.orgId, orgOf(call))))
          .get();
        if (row && (await readable(call, row))) return row;
        throw new OperationError(404, "no such file");
      };
      const readable = async (call: Caller, row: Row) => {
        if (row.uploadedBy === call.userId || (await ctx.can(call, "files:manageAll"))) return true;
        for (const l of linksOf([row.id])) if (await mayAccess(call, l.ref, "read")) return true;
        return false;
      };
      /** Files shared on a client's record, for the portal: in the org, not archived, newest first. */
      const sharedFiles = (call: Caller, subject: string) => {
        const ids = db
          .select()
          .from(filesLink)
          .where(and(eq(filesLink.ref, subject), eq(filesLink.orgId, orgOf(call)), eq(filesLink.shared, true)))
          .all()
          .map((l) => l.fileId);
        return ids.length
          ? db
              .select()
              .from(filesFile)
              .where(and(inArray(filesFile.id, ids), eq(filesFile.orgId, orgOf(call)), eq(filesFile.archived, false)))
              .orderBy(desc(filesFile.createdAt))
              .all()
          : [];
      };
      /** Files by name for pickers: the caller's org, not archived, only those they may read. */
      const records = defineRecords<Caller>({
        file: {
          label: { en: "File", cs: "Soubor" },
          search: async (call, query, limit) => {
            const rows = db
              .select()
              .from(filesFile)
              .where(and(eq(filesFile.orgId, orgOf(call)), eq(filesFile.archived, false), like(filesFile.name, `%${query.trim()}%`)))
              .orderBy(desc(filesFile.id))
              .limit(limit * 5)
              .all();
            const out = [];
            for (const r of rows) if (out.length < limit && (await readable(call, r))) out.push({ id: r.id, label: r.name, hint: sizeText(r.size) });
            return out;
          },
          get: async (call, ids) => {
            const wanted = ids.map(Number).filter(Number.isInteger);
            const rows = wanted.length
              ? db
                  .select()
                  .from(filesFile)
                  .where(and(eq(filesFile.orgId, orgOf(call)), inArray(filesFile.id, wanted)))
                  .all()
              : [];
            const out = [];
            for (const r of rows) if (await readable(call, r)) out.push({ id: r.id, label: r.name });
            return out;
          },
        },
      });
      const bytesUsed = (orgId: number) => {
        // Stored once per hash, so count each hash once.
        const rows = db.select({ sha: filesFile.sha256, size: filesFile.size }).from(filesFile).where(eq(filesFile.orgId, orgId)).all();
        return [...new Map(rows.map((r) => [r.sha, r.size])).values()].reduce((a, b) => a + b, 0);
      };
      /** Deletes bytes no row points at any more. */
      const collect = (orgId: number, sha: string) => {
        if (
          !db
            .select()
            .from(filesFile)
            .where(and(eq(filesFile.orgId, orgId), eq(filesFile.sha256, sha)))
            .get()
        )
          rmSync(pathOf(orgId, sha), { force: true });
      };
      const changed = (call: Caller, ref: string) => ctx.emit(call, "changed", { ref });
      const attached = (call: Caller, row: Row, ref: string) =>
        ctx.emit(call, "attached", {
          fileId: row.id,
          ref,
          refType: parseRef(ref)?.type ?? "",
          orgId: row.orgId,
          name: row.name,
          mimeType: row.mimeType,
          size: row.size,
          by: call.userId,
        });
      const tooLarge = () => new OperationError(413, `files can be at most ${Math.round(maxBytes / 1024 / 1024)} MB`);
      /** Checks the caller may attach to `ref` and the type is accepted; the type, lower-cased without parameters. */
      const accepted = async (call: Caller, ref: string, mimeType: string) => {
        await requireRef(call, ref, "write");
        const type = mimeType.split(";")[0]!.trim().toLowerCase();
        if (!mimeTypes.has(type)) throw new OperationError(415, `files of type ${type || "unknown"} aren't accepted`);
        return type;
      };
      /** Where an upload is written while it arrives: a fresh name under the org's `.uploads`. */
      const partPath = (orgId: number) => join(options.dir, String(orgId), ".uploads", `${randomUUID()}.part`);
      /**
       * Files the bytes written to `part` under their hash (or drops them when
       * the same bytes are already stored), records the file and attaches it.
       * `part` is gone afterwards either way.
       */
      const store = async (call: Caller, f: { ref: string; name: string; type: string; part: string; size: number; sha: string }) => {
        const orgId = orgOf(call);
        try {
          if (!f.size) throw new OperationError(400, "the file is empty");
          const target = pathOf(orgId, f.sha);
          if (!existsSync(target)) {
            if (quota !== null && bytesUsed(orgId) + f.size > quota) throw new OperationError(413, "the organization's file storage is full");
            mkdirSync(join(target, ".."), { recursive: true });
            // Written aside then renamed, so a crash never leaves a half-written file under its hash.
            renameSync(f.part, target);
          }
        } finally {
          rmSync(f.part, { force: true });
        }
        const row = db
          .insert(filesFile)
          .values({ orgId, name: f.name.replace(/[/\\\0]/g, "_"), mimeType: f.type, size: f.size, sha256: f.sha, uploadedBy: call.userId, createdAt: now() })
          .returning()
          .get();
        db.insert(filesLink).values({ fileId: row.id, orgId, ref: f.ref }).run();
        await attached(call, row, f.ref);
        await changed(call, f.ref);
        return row;
      };
      /** Writes a request body to a part file as it arrives, hashing and counting it; refuses past `maxBytes`. */
      const receive = async (body: Readable, part: string) => {
        const hash = createHash("sha256");
        let size = 0;
        mkdirSync(join(part, ".."), { recursive: true });
        try {
          await pipeline(
            body,
            new Transform({
              transform(chunk: Buffer, _encoding, next) {
                size += chunk.length;
                if (size > maxBytes) return next(tooLarge());
                hash.update(chunk);
                next(null, chunk);
              },
            }),
            createWriteStream(part),
          );
        } catch (error) {
          rmSync(part, { force: true });
          throw error;
        }
        return { size, sha: hash.digest("hex") };
      };

      const linkFile = async (call: Caller, id: number, ref: string) => {
        const row = await fileFor(call, id);
        await requireRef(call, ref, "write");
        const added = db.insert(filesLink).values({ fileId: id, orgId: row.orgId, ref }).onConflictDoNothing().run().changes > 0;
        if (added) await attached(call, row, ref);
        await changed(call, ref);
        return row;
      };

      const automation = defineAutomation<Caller>({
        contract: filesContract,
        triggers: {
          attached: {
            label: L("A file is attached to a record", "Soubor se připojí k záznamu"),
            fields: [
              { path: "ref", label: L("The record", "Záznam"), kind: "ref" },
              { path: "refType", label: L("Kind of record", "Druh záznamu") },
              { path: "name", label: L("File name", "Název souboru") },
              { path: "mimeType", label: L("File type", "Typ souboru") },
              { path: "size", label: L("Size (bytes)", "Velikost (bajty)"), kind: "number" },
              { path: "by", label: L("Attached by", "Připojil(a)"), kind: "person" },
              { path: "fileId", label: L("The file", "Soubor"), kind: "number", ref: "file" },
            ],
            idFrom: ["fileId", "ref"],
          },
        },
        actions: {
          link: {
            label: L("Attach a file to another record", "Připojit soubor k dalšímu záznamu"),
            params: [
              {
                key: "file",
                label: L("File", "Soubor"),
                kind: "number",
                ref: "file",
                required: true,
                help: L("Usually {fileId}: the file of the event.", "Obvykle {fileId}: soubor z události."),
              },
              { key: "to", label: L("Record", "Záznam"), kind: "ref", required: true },
            ],
            run: async (call, p) => void (await linkFile(call, Number(p.file), String(p.to))),
          },
        },
      });

      ctx.privacy.handle("client", {
        export: (_call, clientId) => {
          const ids = db
            .select()
            .from(filesLink)
            .where(eq(filesLink.ref, `${clientRef}:${clientId}`))
            .all()
            .map((l) => l.fileId);
          const rows = ids.length ? db.select().from(filesFile).where(inArray(filesFile.id, ids)).all() : [];
          return rows.length
            ? {
                files: rows.map((r) => ({
                  ...toDto(r),
                  base64: existsSync(pathOf(r.orgId, r.sha256)) ? readFileSync(pathOf(r.orgId, r.sha256)).toString("base64") : null,
                })),
              }
            : undefined;
        },
        // Files attached only to the client go; files also attached elsewhere (e.g. an invoice) lose the client link.
        erase: (_call, clientId) => {
          const ref = `${clientRef}:${clientId}`;
          const ids = db
            .select()
            .from(filesLink)
            .where(eq(filesLink.ref, ref))
            .all()
            .map((l) => l.fileId);
          db.delete(filesLink).where(eq(filesLink.ref, ref)).run();
          let removed = 0;
          for (const r of ids.length ? db.select().from(filesFile).where(inArray(filesFile.id, ids)).all() : []) {
            if (linksOf([r.id]).length) continue;
            db.delete(filesFile).where(eq(filesFile.id, r.id)).run();
            collect(r.orgId, r.sha256);
            removed++;
          }
          return { removed, kept: ids.length > removed ? [{ count: ids.length - removed, why: "also attached to other records" }] : [] };
        },
      });
      ctx.privacy.handle("user", {
        export: (_call, userId) => {
          const n = db.select({ id: filesFile.id }).from(filesFile).where(eq(filesFile.uploadedBy, userId)).all().length;
          return n ? { filesUploaded: n } : undefined;
        },
        erase: (_call, userId) => ({ anonymized: db.update(filesFile).set({ uploadedBy: null }).where(eq(filesFile.uploadedBy, userId)).run().changes }),
      });

      ctx.routes(async (app) => {
        app.get<{ Params: { id: string } }>("/download/:id", async (request, reply) => {
          const call = ctx.requireCaller(request, reply);
          if (!call) return;
          try {
            const row = await fileFor(call, Number(request.params.id));
            const path = pathOf(row.orgId, row.sha256);
            if (!existsSync(path)) throw new OperationError(404, "the file's contents are missing");
            reply
              .header("content-type", row.mimeType)
              .header("content-length", statSync(path).size)
              .header("content-disposition", `attachment; filename*=UTF-8''${encodeURIComponent(row.name)}`)
              .header("x-content-type-options", "nosniff")
              .header("cache-control", "private, no-store");
            return reply.send(createReadStream(path));
          } catch (error) {
            if (error instanceof OperationError) return reply.code(error.status).send({ error: error.message });
            throw error;
          }
        });
        // Uploads stream to disk as they arrive (hashed on the way), so a large file never sits in memory or in base64.
        await app.register(async (raw) => {
          raw.removeAllContentTypeParsers();
          raw.addContentTypeParser("*", (_request, payload, done) => done(null, payload));
          raw.post<{ Querystring: { ref?: string; name?: string } }>("/upload", async (request, reply) => {
            const call = ctx.requireCaller(request, reply);
            if (!call) return;
            const body = request.body as Readable | undefined;
            try {
              const ref = refSchema.safeParse(request.query.ref);
              const name = (request.query.name ?? "").trim().slice(0, 200);
              if (!ref.success || !name || !body) throw new OperationError(400, "upload needs ?ref=&name= and the file as the body");
              const type = await accepted(call, ref.data, String(request.headers["content-type"] ?? ""));
              if (Number(request.headers["content-length"] ?? 0) > maxBytes) throw tooLarge();
              const part = partPath(orgOf(call));
              const { size, sha } = await receive(body, part);
              return toDto(await store(call, { ref: ref.data, name, type, part, size, sha }));
            } catch (error) {
              // Refused before reading: drain the body so the connection can answer.
              body?.resume();
              if (error instanceof OperationError) return reply.code(error.status).send({ error: error.message });
              throw error;
            }
          });
        });
      });

      return {
        queries: {
          list: async (call, { ref, includeArchived }) => {
            await requireRef(call, ref, "read");
            const ids = db
              .select()
              .from(filesLink)
              .where(eq(filesLink.ref, ref))
              .all()
              .map((l) => l.fileId);
            if (!ids.length) return [];
            const rows = db
              .select()
              .from(filesFile)
              .where(and(inArray(filesFile.id, ids), eq(filesFile.orgId, orgOf(call))))
              .all()
              .filter((r) => includeArchived || !r.archived);
            const links = linksOf(rows.map((r) => r.id));
            return rows.sort((a, b) => b.createdAt - a.createdAt).map((r) => toDto(r, links));
          },
          get: async (call, { id }) => toDto(await fileFor(call, id)),
          content: async (call, { id }) => {
            const row = await fileFor(call, id);
            return { name: row.name, mimeType: row.mimeType, base64: readFileSync(pathOf(row.orgId, row.sha256)).toString("base64") };
          },
          automation: automation.catalog,
          lookup: records.lookup,
          portal: (call, { subject, language }) => {
            const cs = language === "cs";
            return sharedFiles(call, subject).map((r) => ({
              id: String(r.id),
              section: "files",
              sectionLabel: cs ? "Soubory" : "Files",
              title: r.name,
              date: iso(r.createdAt),
              file: { name: r.name, mimeType: r.mimeType, size: r.size },
            }));
          },
          portalFile: (call, { subject, id }) => {
            const row = sharedFiles(call, subject).find((r) => String(r.id) === id);
            if (!row) throw new OperationError(404, "no such file");
            return { name: row.name, mimeType: row.mimeType, base64: readFileSync(pathOf(row.orgId, row.sha256)).toString("base64") };
          },
          context: async (call, { refs = [], language }) => {
            const cs = language === "cs";
            const items = [];
            for (const ref of new Set(refs)) {
              if (!(await mayAccess(call, ref, "read"))) continue;
              const ids = db
                .select()
                .from(filesLink)
                .where(eq(filesLink.ref, ref))
                .all()
                .map((l) => l.fileId);
              const rows = ids.length
                ? db
                    .select()
                    .from(filesFile)
                    .where(and(inArray(filesFile.id, ids), eq(filesFile.orgId, orgOf(call)), eq(filesFile.archived, false)))
                    .all()
                    .sort((a, b) => b.createdAt - a.createdAt)
                : [];
              if (!rows.length) continue;
              items.push({
                ref,
                title: cs ? "Soubory" : "Files",
                facts: { [cs ? "počet" : "count"]: rows.length },
                text: rows
                  .slice(0, 20)
                  .map((r) => `- ${r.name} (${r.mimeType}, ${sizeText(r.size)}, ${iso(r.createdAt).slice(0, 10)})`)
                  .join("\n"),
                link: null,
              });
            }
            return items;
          },
          usage: (call) => {
            const orgId = orgOf(call);
            return { bytes: bytesUsed(orgId), files: db.select({ id: filesFile.id }).from(filesFile).where(eq(filesFile.orgId, orgId)).all().length, quota };
          },
        },
        commands: {
          upload: async (call, { ref, name, mimeType, base64 }) => {
            const type = await accepted(call, ref, mimeType);
            const data = Buffer.from(base64, "base64");
            if (data.length > maxBytes) throw tooLarge();
            const orgId = orgOf(call);
            const sha = createHash("sha256").update(data).digest("hex");
            const part = partPath(orgId);
            mkdirSync(join(part, ".."), { recursive: true });
            writeFileSync(part, data);
            return toDto(await store(call, { ref, name, type, part, size: data.length, sha }));
          },
          link: async (call, { id, ref }) => toDto(await linkFile(call, id, ref)),
          automate: automation.automate,
          unlink: async (call, { id, ref }) => {
            const row = await fileFor(call, id);
            await requireRef(call, ref, "write");
            db.delete(filesLink)
              .where(and(eq(filesLink.fileId, id), eq(filesLink.ref, ref)))
              .run();
            await changed(call, ref);
            return toDto(row);
          },
          setShared: async (call, { id, ref, shared }) => {
            await requireRef(call, ref, "write");
            const row = await fileFor(call, id);
            const done = db
              .update(filesLink)
              .set({ shared })
              .where(and(eq(filesLink.fileId, id), eq(filesLink.ref, ref)))
              .run().changes;
            if (!done) throw new OperationError(404, "the file isn't attached to that record");
            await changed(call, ref);
            return toDto(row);
          },
          setArchived: async (call, { id, archived }) => {
            const row = await fileFor(call, id);
            if (row.uploadedBy !== call.userId && !(await ctx.can(call, "files:manageAll")))
              throw new OperationError(403, "only the uploader can archive this file");
            const updated = db.update(filesFile).set({ archived }).where(eq(filesFile.id, id)).returning().get();
            for (const l of linksOf([id])) await changed(call, l.ref);
            return toDto(updated);
          },
        },
      };
    },
  });
}
