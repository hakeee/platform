import { OperationError } from "@hakeee/module-host";
import { defineServerModule, type Caller } from "@hakeee/module-host/server";
import { defaultOrgOf as orgOf, json, parseRef } from "@hakeee/module-kit";
import { defineAutomation, say, type FieldSpec, type Label } from "@hakeee/module-kit/automation";
import { checkAnswers } from "@hakeee/module-kit/forms";
import { defineRecords, matchesQuery } from "@hakeee/module-kit/records";
import { and, eq, inArray } from "drizzle-orm";
import { fileURLToPath } from "node:url";
import { orgsContract, type AttributeField, type Division, type Member, type Org } from "./contract.js";
import * as schema from "./schema.js";

const { orgsOrg, orgsDivision, orgsMember, orgsMemberDivision } = schema;

const activeOn = (m: Pick<Member, "activeFrom" | "activeTo">, date: string) => (!m.activeFrom || m.activeFrom <= date) && (!m.activeTo || m.activeTo >= date);

/** A field the app keeps on each membership (a contract type, a cost centre), edited on the org page and checked on save. */
export interface MemberAttribute {
  /** The key in `attributes`: lowercase letters, digits and `_`. */
  key: string;
  label: Label;
  kind: AttributeField["kind"];
  /** The org page asks for it whenever a membership's attributes are saved. */
  required?: boolean;
  /** For `choice`: the values, stored and shown as they are. */
  choices?: readonly string[];
  help?: Label;
}

export interface OrgsOptions {
  now?: () => number;
  /** The membership attributes the app declares; others it sets itself are kept as given. */
  attributes?: readonly MemberAttribute[];
}

export function createOrgsServer(options: OrgsOptions = {}) {
  const now = options.now ?? Date.now;
  const specs = options.attributes ?? [];
  for (const a of specs) if (a.kind === "choice" && !a.choices?.length) throw new Error(`orgs: the attribute "${a.key}" needs choices`);
  /** The declared attributes as form fields in `language`. */
  const attributeFields = (language: string): AttributeField[] =>
    specs.map((a) => ({
      key: a.key,
      label: say(a.label, language),
      kind: a.kind,
      ...(a.required ? { required: true } : {}),
      ...(a.choices ? { choices: [...a.choices] } : {}),
      ...(a.help ? { help: say(a.help, language) } : {}),
    }));
  /** Declared attributes checked against their kind (400 naming those that aren't right); the others kept as given. */
  const checkAttributes = (given: Member["attributes"]): Member["attributes"] => {
    if (!specs.length) return given;
    const { answers, problems } = checkAnswers(attributeFields("en"), given);
    if (problems.length) throw new OperationError(400, `attributes not filled in right: ${problems.map((p) => p.key).join(", ")}`);
    const declared = new Set(specs.map((a) => a.key));
    return { ...Object.fromEntries(Object.entries(given).filter(([k]) => !declared.has(k))), ...(answers as Member["attributes"]) };
  };
  const attributeKinds = { number: "number", yesNo: "boolean", choice: "choice", date: "date" } as const;
  /** Rules may test the declared attributes of who joined or left. */
  const attributeTriggerFields: FieldSpec<Caller>[] = specs.map((a) => ({
    path: `attributes.${a.key}`,
    label: a.label,
    ...(a.kind in attributeKinds ? { kind: attributeKinds[a.kind as keyof typeof attributeKinds] } : {}),
    ...(a.choices ? { choices: a.choices.map((c) => ({ value: c, label: c })) } : {}),
  }));
  return defineServerModule({
    contract: orgsContract,
    schema,
    globalTables: ["orgs_org"],
    migrationsFolder: fileURLToPath(new URL("../migrations", import.meta.url)),
    implement: (ctx) => {
      const { db } = ctx;

      const divisionsOf = (orgIds: number[]): Division[] =>
        orgIds.length
          ? db
              .select()
              .from(orgsDivision)
              .where(inArray(orgsDivision.orgId, orgIds))
              .all()
              .map((d) => ({ id: d.id, orgId: d.orgId, name: json(d.name, {}), color: d.color, sort: d.sort, archived: d.archived }))
              .sort((a, b) => a.sort - b.sort || a.id - b.id)
          : [];
      const orgsByIds = (ids: number[]): Org[] => {
        if (!ids.length) return [];
        const divisions = divisionsOf(ids);
        return db
          .select()
          .from(orgsOrg)
          .where(inArray(orgsOrg.id, ids))
          .all()
          .map((o) => {
            const own = divisions.filter((d) => d.orgId === o.id);
            return {
              id: o.id,
              slug: o.slug,
              name: o.name,
              kind: o.kind,
              settings: json(o.settings, {}),
              archived: o.archived,
              divisions: own,
              showDivisions: own.filter((d) => !d.archived).length > 1,
            };
          });
      };
      const orgOrThrow = (id: number) => {
        const org = orgsByIds([id])[0];
        if (!org) throw new OperationError(404, "no such org");
        return org;
      };
      const membersWhere = (where: ReturnType<typeof eq>): Member[] => {
        const rows = db.select().from(orgsMember).where(where).all();
        const links = rows.length
          ? db
              .select()
              .from(orgsMemberDivision)
              .where(
                inArray(
                  orgsMemberDivision.memberId,
                  rows.map((r) => r.id),
                ),
              )
              .all()
          : [];
        return rows.map((r) => ({
          id: r.id,
          orgId: r.orgId,
          userId: r.userId,
          attributes: json(r.attributes, {}),
          divisionIds: links
            .filter((l) => l.memberId === r.id)
            .map((l) => l.divisionId)
            .sort((a, b) => a - b),
          activeFrom: r.activeFrom,
          activeTo: r.activeTo,
        }));
      };
      const memberOf = (orgId: number, userId: number) => membersWhere(and(eq(orgsMember.orgId, orgId), eq(orgsMember.userId, userId))!)[0] ?? null;
      /** Whether the caller manages this org: asked with their roles there, not in the org they're in now (admins of one aren't of the others). */
      const manages = (call: Caller, orgId: number) => ctx.can({ ...call, orgId }, "orgs:manageAll");
      /** Members read their org; managers read the orgs they manage. */
      const mayRead = async (call: Caller, orgId: number) => {
        if (!memberOf(orgId, call.userId) && !(await manages(call, orgId))) throw new OperationError(404, "no such org");
      };
      const requireManage = async (call: Caller, orgId: number) => {
        await mayRead(call, orgId);
        if (!(await manages(call, orgId))) throw new OperationError(403, "changing an organization needs orgs:manageAll in it");
      };
      const changed = (call: Caller, orgId: number) => ctx.emit(call, "changed", { orgId });
      const facts = (call: Caller, m: Member) => ({
        orgId: m.orgId,
        userId: m.userId,
        divisionIds: m.divisionIds,
        activeFrom: m.activeFrom,
        activeTo: m.activeTo,
        attributes: m.attributes,
        by: call.userId,
        at: now(),
      });
      const L = (en: string, cs: string): Label => ({ en, cs });
      const MEMBER_FIELDS = [
        { path: "userId", label: L("The person", "Osoba"), kind: "person" as const },
        { path: "divisionIds", label: L("Divisions", "Divize") },
        { path: "activeFrom", label: L("Active from", "Platí od"), kind: "date" as const },
        { path: "activeTo", label: L("Active until", "Platí do"), kind: "date" as const },
        { path: "by", label: L("Changed by", "Změnil(a)"), kind: "person" as const },
        ...attributeTriggerFields,
      ];
      const automation = defineAutomation<Caller>({
        contract: orgsContract,
        triggers: {
          memberAdded: { label: L("Someone joins the organization", "Někdo se stane členem organizace"), fields: MEMBER_FIELDS, idFrom: ["userId", "at"] },
          memberRemoved: {
            label: L("Someone leaves the organization", "Někdo přestane být členem organizace"),
            fields: MEMBER_FIELDS,
            idFrom: ["userId", "at"],
          },
        },
      });

      ctx.privacy.handle("user", {
        export: (_call, userId) => {
          const m = membersWhere(eq(orgsMember.userId, userId));
          return m.length ? { memberships: m.map((x) => ({ org: orgsByIds([x.orgId])[0]?.name, ...x })) } : undefined;
        },
        erase: (_call, userId) => ({ removed: db.delete(orgsMember).where(eq(orgsMember.userId, userId)).run().changes }),
      });

      /** The orgs the caller belongs to or manages. */
      const visibleOrgs = async (call: Caller) => {
        const ids = new Set(membersWhere(eq(orgsMember.userId, call.userId)).map((m) => m.orgId));
        for (const { id } of db.select({ id: orgsOrg.id }).from(orgsOrg).all()) if (!ids.has(id) && (await manages(call, id))) ids.add(id);
        return orgsByIds([...ids]);
      };
      const records = defineRecords<Caller>({
        org: {
          label: { en: "Organization", cs: "Organizace" },
          search: async (call, query, limit) =>
            (await visibleOrgs(call))
              .filter((o) => !o.archived && matchesQuery(o.name, query))
              .sort((a, b) => a.name.localeCompare(b.name))
              .slice(0, limit)
              .map((o) => ({ id: o.id, label: o.name })),
          get: async (call, ids) => (await visibleOrgs(call)).filter((o) => ids.includes(String(o.id))).map((o) => ({ id: o.id, label: o.name })),
        },
      });

      return {
        queries: {
          lookup: records.lookup,
          mine: async (call, { includeArchived }) => {
            const memberships = membersWhere(eq(orgsMember.userId, call.userId));
            return (await visibleOrgs(call))
              .filter((o) => includeArchived || !o.archived)
              .sort((a, b) => a.name.localeCompare(b.name))
              .map((org) => ({ org, membership: memberships.find((m) => m.orgId === org.id) ?? null }));
          },
          get: async (call, { orgId }) => {
            await mayRead(call, orgId);
            return orgOrThrow(orgId);
          },
          members: async (call, { orgId, divisionId, activeOn: date }) => {
            await mayRead(call, orgId);
            return membersWhere(eq(orgsMember.orgId, orgId)).filter(
              (m) => (divisionId === undefined || m.divisionIds.length === 0 || m.divisionIds.includes(divisionId)) && (!date || activeOn(m, date)),
            );
          },
          automation: automation.catalog,
          context: async (call, { refs = [], language }) => {
            const cs = language === "cs";
            const items = [];
            for (const ref of new Set(refs)) {
              const r = parseRef(ref);
              if (!r || !/^\d+$/.test(r.id)) continue;
              if (r.type === "user") {
                const orgId = orgOf(call);
                if (!memberOf(orgId, call.userId) && !(await manages(call, orgId))) continue;
                const m = memberOf(orgId, Number(r.id));
                if (!m) continue;
                const org = orgOrThrow(orgId);
                const divisions = m.divisionIds.map((d) => org.divisions.find((x) => x.id === d)).filter((d) => !!d);
                items.push({
                  ref,
                  title: cs ? `Člen ${org.name}` : `Member of ${org.name}`,
                  facts: {
                    [cs ? "divize" : "divisions"]: divisions.map((d) => d.name[language] ?? Object.values(d.name)[0] ?? "").join(", ") || null,
                    [cs ? "od" : "from"]: m.activeFrom,
                    [cs ? "do" : "until"]: m.activeTo,
                    ...Object.fromEntries(
                      Object.entries(m.attributes).map(([k, v]) => {
                        const spec = specs.find((a) => a.key === k);
                        return [spec ? say(spec.label, language) : k, typeof v === "boolean" ? (v ? (cs ? "ano" : "yes") : cs ? "ne" : "no") : v];
                      }),
                    ),
                  },
                  text: "",
                  link: null,
                });
              } else if (r.type === "org") {
                const orgId = Number(r.id);
                if (!memberOf(orgId, call.userId) && !(await manages(call, orgId))) continue;
                const org = orgsByIds([orgId])[0];
                if (!org) continue;
                items.push({
                  ref,
                  title: org.name,
                  facts: {
                    [cs ? "druh" : "kind"]: org.kind,
                    [cs ? "členů" : "members"]: membersWhere(eq(orgsMember.orgId, orgId)).length,
                    [cs ? "divize" : "divisions"]: org.divisions.map((d) => d.name[language] ?? Object.values(d.name)[0] ?? "").join(", ") || null,
                  },
                  text: "",
                  link: { module: "orgs", page: "detail", params: { orgId } },
                });
              }
            }
            return items;
          },
          attributeFields: (_call, { language }) => attributeFields(language),
          membership: (_call, { orgId, userId, activeOn: date }) => {
            const m = memberOf(orgId, userId);
            return m && (!date || activeOn(m, date)) ? m : null;
          },
        },
        commands: {
          create: async (call, { slug, name, kind, settings }) => {
            if (!(await ctx.can(call, "orgs:manageAll"))) throw new OperationError(403, "adding an organization needs orgs:manageAll");
            if (db.select().from(orgsOrg).where(eq(orgsOrg.slug, slug)).get()) throw new OperationError(409, "that address is taken");
            const row = db
              .insert(orgsOrg)
              .values({ slug, name, kind: kind ?? "org", settings: JSON.stringify(settings ?? {}), createdAt: now() })
              .returning()
              .get();
            await changed(call, row.id);
            return orgOrThrow(row.id);
          },
          update: async (call, { orgId, slug, name, kind, settings, archived }) => {
            await requireManage(call, orgId);
            orgOrThrow(orgId);
            if (
              slug &&
              db
                .select()
                .from(orgsOrg)
                .where(eq(orgsOrg.slug, slug))
                .all()
                .some((o) => o.id !== orgId)
            )
              throw new OperationError(409, "that address is taken");
            db.update(orgsOrg)
              .set({
                ...(slug ? { slug } : {}),
                ...(name ? { name } : {}),
                ...(kind ? { kind } : {}),
                ...(settings ? { settings: JSON.stringify(settings) } : {}),
                ...(archived === undefined ? {} : { archived }),
              })
              .where(eq(orgsOrg.id, orgId))
              .run();
            await changed(call, orgId);
            return orgOrThrow(orgId);
          },
          saveDivision: async (call, { orgId, id, name, color, sort, archived }) => {
            await requireManage(call, orgId);
            orgOrThrow(orgId);
            const values = {
              name: JSON.stringify(name),
              ...(color === undefined ? {} : { color }),
              ...(sort === undefined ? {} : { sort }),
              ...(archived === undefined ? {} : { archived }),
            };
            let divisionId = id;
            if (id === undefined)
              divisionId = db
                .insert(orgsDivision)
                .values({ orgId, ...values })
                .returning()
                .get().id;
            else if (
              !db
                .update(orgsDivision)
                .set(values)
                .where(and(eq(orgsDivision.id, id), eq(orgsDivision.orgId, orgId)))
                .run().changes
            )
              throw new OperationError(404, "no such division");
            await changed(call, orgId);
            return divisionsOf([orgId]).find((d) => d.id === divisionId)!;
          },
          saveMember: async (call, { orgId, userId, attributes, divisionIds, activeFrom, activeTo }) => {
            await requireManage(call, orgId);
            const org = orgOrThrow(orgId);
            if (divisionIds?.some((d) => !org.divisions.some((x) => x.id === d))) throw new OperationError(400, "a division of another org");
            if (activeFrom && activeTo && activeTo < activeFrom) throw new OperationError(400, "the membership ends before it starts");
            const existing = memberOf(orgId, userId);
            const values = {
              ...(attributes ? { attributes: JSON.stringify(checkAttributes(attributes)) } : {}),
              ...(activeFrom === undefined ? {} : { activeFrom }),
              ...(activeTo === undefined ? {} : { activeTo }),
            };
            const memberId = existing
              ? existing.id
              : db
                  .insert(orgsMember)
                  .values({ orgId, userId, createdAt: now(), ...values })
                  .returning()
                  .get().id;
            if (existing && Object.keys(values).length) db.update(orgsMember).set(values).where(eq(orgsMember.id, memberId)).run();
            if (divisionIds) {
              db.delete(orgsMemberDivision).where(eq(orgsMemberDivision.memberId, memberId)).run();
              for (const divisionId of new Set(divisionIds)) db.insert(orgsMemberDivision).values({ memberId, orgId, divisionId }).run();
            }
            await changed(call, orgId);
            const saved = memberOf(orgId, userId)!;
            if (!existing) await ctx.emit(call, "memberAdded", facts(call, saved));
            return saved;
          },
          removeMember: async (call, { orgId, userId }) => {
            await requireManage(call, orgId);
            const before = memberOf(orgId, userId);
            const removed =
              db
                .delete(orgsMember)
                .where(and(eq(orgsMember.orgId, orgId), eq(orgsMember.userId, userId)))
                .run().changes > 0;
            if (removed) await changed(call, orgId);
            if (removed && before) await ctx.emit(call, "memberRemoved", facts(call, before));
            return { removed };
          },
        },
      };
    },
  });
}

export const orgsServer = createOrgsServer();
