/**
 * Talking to models: the interface an app gives its own model through, the person's own provider, and the
 * prompts. What a model sees: the idea texts, the pieces' shapes, the person's lists' names and fields, and which
 * pages they open when (counts). Records go along only when the person asks a prompt piece about a list.
 */
import { openAiCompatibleProvider, type Provider } from "@hakeee/ai";
import type { AnyContract, Caller, Client } from "@hakeee/module-host";
import type { FormField } from "@hakeee/module-kit/forms";
import { addDays, todayIn, zonedToUtc } from "@hakeee/schedule";
import { toJSONSchema, z } from "zod";
import { bundleDto, type Bundle } from "./bundle.js";
import { APP_API_DOC } from "./frame.js";

export type Use = (contract: AnyContract) => Client<AnyContract>;

/** What a model is asked for: a sketch, the daily scan of ideas for themes, code, or a prototype's question. */
export type ModelPurpose = "bundle" | "themes" | "code" | "ask";

export interface ModelRequest {
  system: string;
  prompt: string;
  /** The answer must be JSON following this schema (where the model supports structured output; else it's asked in words). */
  jsonSchema?: Record<string, unknown>;
  temperature?: number;
}
export interface ModelResult {
  text: string;
  /** Tokens used, when the model says; otherwise estimated from the text. */
  tokens?: number;
}

/** A model prototypes can ask: the app's (`createPrototypesServer({ model })`) or the person's own. */
export interface PrototypeModel {
  /** For the person: "llama3.1:8b". */
  readonly name: string;
  /** Cloud models send text off the machine; the person sees which before asking with their data. */
  readonly kind: "local" | "cloud";
  generate(call: Caller, request: ModelRequest, use: Use): Promise<ModelResult>;
  /** True when an error means the model is down for now: sketches wait for it instead of failing. */
  unavailable?(error: unknown): boolean;
}

/** A `@hakeee/ai` provider as a prototype model. `structured: false` asks for JSON in words (servers without JSON Schema output). */
export function providerModel(provider: Provider, options: { structured?: boolean } = {}): PrototypeModel {
  const structured = options.structured ?? true;
  return {
    name: provider.model,
    kind: provider.kind,
    async generate(_call, request) {
      const r = await provider.generate({
        messages: [
          { role: "system", content: request.system },
          { role: "user", content: request.jsonSchema && !structured ? `${request.prompt}\n\n${schemaInWords(request.jsonSchema)}` : request.prompt },
        ],
        temperature: request.temperature ?? 0.3,
        ...(request.jsonSchema && structured ? { jsonSchema: request.jsonSchema } : {}),
      });
      const tokens = (r.promptTokens ?? 0) + (r.completionTokens ?? 0);
      return { text: r.text, ...(tokens ? { tokens } : {}) };
    },
  };
}

const schemaInWords = (schema: Record<string, unknown>) =>
  `Answer with one JSON object only (no prose, no code fences) that follows this JSON Schema:\n${JSON.stringify(schema)}`;

/** The person's own OpenAI-compatible provider. Their key never leaves the server; only to `baseUrl`. */
export function ownModel(baseUrl: string, model: string, apiKey: string | undefined, fetchImpl?: typeof fetch): PrototypeModel {
  return providerModel(
    openAiCompatibleProvider({
      id: "own",
      baseUrl: baseUrl.replace(/\/+$/, "").replace(/\/v1$/, ""),
      model,
      ...(apiKey ? { apiKey } : {}),
      kind: "cloud",
      ...(fetchImpl ? { fetch: fetchImpl } : {}),
    }),
    { structured: false },
  );
}

/**
 * Where a person's own provider may be: `https://` only, and not this machine or the private network (the server
 * would otherwise fetch it for them). Apps may narrow it to some hosts.
 */
export function checkOwnUrl(raw: string, hosts?: readonly string[]): string | undefined {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "not a URL";
  }
  if (url.protocol !== "https:") return "it must start with https://";
  if (url.username || url.password) return "no user or password in the URL";
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (hosts?.length) return hosts.includes(host) ? undefined : `only ${hosts.join(", ")}`;
  const privateHost =
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    /^(127\.|10\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host) ||
    /^(::1?|f[cd][0-9a-f]{2}:.*|fe80:.*)$/.test(host) ||
    !host.includes(".");
  return privateHost ? "not this machine or the private network" : undefined;
}

/** Tokens a text costs, when the model doesn't say: about four characters each. */
export const estimateTokens = (...texts: string[]) => Math.ceil(texts.reduce((n, t) => n + t.length, 0) / 4);

/** The JSON an answer holds: the first `{…}` block (models sometimes wrap it in prose or fences). */
export function jsonOf(text: string): unknown {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("no JSON in the answer");
  return JSON.parse(text.slice(start, end + 1));
}

/** Asks for JSON and checks it with `schema`; once more with the problems if it doesn't fit. */
export async function generateChecked<S extends z.ZodType>(
  model: PrototypeModel,
  call: Caller,
  use: Use,
  schema: S,
  request: Omit<ModelRequest, "jsonSchema">,
): Promise<{ value: z.output<S>; tokens: number }> {
  const jsonSchema = toJSONSchema(schema, { unrepresentable: "any" }) as Record<string, unknown>;
  let tokens = 0;
  let prompt = request.prompt;
  let problem = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await model.generate(call, { ...request, prompt, jsonSchema }, use);
    tokens += r.tokens ?? estimateTokens(request.system, prompt, r.text);
    try {
      const parsed = schema.safeParse(jsonOf(r.text));
      if (parsed.success) return { value: parsed.data, tokens };
      problem = parsed.error.issues
        .slice(0, 8)
        .map((i) => `${i.path.join(".")}: ${i.message}`)
        .join("; ");
    } catch (error) {
      problem = (error as Error).message;
    }
    prompt = `${request.prompt}\n\nYour last answer didn't fit: ${problem}. Answer again with JSON that fits.`;
  }
  throw new SketchError(`the model's answer didn't fit (${problem.slice(0, 200)})`);
}

/** A sketch that can't be made, with why in plain words (kept on the draft for the person). */
export class SketchError extends Error {}

// --- prompts ------------------------------------------------------------------------------

const LANGUAGES: Record<string, string> = { en: "English", cs: "Czech", sk: "Slovak", sv: "Swedish", de: "German" };
const languageName = (code: string) => LANGUAGES[code] ?? code;

export interface ExistingList {
  id: number;
  name: string;
  fields: readonly FormField[];
}
export interface Habit {
  page: string;
  days: number;
}

const PIECES_DOC = `Pieces:
- collection {kind, key, name, fields}: a list of entries the person keeps. fields: [{key, label, kind, required?, choices?}], kinds text, longText, number, date, choice and multiChoice (both need choices), yesNo. Keys: lowercase letters, digits, _.
- quickAdd {kind, collection}: a form on the page to add an entry. collection is "$key" of a collection piece, or the id of an existing list.
- list {kind, collection, label, limit}: the latest entries.
- chart {kind, collection, label, by: "day"|"week"|"month", span}: how many entries were added per day, week or month, over the last span of them.
- prompt {kind, key, label, text, collection?}: a question the person can ask their AI with one click ("Coach me on my climbing log"); with collection, its entries go along.
- note {kind, key, label, text}: text they keep and edit, like goals.
- reminder {kind, text, weekdays, time}: a nudge on weekdays (0 = Sunday) at "HH:MM".
- pin {kind, when}: pins it to the home page; when {weekday, part} (part 0 night, 1 morning, 2 afternoon, 3 evening) puts it first then, or null.`;

export function bundlePrompt(input: {
  language: string;
  ideas: readonly string[];
  request?: string;
  lists: readonly ExistingList[];
  habits: readonly Habit[];
}): { system: string; prompt: string } {
  const system = `You design small personal features ("prototypes") for one person in a personal app, from their own ideas and habits.
A prototype is a bundle: {title, description, pieces}. ${PIECES_DOC}
Keep it small: one or two lists at most, and only the pieces the ideas call for. Don't invent data.
Write the title, description, names, labels, choices and texts in ${languageName(input.language)}.`;
  const lists = input.lists.length
    ? `Lists they already have (use one by its id instead of making a new one when it fits):\n${input.lists
        .map((l) => `- id ${l.id}: ${l.name} (${l.fields.map((f) => `${f.label}: ${f.kind}`).join(", ")})`)
        .join("\n")}`
    : "They have no lists yet.";
  const habits = input.habits.length ? `Pages they open most (days in the last month):\n${input.habits.map((h) => `- ${h.page}: ${h.days}`).join("\n")}` : "";
  const ideas = input.ideas.length ? `Their ideas, in their words:\n${input.ideas.map((t) => `- ${t.replace(/\s+/g, " ").slice(0, 600)}`).join("\n")}` : "";
  const request = input.request ? `What they asked for: ${input.request.slice(0, 4000)}` : "";
  return { system, prompt: [request, ideas, lists, habits, "Sketch one prototype that would help."].filter(Boolean).join("\n\n") };
}

export function codePrompt(input: { language: string; ideas: readonly string[]; current: Bundle | null; lists: readonly ExistingList[] }): {
  system: string;
  prompt: string;
} {
  const system = `You write small personal apps ("prototypes") for one person, as a bundle {title, description, pieces} with exactly one app piece:
{kind: "app", html, capabilities}. capabilities is what the code needs, from: {kind: "read", collection}, {kind: "add", collection}, {kind: "change", collection}, {kind: "ask"}, {kind: "store"}. Ask for no more than it uses.
${APP_API_DOC}
The bundle may also have collection pieces for the lists the app keeps, and a pin or reminder. ${PIECES_DOC}
Make it work well on a phone, plain and calm. Write every text in ${languageName(input.language)}.`;
  const lists = input.lists.length
    ? `Lists the person has (an app may use one by id):\n${input.lists.map((l) => `- id ${l.id}: ${l.name} (${l.fields.map((f) => `${f.key}: ${f.kind}`).join(", ")})`).join("\n")}`
    : "";
  const current = input.current ? `The sketch so far, to build on:\n${JSON.stringify(input.current)}` : "";
  const ideas = input.ideas.length ? `Their ideas:\n${input.ideas.map((t) => `- ${t.replace(/\s+/g, " ").slice(0, 600)}`).join("\n")}` : "";
  return { system, prompt: [ideas, current, lists, "Write the app."].filter(Boolean).join("\n\n") };
}

export const themesDto = z.object({ themes: z.array(z.object({ title: z.string().max(80), ideaIds: z.array(z.number().int()) })).max(10) });

export function themesPrompt(ideas: readonly { id: number; text: string }[], min: number): { system: string; prompt: string } {
  return {
    system: `You read a person's short notes of ideas and find themes: groups of ideas about the same thing that a small personal tool (a log, a tracker, a checklist, a planner) could help with. Only groups of at least ${min}. Answer with JSON {themes: [{title, ideaIds}]}; an empty list when there are none.`,
    prompt: ideas.map((i) => `${i.id}: ${i.text.replace(/\s+/g, " ").slice(0, 400)}`).join("\n"),
  };
}

export function askPrompt(input: {
  language: string;
  text: string;
  list?: { name: string; fields: readonly FormField[]; entries: readonly Record<string, unknown>[] };
}) {
  const system = `You help one person with their own notes and logs in a personal app. Be brief, concrete and kind. Answer in ${languageName(input.language)}.`;
  const list = input.list
    ? `Their list "${input.list.name}" (fields: ${input.list.fields.map((f) => f.label).join(", ")}), newest first:\n${input.list.entries
        .map((e) => `- ${JSON.stringify(e)}`)
        .join("\n")}`
    : "";
  return { system, prompt: [input.text, list].filter(Boolean).join("\n\n") };
}

/** Checks a bundle a model wrote (or a template holds). */
export const parseBundle = (value: unknown): Bundle => bundleDto.parse(value);

// --- reminders ----------------------------------------------------------------------------

const weekdayOf = (date: string) => new Date(`${date}T12:00:00Z`).getUTCDay();

/** The latest time a reminder was due at or before `now` (within the last 8 days), or null. */
export function lastDue(weekdays: readonly number[], time: string, timeZone: string, now: number): number | null {
  const today = todayIn(timeZone, now);
  for (let i = 0; i <= 8; i++) {
    const date = addDays(today, -i);
    if (!weekdays.includes(weekdayOf(date))) continue;
    const at = zonedToUtc(date, time, timeZone);
    if (at <= now) return at;
  }
  return null;
}

export const validTimeZone = (tz: string) => {
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};
