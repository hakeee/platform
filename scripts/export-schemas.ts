/**
 * Writes every module contract as JSON Schema to `schemas/<module>.json`, so
 * backends in other languages (a .NET service, for one) can generate types
 * and call or implement the same operations. The wire format is plain:
 * `POST <prefix>/<module>/rpc/<operation>` with the input as a JSON body,
 * the output as the JSON response, errors as `{ error }` with an HTTP status.
 *
 *   pnpm schemas
 */
import { operationsOf, type AnyContract } from "@hakeee/module-host";
import { mkdirSync, writeFileSync } from "node:fs";
import { z } from "zod";
import { activityContract } from "../modules/activity/src/contract.js";
import { aiContract } from "../modules/ai/src/contract.js";
import { attuneContract } from "../modules/attune/src/contract.js";
import { billingContract } from "../modules/billing/src/contract.js";
import { bookingsContract } from "../modules/bookings/src/contract.js";
import { calendarContract } from "../modules/calendar/src/contract.js";
import { captureContract } from "../modules/capture/src/contract.js";
import { collectionsContract } from "../modules/collections/src/contract.js";
import { profileContract } from "../modules/profile/src/contract.js";
import { fieldsContract } from "../modules/fields/src/contract.js";
import { timeContract } from "../modules/time/src/contract.js";
import { approvalsContract } from "../modules/approvals/src/contract.js";
import { reportsContract } from "../modules/reports/src/contract.js";
import { filesContract } from "../modules/files/src/contract.js";
import { formsContract } from "../modules/forms/src/contract.js";
import { messagingContract } from "../modules/messaging/src/contract.js";
import { notesContract } from "../modules/notes/src/contract.js";
import { orgsContract } from "../modules/orgs/src/contract.js";
import { portalContract } from "../modules/portal/src/contract.js";
import { prototypesContract } from "../modules/prototypes/src/contract.js";
import { pushContract } from "../modules/push/src/contract.js";
import { rulesContract } from "../modules/rules/src/contract.js";
import { searchContract } from "../modules/search/src/contract.js";
import { snippetsContract } from "../modules/snippets/src/contract.js";
import { tasksContract } from "../modules/tasks/src/contract.js";
import { telemetryContract } from "../modules/telemetry/src/contract.js";

const contracts: AnyContract[] = [
  activityContract,
  aiContract,
  attuneContract,
  billingContract,
  bookingsContract,
  calendarContract,
  captureContract,
  collectionsContract,
  profileContract,
  fieldsContract,
  timeContract,
  approvalsContract,
  reportsContract,
  filesContract,
  formsContract,
  messagingContract,
  notesContract,
  orgsContract,
  portalContract,
  prototypesContract,
  pushContract,
  rulesContract,
  searchContract,
  snippetsContract,
  tasksContract,
  telemetryContract,
];
const schema = (s: unknown) => z.toJSONSchema(s as z.ZodType, { unrepresentable: "any", io: "input" });

const out = new URL("../schemas/", import.meta.url);
mkdirSync(out, { recursive: true });
for (const c of contracts) {
  const operations = Object.fromEntries(
    Object.values(operationsOf(c)).map((op) => [
      op.name,
      {
        kind: op.kind,
        path: `/${c.id}/rpc/${op.name}`,
        /** Runs while the caller's vault is locked. */
        locked: op.vault === false,
        /** Not served over HTTP: in-process or the internal channel only. */
        serverOnly: !!op.serverOnly,
        input: schema(op.input),
        output: z.toJSONSchema(op.output as z.ZodType, { unrepresentable: "any", io: "output" }),
      },
    ]),
  );
  const events = Object.fromEntries(Object.values(c.events ?? {}).map((e) => [e.name, { live: !!e.live, payload: schema(e.payload) }]));
  writeFileSync(new URL(`${c.id}.json`, out), JSON.stringify({ id: c.id, version: c.version, actions: c.actions ?? [], operations, events }, null, 2) + "\n");
  console.log(`schemas/${c.id}.json: ${Object.keys(operations).length} operations`);
}
