// Voice/text agent with tools, specialists and d1 confirmations, against
// the router server (`pnpm llama`, see models.ini). Run inside `nix-shell`.
//
//   Typed turns (each argument is one turn):
//     node examples/agent.ts "Hur blir vädret i Göteborg i morgon?" "Sätt en påminnelse 07:15 om paraply"
//   A spoken turn from a 16 kHz mono PCM16 WAV, then a typed follow-up:
//     node examples/agent.ts --wav request.wav "Flytta den till halv åtta"
//   With an image for look_at_image:
//     node examples/agent.ts --image receipt.png "Vad blir totalsumman på kvittot?"
//   With a bigger model as the brain (any OpenAI-compatible server with tool
//   calling; Omni then only transcribes --wav, and d1 decides when it thinks):
//     node examples/agent.ts --brain http://127.0.0.1:8000 "Jag ska vara i Lund 09:10, tåget tar 50 min. När ska jag gå?"
//
// Each typed turn is first routed by d1 (fast / think / vision). For think
// and vision the specialist answers first and Omni passes its answer on;
// --no-route leaves it to Omni. Tools that need confirmation ask on the
// terminal; answer in your own words ("ja kör", "nej, klockan sju
// istället") and d1 reads the reply.
import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { z } from "zod";
import { createVoiceAgent, type AgentEvent, type ConfirmRequest } from "../src/agent.ts";
import { createChatClient } from "../src/chat.ts";
import { createChatAgent } from "../src/chatAgent.ts";
import { createDecisionClient } from "../src/decision.ts";
import { judgeConfirmation, lookAtImageTool, routeRequest, thinkThroughTool } from "../src/specialists.ts";
import { createSpeechClient } from "../src/speech.ts";
import { defineTool, executeToolCall, type ConfirmDecision, type ToolOutcome } from "../src/tools.ts";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    url: { type: "string", default: process.env.LLAMA_URL ?? "http://127.0.0.1:9931" },
    wav: { type: "string" },
    image: { type: "string" },
    brain: { type: "string" },
    "brain-model": { type: "string" },
    yes: { type: "boolean", default: false },
    "no-route": { type: "boolean", default: false },
  },
});
const baseUrl = values.url;
const image = values.image ? `data:image/png;base64,${(await readFile(values.image)).toString("base64")}` : undefined;
const decider = createDecisionClient({ baseUrl, model: "decider" });
const terminal = createInterface({ input: process.stdin });
// Created up front so piped answers are buffered until a confirmation asks for them.
const answers = terminal[Symbol.asyncIterator]();
async function ask(question: string): Promise<string> {
  process.stdout.write(question);
  const { value, done } = await answers.next();
  const reply = done ? "" : String(value);
  if (!process.stdin.isTTY) console.log(reply);
  return reply;
}

const tools = [
  defineTool({
    name: "get_weather",
    description: "Weather forecast for a city",
    parameters: z.object({ city: z.string(), day: z.enum(["today", "tomorrow"]) }),
    run: ({ city, day }) => ({ city, day, forecast: "rain", temp_c: 7 }),
  }),
  defineTool({
    name: "set_reminder",
    description: "Create a reminder at a time of day",
    parameters: z.object({
      time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "use 24-hour HH:MM"),
      text: z.string().min(1),
    }),
    confirm: true,
    run: (reminder) => ({ ok: true, ...reminder }),
  }),
  lookAtImageTool({ vision: createChatClient({ baseUrl, model: "vision" }), getImage: () => image }),
  thinkThroughTool({ thinker: createChatClient({ baseUrl, model: "thinker" }) }),
];

const started = performance.now();
const at = () => `${((performance.now() - started) / 1000).toFixed(1).padStart(5)}s`;

const instructions = `Du är en hjälpsam assistent. Svara kort, på samma språk som användaren. Klockan är ${new Date().toTimeString().slice(0, 5)}. "Halv åtta" betyder 07:30.`;

async function confirm({ call, args }: ConfirmRequest): Promise<ConfirmDecision> {
  const action = `${call.name} ${JSON.stringify(args)}`;
  if (values.yes) return true;
  const reply = await ask(`${at()} ? May I run ${action}? `);
  const verdict = await judgeConfirmation(decider, `May I run ${action}?`, reply);
  console.log(`${at()}   d1: ${verdict.choice} (${Math.round(verdict.confidence * 100)}%, ${verdict.ms} ms)`);
  if (verdict.choice === "approve" && verdict.confidence >= 0.7) return true;
  return {
    approved: false,
    reason:
      verdict.choice === "change"
        ? "Not done: the user wants a change, see their message."
        : "Not done: the user declined. Do not call it again; ask what they want instead.",
    ...(verdict.choice === "change" ? { userMessage: reply } : {}),
  };
}

let thinking = false;
function onEvent(event: AgentEvent) {
  if (event.type === "reasoning.delta" && !thinking) {
    thinking = true;
    process.stdout.write(`${at()}   (thinking…)\n`);
  }
  if (event.type === "text.delta") process.stdout.write(event.delta);
  if (event.type === "tool.called") console.log(`${at()} → ${event.call.name}(${event.call.arguments})`);
  if (event.type === "tool.finished") printOutcome(event.outcome, event.ms);
  if (event.type === "turn.finished") {
    thinking = false;
    console.log(`\n${at()} turn done: ${event.result.steps} steps, ${event.result.ms} ms`);
  }
}

if (values.brain) {
  // Omni only listens; the brain reasons and calls tools. It reasons itself, so no think_through.
  const agent = createChatAgent({
    chat: createChatClient({ baseUrl: values.brain, model: values["brain-model"] ?? (await firstModel(values.brain)) }),
    instructions,
    tools: tools.filter((tool) => tool.name !== "think_through"),
    confirm,
    onEvent,
  });
  const turns = [...positionals];
  if (values.wav) {
    console.log(`${at()} 🎤 ${values.wav}`);
    const wav = await readFile(values.wav);
    const speech = createSpeechClient({ baseUrl, model: "omni" });
    const text = await speech.transcribe(new Uint8Array(wav), { language: "sv" });
    console.log(`${at()}   heard: ${text}`);
    turns.unshift(text);
  }
  for (const text of turns) {
    console.log(`${at()} > ${text}`);
    let extra: Record<string, unknown> | undefined;
    if (!values["no-route"]) {
      const route = await routeRequest(decider, { text, hasImage: !!image });
      console.log(`${at()}   d1 route: ${route.choice} (${Math.round(route.confidence * 100)}%, ${route.ms} ms)`);
      if (route.choice === "think") extra = { reasoning_effort: "medium" };
    }
    const note = image ? "(Användaren har bifogat en bild. Använd look_at_image för att se den.)" : undefined;
    await agent.sendText(text, { note, extra });
  }
  terminal.close();
  process.exit(0);
}

const agent = await createVoiceAgent({ baseUrl, model: "omni", instructions, tools, confirm, onEvent });

if (values.wav) {
  console.log(`${at()} 🎤 ${values.wav}`);
  const wav = await readFile(values.wav);
  agent.appendAudio(new Uint8Array(wav.subarray(44)));
  await agent.endVoiceTurn();
}
for (const text of positionals) {
  console.log(`${at()} > ${text}`);
  await agent.sendText(text, { note: await prepare(text) });
}
agent.close();
terminal.close();

function printOutcome(outcome: ToolOutcome, ms: number) {
  console.log(`${at()} ← ${outcome.status === "ok" ? JSON.stringify(outcome.result) : `${outcome.status}: ${outcome.error}`} (${ms} ms)`);
}

/** Routes with d1; for think/vision, runs the specialist and returns its answer as a note for Omni. */
async function prepare(text: string): Promise<string | undefined> {
  // The model can't see images itself; without routing, tell it one is there so it reaches for look_at_image.
  const imageNote = image ? "(Användaren har bifogat en bild. Använd look_at_image för att se den.)" : undefined;
  if (values["no-route"]) return imageNote;
  const route = await routeRequest(decider, { text, hasImage: !!image });
  console.log(`${at()}   d1 route: ${route.choice} (${Math.round(route.confidence * 100)}%, ${route.ms} ms)`);
  if (route.choice === "fast" || (route.choice === "vision" && !image)) return imageNote;
  const call = {
    id: "pre",
    name: route.choice === "vision" ? "look_at_image" : "think_through",
    arguments: JSON.stringify(route.choice === "vision" ? { question: text } : { problem: text }),
  };
  console.log(`${at()} → ${call.name}(${call.arguments})`);
  const callStarted = performance.now();
  const outcome = await executeToolCall(tools, call, { signal: new AbortController().signal });
  printOutcome(outcome, Math.round(performance.now() - callStarted));
  if (outcome.status !== "ok") return imageNote;
  return `(Svar från en specialistmodell: ${(outcome.result as { answer: string }).answer} Använd det svaret, räkna inte om.)`;
}

/** The first model a chat server lists; some (colibri, Ollama) require the id in every request. */
async function firstModel(url: string): Promise<string | undefined> {
  const response = await fetch(`${url.replace(/\/+$/, "")}/v1/models`).catch(() => null);
  const data = (await response?.json().catch(() => null)) as { data?: { id: string }[] } | null;
  return data?.data?.[0]?.id;
}
