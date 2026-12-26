import { OperationError, type Client } from "@hakeee/module-host";
import { defineServerModule, type Caller } from "@hakeee/module-host/server";
import { iso, isoOrNull, json, resolveOptions, type ModuleOptions } from "@hakeee/module-kit";
import { defineAutomation, type Label } from "@hakeee/module-kit/automation";
import { and, desc, eq, inArray, isNotNull, isNull, lt, lte, or, type SQL } from "drizzle-orm";
import { fileURLToPath } from "node:url";
import { messagingContract, type Message, type MessageTemplate } from "./contract.js";
import * as schema from "./schema.js";
import { maskSecrets, renderMessage, templateProblem } from "./templates.js";

const { messagingMessage, messagingTemplate, messagingAttachment } = schema;
type Row = typeof messagingMessage.$inferSelect;

export interface TemplateDef {
  readonly label: string;
  readonly placeholders: readonly string[];
  /** Placeholders that carry a secret (an invite link): text only, masked when shown, wiped once sent. */
  readonly secret?: readonly string[];
  /** The built-in subject and body per language. */
  readonly defaults: Readonly<Record<string, { readonly subject: string; readonly body: string }>>;
}

export interface OutgoingEmail {
  from: string;
  replyTo: string | null;
  to: string;
  toName: string | null;
  subject: string;
  text: string;
  attachments: { filename: string; contentType: string; data: Buffer }[];
}

/** Delivers one email or throws. `smtpTransport` (`./smtp`) is the usual one. */
export interface Transport {
  send(email: OutgoingEmail): Promise<void>;
}

export interface MessagingOptions extends ModuleOptions {
  templates: Readonly<Record<string, TemplateDef>>;
  languages: readonly string[];
  /** Null = no mail server: messages are held until one is configured. */
  transport: Transport | null;
  /** The sender per org (one domain per org, or the same for all), and vars every template gets (e.g. `business`). */
  senderOf: (orgId: number) => { from: string; replyTo?: string; vars?: Readonly<Record<string, string>> };
  /** Send in the background (a timer and after each send). Off in tests: call `deliver`. Default on. */
  autoSend?: boolean;
  /**
   * Another process on this database sends (the app runs twice, e.g. a pilot release beside the normal one): this one only
   * queues, also on `retry` and `deliver`, so nothing goes out twice.
   */
  sendElsewhere?: boolean;
  /** Sent emails not tied to a person are deleted after this many days. Default 90. */
  unlinkedRetentionDays?: number;
  /** Privacy: which subject type is the client (`client:<id>`). Default `client`. */
  clientSubject?: string;
}

const L = (en: string, cs: string): Label => ({ en, cs });
/** `name = value` lines (a rule's template vars) as a record. */
export function parseVars(text: unknown): Record<string, string> {
  if (text && typeof text === "object" && !Array.isArray(text)) return Object.fromEntries(Object.entries(text).map(([k, v]) => [k, String(v)]));
  const out: Record<string, string> = {};
  for (const line of String(text ?? "").split("\n")) {
    const i = line.indexOf("=");
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}

/** Retries after 1, 5, 30 minutes, 2 and 12 hours; then it stays failed. */
const BACKOFF_MS = [60_000, 300_000, 1_800_000, 7_200_000, 43_200_000];

/** A refused connection to a host with several addresses is an AggregateError with an empty message. */
function errorText(error: unknown): string {
  const e = error as { message?: string; code?: string; errors?: { message?: string; code?: string }[] };
  const inner = (e.errors ?? []).map((x) => x.message || x.code).filter(Boolean);
  return e.message || [e.code, ...inner].filter(Boolean).join(": ") || String(error);
}

export function createMessagingServer(options: MessagingOptions) {
  const { orgOf, now } = resolveOptions(options);
  const retentionMs = (options.unlinkedRetentionDays ?? 90) * 86_400_000;
  const clientSubject = options.clientSubject ?? "client";

  return defineServerModule({
    contract: messagingContract,
    schema,
    migrationsFolder: fileURLToPath(new URL("../migrations", import.meta.url)),
    implement: (ctx) => {
      const { db } = ctx;
      const secretsOf = (r: Pick<Row, "secrets">) => json<string[]>(r.secrets, []);
      const attachmentNames = (ids: number[]) => {
        const out = new Map<number, string[]>();
        if (ids.length)
          for (const a of db
            .select({ messageId: messagingAttachment.messageId, filename: messagingAttachment.filename })
            .from(messagingAttachment)
            .where(inArray(messagingAttachment.messageId, ids))
            .all())
            out.set(a.messageId, [...(out.get(a.messageId) ?? []), a.filename]);
        return out;
      };
      const toDto = (r: Row, names: string[] = []): Message => ({
        id: r.id,
        to: r.to,
        toName: r.toName,
        subject: maskSecrets(r.subject, secretsOf(r)),
        text: maskSecrets(r.text, secretsOf(r)),
        language: r.language,
        template: r.template,
        ref: r.ref,
        about: r.subjectRef,
        status: r.status,
        attempts: r.attempts,
        error: r.error,
        createdBy: r.createdBy,
        createdAt: iso(r.createdAt),
        sentAt: isoOrNull(r.sentAt),
        attachments: names,
      });
      const def = (key: string) => {
        const d = options.templates[key];
        if (!d) throw new OperationError(400, `unknown template "${key}"`);
        return d;
      };
      const checkLanguage = (language: string) => {
        if (!options.languages.includes(language)) throw new OperationError(400, `unknown language "${language}"`);
      };
      const templateOf = (orgId: number, key: string, language: string): MessageTemplate => {
        const d = def(key);
        const row = db
          .select()
          .from(messagingTemplate)
          .where(and(eq(messagingTemplate.orgId, orgId), eq(messagingTemplate.key, key), eq(messagingTemplate.language, language)))
          .get();
        const builtIn = d.defaults[language] ?? d.defaults[options.languages[0]!] ?? Object.values(d.defaults)[0] ?? { subject: key, body: "" };
        return {
          key,
          label: d.label,
          language,
          subject: row?.subject ?? builtIn.subject,
          body: row?.body ?? builtIn.body,
          placeholders: [...d.placeholders],
          custom: !!row,
        };
      };
      const removeMessages = (where: SQL) => {
        const ids = db
          .select({ id: messagingMessage.id })
          .from(messagingMessage)
          .where(where)
          .all()
          .map((r) => r.id);
        if (!ids.length) return 0;
        db.delete(messagingAttachment).where(inArray(messagingAttachment.messageId, ids)).run();
        return db.delete(messagingMessage).where(inArray(messagingMessage.id, ids)).run().changes;
      };
      const changed = (call: Caller) => ctx.emit(call, "changed", {});
      const manager = (call: Caller) => ctx.can(call, "messaging:manage");
      const requireManage = async (call: Caller) => {
        if (!(await manager(call))) throw new OperationError(403, "wording emails needs messaging:manage");
      };
      /**
       * Emails the caller may see: all with `manage`, else the ones they caused. `named`: they ask by person, record or id, so those
       * about somebody count too; account emails and notifications to others (about nobody) never do.
       */
      const visible = async (call: Caller, named: boolean) => {
        if (await manager(call)) return undefined;
        const own = eq(messagingMessage.createdBy, call.userId);
        return named ? or(own, isNotNull(messagingMessage.subjectRef)) : own;
      };
      const facts = (r: Row) => ({
        orgId: r.orgId,
        messageId: r.id,
        to: r.to,
        subject: maskSecrets(r.subject, secretsOf(r)),
        template: r.template,
        ref: r.ref,
        about: r.subjectRef,
        attempts: r.attempts,
      });
      /** Delivery runs in the background: its events come from the org, as whoever queued the email. */
      const systemCall = (r: Row): Caller => ({ userId: r.createdBy ?? 0, sessionId: "messaging", orgId: r.orgId });

      let sending: Promise<{ sent: number; failed: number }> | null = null;
      /** Sends what's due, one at a time. Overlapping calls share one run. */
      const pump = () => {
        if (!options.transport || options.sendElsewhere) return Promise.resolve({ sent: 0, failed: 0 });
        // Cleared in .finally (not inside the run): a run with nothing to send finishes synchronously.
        sending ??= (async () => {
          const result = { sent: 0, failed: 0 };
          {
            for (;;) {
              const t = now();
              const next = db
                .select()
                .from(messagingMessage)
                .where(or(eq(messagingMessage.status, "queued"), and(eq(messagingMessage.status, "failed"), lte(messagingMessage.nextAttemptAt, t))))
                .orderBy(messagingMessage.id)
                .get();
              if (!next) break;
              const attempts = next.attempts + 1;
              const files = db.select().from(messagingAttachment).where(eq(messagingAttachment.messageId, next.id)).all();
              try {
                await options.transport!.send({
                  from: next.fromAddress ?? options.senderOf(next.orgId).from,
                  replyTo: next.replyTo,
                  to: next.to,
                  toName: next.toName,
                  subject: next.subject,
                  text: next.text,
                  attachments: files.map((f) => ({ filename: f.filename, contentType: f.contentType, data: f.data })),
                });
                // Delivered: the secrets have done their job and needn't stay in the database.
                const secrets = secretsOf(next);
                db.update(messagingMessage)
                  .set({
                    status: "sent",
                    attempts,
                    sentAt: now(),
                    error: null,
                    nextAttemptAt: null,
                    ...(secrets.length ? { subject: maskSecrets(next.subject, secrets), text: maskSecrets(next.text, secrets), secrets: null } : {}),
                  })
                  .where(eq(messagingMessage.id, next.id))
                  .run();
                result.sent++;
                await ctx.emit(systemCall(next), "sent", facts({ ...next, attempts })).catch(() => undefined);
              } catch (error) {
                const delay = BACKOFF_MS[attempts - 1];
                db.update(messagingMessage)
                  .set({ status: "failed", attempts, error: errorText(error).slice(0, 500), nextAttemptAt: delay === undefined ? null : now() + delay })
                  .where(eq(messagingMessage.id, next.id))
                  .run();
                result.failed++;
                if (delay === undefined)
                  await ctx.emit(systemCall(next), "failed", { ...facts({ ...next, attempts }), error: errorText(error).slice(0, 500) }).catch(() => undefined);
              }
            }
            removeMessages(and(isNull(messagingMessage.subjectRef), eq(messagingMessage.status, "sent"), lt(messagingMessage.sentAt, now() - retentionMs))!);
          }
          return result;
        })().finally(() => {
          sending = null;
        });
        return sending;
      };
      if (options.autoSend !== false) {
        setInterval(() => void pump(), 30_000).unref();
        // Whatever was waiting when the server stopped.
        setTimeout(() => void pump(), 2_000).unref();
      }

      const MESSAGE_FIELDS = [
        { path: "to", label: L("To", "Komu") },
        { path: "subject", label: L("Subject", "Předmět") },
        { path: "template", label: L("Template", "Šablona"), choices: Object.entries(options.templates).map(([value, d]) => ({ value, label: d.label })) },
        { path: "about", label: L("Who it's about", "O kom"), kind: "ref" as const },
        { path: "ref", label: L("What it's about", "O čem"), kind: "ref" as const },
      ];
      const automation = defineAutomation<Caller>({
        contract: messagingContract,
        triggers: {
          sent: { label: L("An email is sent", "E-mail odejde"), fields: MESSAGE_FIELDS, idFrom: ["messageId"] },
          failed: {
            label: L("An email can't be sent (gave up)", "E-mail nejde odeslat (vzdáno)"),
            fields: [...MESSAGE_FIELDS, { path: "error", label: L("Error", "Chyba") }],
            idFrom: ["messageId"],
          },
        },
        actions: {
          send: {
            label: L("Send an email from a template", "Poslat e-mail podle šablony"),
            params: [
              {
                key: "template",
                label: L("Template", "Šablona"),
                kind: "choice",
                required: true,
                choices: Object.entries(options.templates).map(([value, d]) => ({ value, label: d.label })),
              },
              { key: "to", label: L("To (email)", "Komu (e-mail)"), kind: "text", required: true },
              { key: "toName", label: L("Their name", "Jméno"), kind: "text" },
              {
                key: "language",
                label: L("Language", "Jazyk"),
                kind: "language",
                help: L(`One of: ${options.languages.join(", ")}`, `Jeden z: ${options.languages.join(", ")}`),
              },
              {
                key: "vars",
                label: L("Template values", "Hodnoty do šablony"),
                kind: "longText",
                help: L("One per line: name = value. Values can use {fields}.", "Na každý řádek jedna: název = hodnota. Hodnoty mohou obsahovat {pole}."),
              },
              { key: "about", label: L("Who it's about", "O kom"), kind: "ref" },
              { key: "ref", label: L("What it's about", "O čem"), kind: "ref" },
            ],
            returns: [{ path: "messageId", label: L("The email", "E-mail"), kind: "number" }],
            run: async (call, p, { language }) => {
              const self = (ctx.use as unknown as (c: typeof messagingContract) => Client<typeof messagingContract>)(messagingContract);
              const to = String(p.to).trim();
              if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) throw new OperationError(400, `"${to}" is not an email address`);
              const lang =
                typeof p.language === "string" && options.languages.includes(p.language)
                  ? p.language
                  : options.languages.includes(language)
                    ? language
                    : options.languages[0]!;
              const { id } = await self.commands.send(call, {
                to,
                template: String(p.template),
                language: lang,
                vars: parseVars(p.vars),
                ...(p.toName ? { toName: String(p.toName) } : {}),
                ...(p.about ? { about: String(p.about) } : {}),
                ...(p.ref ? { ref: String(p.ref) } : {}),
              });
              return { messageId: id };
            },
          },
        },
      });

      ctx.privacy.handle("client", {
        export: (_call, clientId) => {
          const rows = db
            .select()
            .from(messagingMessage)
            .where(eq(messagingMessage.subjectRef, `${clientSubject}:${clientId}`))
            .all();
          return rows.length
            ? {
                emails: rows.map((r) => ({
                  to: r.to,
                  subject: toDto(r).subject,
                  text: toDto(r).text,
                  status: r.status,
                  createdAt: iso(r.createdAt),
                  sentAt: isoOrNull(r.sentAt),
                })),
              }
            : undefined;
        },
        erase: (_call, clientId, { terms }) => {
          const removed = removeMessages(eq(messagingMessage.subjectRef, `${clientSubject}:${clientId}`));
          // Emails never linked to the client may still name them: listed for a person to review.
          const words = terms.map((t) => t.trim().toLowerCase()).filter((t) => t.length > 1);
          const review = words.length
            ? db
                .select()
                .from(messagingMessage)
                .where(isNull(messagingMessage.subjectRef))
                .all()
                .filter((r) => words.some((w) => `${r.toName ?? ""} ${r.text}`.toLowerCase().includes(w)))
                .map((r) => ({ what: `Email to ${r.to} on ${iso(r.createdAt).slice(0, 10)}`, ref: `message:${r.id}`, excerpt: r.subject }))
            : [];
          return { removed, review };
        },
      });
      ctx.privacy.handle("user", {
        export: (_call, userId) => {
          const n = db.select({ id: messagingMessage.id }).from(messagingMessage).where(eq(messagingMessage.createdBy, userId)).all().length;
          return n ? { emailsSentOnTheirAction: n } : undefined;
        },
        erase: (_call, userId) => ({
          anonymized: db.update(messagingMessage).set({ createdBy: null }).where(eq(messagingMessage.createdBy, userId)).run().changes,
        }),
      });

      return {
        queries: {
          status: (call) => ({ configured: options.transport !== null, from: options.senderOf(orgOf(call)).from }),
          messages: async (call, { about, ref, status, limit = 200 }) => {
            const seen = await visible(call, !!(about || ref));
            const rows = db
              .select()
              .from(messagingMessage)
              .where(
                and(
                  eq(messagingMessage.orgId, orgOf(call)),
                  about ? eq(messagingMessage.subjectRef, about) : undefined,
                  ref ? eq(messagingMessage.ref, ref) : undefined,
                  status ? eq(messagingMessage.status, status) : undefined,
                  seen,
                ),
              )
              .orderBy(desc(messagingMessage.id))
              .limit(limit)
              .all();
            const names = attachmentNames(rows.map((r) => r.id));
            return rows.map((r) => toDto(r, names.get(r.id)));
          },
          automation: automation.catalog,
          portal: (call, { subject, email, language }) => {
            // Only what went to the client's own address: an email to the office about them isn't theirs to read.
            if (!email) return [];
            return db
              .select()
              .from(messagingMessage)
              .where(and(eq(messagingMessage.orgId, orgOf(call)), eq(messagingMessage.subjectRef, subject), eq(messagingMessage.status, "sent")))
              .orderBy(desc(messagingMessage.sentAt))
              .limit(50)
              .all()
              .filter((r) => r.to.trim().toLowerCase() === email.trim().toLowerCase())
              .map((r) => ({
                id: String(r.id),
                section: "emails",
                sectionLabel: language === "cs" ? "E-maily od nás" : "Emails from us",
                title: maskSecrets(r.subject, secretsOf(r)),
                body: maskSecrets(r.text, secretsOf(r)),
                date: iso(r.sentAt ?? r.createdAt),
              }));
          },
          context: async (call, { refs = [], language }) => {
            const cs = language === "cs";
            const seen = await visible(call, true);
            return [...new Set(refs)].flatMap((ref) => {
              const rows = db
                .select()
                .from(messagingMessage)
                .where(and(eq(messagingMessage.orgId, orgOf(call)), or(eq(messagingMessage.subjectRef, ref), eq(messagingMessage.ref, ref)), seen))
                .orderBy(desc(messagingMessage.id))
                .limit(10)
                .all();
              if (!rows.length) return [];
              return [
                {
                  ref,
                  title: cs ? "E-maily" : "Emails",
                  facts: { [cs ? "počet" : "count"]: rows.length },
                  text: rows.map((r) => `${iso(r.sentAt ?? r.createdAt).slice(0, 10)} ${r.status}: ${maskSecrets(r.subject, secretsOf(r))}`).join("\n"),
                  link: null,
                },
              ];
            });
          },
          templates: (call) => Object.keys(options.templates).flatMap((key) => options.languages.map((language) => templateOf(orgOf(call), key, language))),
        },
        commands: {
          send: async (call, input) => {
            checkLanguage(input.language);
            const d = def(input.template);
            const orgId = orgOf(call);
            const sender = options.senderOf(orgId);
            const { subject, text, secrets } = renderMessage(templateOf(orgId, input.template, input.language), { ...sender.vars, ...input.vars }, [
              ...(d.secret ?? []),
              ...(input.secretVars ?? []),
            ]);
            const row = db
              .insert(messagingMessage)
              .values({
                orgId,
                to: input.to,
                toName: input.toName ?? null,
                fromAddress: sender.from,
                replyTo: sender.replyTo ?? null,
                subject,
                text,
                language: input.language,
                template: input.template,
                ref: input.ref ?? null,
                subjectRef: input.about ?? null,
                status: options.transport ? "queued" : "held",
                createdBy: call.userId,
                createdAt: now(),
                secrets: secrets.length ? JSON.stringify(secrets) : null,
              })
              .returning()
              .get();
            for (const a of input.attachments ?? [])
              db.insert(messagingAttachment)
                .values({ messageId: row.id, orgId: row.orgId, filename: a.filename, contentType: a.contentType, data: Buffer.from(a.base64, "base64") })
                .run();
            if (options.autoSend !== false) void pump();
            await changed(call);
            return { id: row.id, status: row.status };
          },
          link: async (call, { ref, about }) => {
            const linked = db
              .update(messagingMessage)
              .set({ subjectRef: about })
              .where(and(eq(messagingMessage.orgId, orgOf(call)), eq(messagingMessage.ref, ref), isNull(messagingMessage.subjectRef)))
              .run().changes;
            if (linked) await changed(call);
            return { linked };
          },
          saveTemplate: async (call, { key, language, subject, body }) => {
            await requireManage(call);
            checkLanguage(language);
            const problem = templateProblem(subject, def(key).secret);
            if (problem) throw new OperationError(400, problem);
            const orgId = orgOf(call);
            db.insert(messagingTemplate)
              .values({ orgId, key, language, subject, body, updatedAt: now() })
              .onConflictDoUpdate({
                target: [messagingTemplate.orgId, messagingTemplate.key, messagingTemplate.language],
                set: { subject, body, updatedAt: now() },
              })
              .run();
            await changed(call);
            return templateOf(orgId, key, language);
          },
          resetTemplate: async (call, { key, language }) => {
            await requireManage(call);
            def(key);
            const orgId = orgOf(call);
            db.delete(messagingTemplate)
              .where(and(eq(messagingTemplate.orgId, orgId), eq(messagingTemplate.key, key), eq(messagingTemplate.language, language)))
              .run();
            await changed(call);
            return templateOf(orgId, key, language);
          },
          retry: async (call, { id }) => {
            const row = db
              .select()
              .from(messagingMessage)
              .where(and(eq(messagingMessage.id, id), eq(messagingMessage.orgId, orgOf(call)), await visible(call, true)))
              .get();
            if (!row) throw new OperationError(404, "no such message");
            if (row.status === "sent" || row.status === "queued") throw new OperationError(409, `already ${row.status}`);
            if (!options.transport) throw new OperationError(409, "no mail server is configured");
            db.update(messagingMessage).set({ status: "queued", nextAttemptAt: null }).where(eq(messagingMessage.id, id)).run();
            await pump();
            await changed(call);
            return toDto(db.select().from(messagingMessage).where(eq(messagingMessage.id, id)).get()!, attachmentNames([id]).get(id));
          },
          automate: automation.automate,
          deliver: async (call) => {
            const result = await pump();
            if (result.sent || result.failed) await changed(call);
            return result;
          },
        },
      };
    },
  });
}
