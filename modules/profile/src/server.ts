import { OperationError } from "@hakeee/module-host";
import { defineServerModule } from "@hakeee/module-host/server";
import { eq, inArray } from "drizzle-orm";
import { fileURLToPath } from "node:url";
import { profileContract, type Profile } from "./contract.js";
import * as schema from "./schema.js";

const { profilePerson } = schema;

export interface ProfileOptions {
  /** The app's languages, its default first (`["en", "cs"]`). */
  languages: readonly [string, ...string[]];
  now?: () => number;
}

export function createProfileServer(options: ProfileOptions) {
  const languages = [...options.languages];
  const now = options.now ?? Date.now;
  return defineServerModule({
    contract: profileContract,
    schema,
    globalTables: ["profile_person"],
    migrationsFolder: fileURLToPath(new URL("../migrations", import.meta.url)),
    implement: (ctx) => {
      const { db } = ctx;
      const rowOf = (userId: number) => db.select().from(profilePerson).where(eq(profilePerson.userId, userId)).get();
      // A language the app has since dropped counts as not chosen.
      const chosen = (language: string | null | undefined) => (language && languages.includes(language) ? language : null);
      const profileOf = (userId: number): Profile => ({ language: chosen(rowOf(userId)?.language), languages });

      ctx.privacy.handle("user", {
        export: (_call, userId) => {
          const row = rowOf(userId);
          return row?.language ? { language: row.language } : undefined;
        },
        erase: (_call, userId) => ({ removed: db.delete(profilePerson).where(eq(profilePerson.userId, userId)).run().changes }),
      });

      return {
        queries: {
          mine: (call) => profileOf(call.userId),
          languages: (_call, { userIds }) => {
            const ids = [...new Set(userIds)];
            const rows = ids.length ? db.select().from(profilePerson).where(inArray(profilePerson.userId, ids)).all() : [];
            const byUser = new Map(rows.map((r) => [r.userId, chosen(r.language)]));
            return ids.map((userId) => ({ userId, language: byUser.get(userId) ?? languages[0]! }));
          },
        },
        commands: {
          save: async (call, { language }) => {
            if (language !== null && !languages.includes(language)) throw new OperationError(400, `the app has no language "${language}"`);
            db.insert(profilePerson)
              .values({ userId: call.userId, language, updatedAt: now() })
              .onConflictDoUpdate({ target: profilePerson.userId, set: { language, updatedAt: now() } })
              .run();
            await ctx.emit(call, "changed", {});
            return profileOf(call.userId);
          },
        },
      };
    },
  });
}
