import { OperationError } from "@hakeee/module-host";
import { defineServerModule, type Caller } from "@hakeee/module-host/server";
import { json } from "@hakeee/module-kit";
import { and, eq, inArray } from "drizzle-orm";
import { fileURLToPath } from "node:url";
import { orgsContract, type Division, type Member, type Org } from "./contract.js";
import * as schema from "./schema.js";

const { orgsOrg, orgsDivision, orgsMember, orgsMemberDivision } = schema;

const activeOn = (m: Pick<Member, "activeFrom" | "activeTo">, date: string) => (!m.activeFrom || m.activeFrom <= date) && (!m.activeTo || m.activeTo >= date);

export function createOrgsServer(options: { now?: () => number } = {}) {
  const now = options.now ?? Date.now;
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
      const manager = (call: Caller) => ctx.can(call, "orgs:manageAll");
      /** Members read their org; managers read every org. */
      const mayRead = async (call: Caller, orgId: number) => {
        if (!memberOf(orgId, call.userId) && !(await manager(call))) throw new OperationError(404, "no such org");
      };
      const changed = (call: Caller, orgId: number) => ctx.emit(call, "changed", { orgId });

      ctx.privacy.handle("user", {
        export: (_call, userId) => {
          const m = membersWhere(eq(orgsMember.userId, userId));
          return m.length ? { memberships: m.map((x) => ({ org: orgsByIds([x.orgId])[0]?.name, ...x })) } : undefined;
        },
        erase: (_call, userId) => ({ removed: db.delete(orgsMember).where(eq(orgsMember.userId, userId)).run().changes }),
      });

      return {
        queries: {
          mine: async (call, { includeArchived }) => {
            const memberships = membersWhere(eq(orgsMember.userId, call.userId));
            const ids = (await manager(call))
              ? db
                  .select({ id: orgsOrg.id })
                  .from(orgsOrg)
                  .all()
                  .map((o) => o.id)
              : memberships.map((m) => m.orgId);
            return orgsByIds(ids)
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
          membership: (_call, { orgId, userId, activeOn: date }) => {
            const m = memberOf(orgId, userId);
            return m && (!date || activeOn(m, date)) ? m : null;
          },
        },
        commands: {
          create: async (call, { slug, name, kind, settings }) => {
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
            const org = orgOrThrow(orgId);
            if (divisionIds?.some((d) => !org.divisions.some((x) => x.id === d))) throw new OperationError(400, "a division of another org");
            if (activeFrom && activeTo && activeTo < activeFrom) throw new OperationError(400, "the membership ends before it starts");
            const existing = memberOf(orgId, userId);
            const values = {
              ...(attributes ? { attributes: JSON.stringify(attributes) } : {}),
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
            return memberOf(orgId, userId)!;
          },
          removeMember: async (call, { orgId, userId }) => {
            const removed =
              db
                .delete(orgsMember)
                .where(and(eq(orgsMember.orgId, orgId), eq(orgsMember.userId, userId)))
                .run().changes > 0;
            if (removed) await changed(call, orgId);
            return { removed };
          },
        },
      };
    },
  });
}

export const orgsServer = createOrgsServer();
