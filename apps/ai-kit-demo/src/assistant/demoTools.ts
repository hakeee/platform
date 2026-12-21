import { defineTool, type AnyTool } from "@hakeee/ai-kit";
import { z } from "zod";

export interface Reminder {
  id: number;
  time: string;
  text: string;
  day: "today" | "tomorrow";
}

export interface DemoState {
  getReminders: () => Reminder[];
  setReminders: (update: (list: Reminder[]) => Reminder[]) => void;
  setShopping: (update: (list: string[]) => string[]) => void;
}

const FORECASTS = ["sun", "rain", "cloudy", "snow", "showers"] as const;

// Fixed for the cities in the examples, so their conditions ("if it rains…") play out.
const KNOWN: Record<string, { forecast: string; temp_c: number }> = {
  "göteborg|tomorrow": { forecast: "rain", temp_c: 7 },
  "gothenburg|tomorrow": { forecast: "rain", temp_c: 7 },
  "malmö|tomorrow": { forecast: "rain", temp_c: 9 },
  "malmö|today": { forecast: "sun", temp_c: 11 },
  "stockholm|tomorrow": { forecast: "sun", temp_c: 4 },
};

/** Made-up but stable weather, so a demo run is repeatable. */
function fakeWeather(city: string, day: string) {
  const known = KNOWN[`${city.toLowerCase()}|${day}`];
  if (known) return { city, day, ...known, note: "demo data" };
  let hash = 0;
  for (const c of `${city.toLowerCase()}|${day}`) hash = (hash * 31 + c.charCodeAt(0)) >>> 0;
  return { city, day, forecast: FORECASTS[hash % FORECASTS.length], temp_c: (hash % 18) - 2, note: "demo data" };
}

let nextId = 1;

/** Small tools with visible side effects (the panels next to the chat). */
export function demoTools(state: DemoState): AnyTool[] {
  return [
    defineTool({
      name: "get_weather",
      description: "Weather forecast for a city, today or tomorrow",
      // `day` is required: with a default, the model tended to leave it out and "tomorrow" became today.
      parameters: z.object({ city: z.string().min(1), day: z.enum(["today", "tomorrow"]) }),
      run: ({ city, day }) => fakeWeather(city, day),
    }),
    defineTool({
      name: "set_reminder",
      description: "Create a reminder at a time of day (24-hour HH:MM)",
      parameters: z
        .object({
          time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "use 24-hour HH:MM, e.g. 07:30"),
          text: z.string().min(1),
          day: z.enum(["today", "tomorrow"]).default("today"),
        })
        // Checked with the arguments, so a bad call goes back to the model before the user is asked to confirm it.
        .refine(({ time, day }) => day === "tomorrow" || time > new Date().toTimeString().slice(0, 5), {
          error: () => `that time has already passed today (it is ${new Date().toTimeString().slice(0, 5)}): use day "tomorrow", or a later time`,
          path: ["time"],
        }),
      confirm: true,
      run: ({ time, text, day }) => {
        const reminder = { id: nextId++, time, text, day };
        state.setReminders((list) => [...list, reminder]);
        return { ok: true, reminder };
      },
    }),
    defineTool({
      name: "list_reminders",
      description: "List the reminders that are set, with their ids",
      parameters: z.object({}),
      run: () => ({ reminders: state.getReminders() }),
    }),
    defineTool({
      name: "delete_reminder",
      description: "Delete a reminder by id (get ids from list_reminders)",
      parameters: z.object({ id: z.number().int() }),
      confirm: true,
      run: ({ id }) => {
        if (!state.getReminders().some((r) => r.id === id)) throw new Error(`No reminder with id ${id}`);
        state.setReminders((list) => list.filter((r) => r.id !== id));
        return { ok: true };
      },
    }),
    defineTool({
      name: "add_to_shopping_list",
      description: "Add items to the shopping list",
      parameters: z.object({ items: z.array(z.string().min(1)).min(1) }),
      run: ({ items }) => {
        state.setShopping((list) => [...list, ...items.filter((item) => !list.includes(item))]);
        return { ok: true, added: items };
      },
    }),
  ];
}

/** What to show on a confirmation card, e.g. "Set a reminder at 07:30: Call mum". */
export function describeAction(name: string, args: unknown): string {
  const a = (args ?? {}) as Record<string, unknown>;
  if (name === "set_reminder") return `Set a reminder ${a.day === "tomorrow" ? "tomorrow " : ""}at ${a.time}: "${a.text}"`;
  if (name === "delete_reminder") return `Delete reminder #${a.id}`;
  return `Run ${name} ${JSON.stringify(args)}`;
}
