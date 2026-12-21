import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  createChatAgent,
  createChatClient,
  createDecisionClient,
  createVoiceAgent,
  executeToolCall,
  judgeConfirmation,
  lookAtImageTool,
  routeRequest,
  thinkThroughTool,
  type Route,
  type AgentEvent,
  type ChatAgent,
  type ConfirmDecision,
  type ConfirmRequest,
  type ToolCall,
  type ToolOutcome,
  type VoiceAgent,
} from "@hakeee/ai-kit";
import { createPauseDetector, createSpeechClient, type TranscriptionSession } from "@hakeee/ai-kit/speech";
import { BRAIN_BASE, LLAMA_BASE, MODELS, type Brain } from "../llama";
import { openMic, type Mic } from "../mic";
import { describeError } from "../ui";
import { demoTools, describeAction, type Reminder } from "./demoTools";

export type Language = "sv" | "en";

/** Who does the thinking: Omni alone (realtime, hears audio directly), or a bigger chat model that gets Omni's transcript. */
export type BrainChoice = "big" | "omni";
/** When the big brain reasons before answering. */
export type Thinking = "auto" | "always" | "never";

type Session = { kind: "omni"; agent: VoiceAgent } | { kind: "big"; agent: ChatAgent; label: string };

export interface Verdict {
  reply: string;
  choice: "approve" | "decline" | "change";
  probabilities: Record<string, number>;
  confidence: number;
  ms: number;
}

export type Entry =
  | { kind: "user"; id: string; input: "text"; text: string; image?: string }
  | { kind: "user"; id: string; input: "voice"; seconds: number; transcript?: string | null; image?: string }
  | { kind: "assistant"; id: string; text: string; reasoning?: string; done: boolean }
  | {
      kind: "tool";
      id: string;
      call: ToolCall;
      args?: unknown;
      status: "called" | "confirming" | "running" | "finished";
      action?: string;
      progress?: string;
      outcome?: ToolOutcome;
      verdict?: Verdict;
      ms?: number;
    }
  | { kind: "note"; id: string; text: string; tone: "info" | "error" }
  | {
      kind: "route";
      id: string;
      state: "deciding" | "done" | "failed";
      choice?: Route;
      probabilities?: Record<string, number>;
      ms?: number;
      /** Set when the big brain handles the turn: then d1 only decides whether it thinks first. */
      brain?: string;
    }
  | { kind: "turn"; id: string; ms: number; steps: number; stopped: string };

export interface Settings {
  language: Language;
  brain: BrainChoice;
  thinking: Thinking;
  showTranscript: boolean;
  speakReplies: boolean;
  specialists: boolean;
  /** Let d1 decide per turn whether a specialist is needed, and then require a tool call. */
  route: boolean;
  autoSend: boolean;
}

/** Only an approval this sure runs the tool; anything else counts as not approved. */
const APPROVE_CONFIDENCE = 0.7;

function instructionsFor(settings: Settings, kind: Session["kind"]): string {
  const now = new Date();
  if (kind === "big") {
    const sv = settings.language === "sv";
    const day = now.toLocaleDateString(sv ? "sv-SE" : "en-GB", { weekday: "long", day: "numeric", month: "long" });
    return [
      sv
        ? 'Du är en hjälpsam röstassistent i en demo. Svara kort, högst två meningar, på svenska. Användarens meddelanden är ofta transkriberat tal med hörfel: tolka dem som det mest troliga (t.ex. "Jötuborg" är Göteborg) och använd rätt stavning i verktygsanrop.'
        : "You are a helpful voice assistant in a demo. Answer briefly, at most two sentences, in English. The user's messages are often transcribed speech with mishearings: read them as the most likely meaning and use the correct spelling in tool calls.",
      sv ? `Klockan är ${time(now)}, i dag är det ${day}.` : `It is ${time(now)} on ${day}.`,
      sv
        ? 'Tider skrivs HH:MM. "Halv åtta" betyder 07:30. En tid som redan har passerat i dag gäller i morgon.'
        : "Write times as 24-hour HH:MM. A time that has already passed today means tomorrow.",
      sv
        ? "Gör allt användaren ber om: varje sak som kräver ett verktyg kräver ett anrop, gärna flera i samma svar. Säg aldrig att något är gjort utan att ha anropat verktyget, och hitta inte på resultat. Skriv inget svar före verktygsanropen: svara när resultaten har kommit."
        : "Do everything the user asks: each thing that needs a tool needs a call, several in one reply if you like. Never say something is done without calling the tool, and never make up results. Write no answer before the tool calls: answer once the results are back.",
      settings.specialists
        ? sv
          ? "Du kan inte se bilder: använd look_at_image för allt som gäller en bifogad bild."
          : "You cannot see images: use look_at_image for anything about an attached image."
        : "",
    ].join(" ");
  }
  if (settings.language === "sv") {
    const day = now.toLocaleDateString("sv-SE", { weekday: "long", day: "numeric", month: "long" });
    return [
      "Du är en hjälpsam röstassistent i en demo. Svara kort, högst två meningar, på svenska.",
      `Klockan är ${time(now)}, i dag är det ${day}.`,
      'Tider skrivs HH:MM. "Halv åtta" betyder 07:30, "kvart över sju" 07:15.',
      "Använd verktygen när de hjälper, och hitta inte på resultat.",
      settings.specialists
        ? "Du kan inte se bilder: använd look_at_image för allt som gäller en bifogad bild. Räkna inte själv: använd think_through för beräkningar med tal, tider eller datum."
        : "",
    ].join(" ");
  }
  const day = now.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });
  return [
    "You are a helpful voice assistant in a demo. Answer briefly, at most two sentences, in English.",
    `It is ${time(now)} on ${day}.`,
    "Write times as 24-hour HH:MM. Use the tools when they help, and never make up results.",
    settings.specialists
      ? "You cannot see images: use look_at_image for anything about an attached image. Do not calculate yourself: use think_through for arithmetic, times and dates."
      : "",
  ].join(" ");
}

const time = (date: Date) => date.toTimeString().slice(0, 5);

function imageNote(language: Language) {
  return language === "sv"
    ? "(Användaren har bifogat en bild. Använd look_at_image för att se den.)"
    : "(The user attached an image. Use look_at_image to see it.)";
}

// Random rather than a counter: a hot reload resets module state but keeps React state.
const newId = () => `e${Math.random().toString(36).slice(2, 10)}`;

export function useAssistant(router: boolean, brain: Brain) {
  const [settings, setSettings] = useState<Settings>({
    language: "sv",
    brain: "big",
    thinking: "auto",
    showTranscript: true,
    speakReplies: false,
    specialists: true,
    route: true,
    autoSend: false,
  });
  const [entries, setEntries] = useState<Entry[]>([]);
  const [busy, setBusy] = useState(false);
  const [connection, setConnection] = useState<"idle" | "connecting" | "ready" | "failed">("idle");
  const [error, setError] = useState<string | null>(null);
  const [image, setImage] = useState<string | undefined>();
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [shopping, setShopping] = useState<string[]>([]);
  const [mic, setMic] = useState<"off" | "starting" | "on">("off");
  const [talking, setTalking] = useState(false);
  const [level, setLevel] = useState(0);
  const [pendingConfirm, setPendingConfirm] = useState<string | null>(null); // tool call id

  // Refs for values read inside long-lived callbacks (tools, mic, agent events).
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const imageRef = useRef(image);
  imageRef.current = image;
  const remindersRef = useRef(reminders);
  remindersRef.current = reminders;
  const brainRef = useRef(brain);
  brainRef.current = brain;
  const agentRef = useRef<{ session: Promise<Session> } | null>(null);
  const confirmRef = useRef<{ callId: string; action: string; resolve: (d: ConfirmDecision) => void } | null>(null);
  const micRef = useRef<Mic | null>(null);
  const transcriberRef = useRef<{ session: Promise<TranscriptionSession>; key: string } | null>(null);
  const voiceRef = useRef<{
    entryId: string;
    samples: number;
    pauses: ReturnType<typeof createPauseDetector>;
    forConfirm: boolean;
    /** Show the transcript in the chat. */
    transcript: boolean;
    /** Audio goes to the transcriber (to show it, route it, read a confirmation, or feed the big brain). */
    transcribe: boolean;
    /** Audio goes straight to Omni's realtime session. */
    toOmni: boolean;
    routing: boolean;
  } | null>(null);
  const assistantEntry = useRef<{ turnId: number; step: number; id: string } | null>(null);

  const model = (name: string) => (router ? name : undefined);
  const clients = useMemo(
    () => ({
      vision: createChatClient({ baseUrl: LLAMA_BASE, model: model(MODELS.vision) }),
      thinker: createChatClient({ baseUrl: LLAMA_BASE, model: model(MODELS.thinker) }),
      decider: createDecisionClient({ baseUrl: LLAMA_BASE, model: model(MODELS.decider) }),
      speech: createSpeechClient({ baseUrl: LLAMA_BASE, model: model(MODELS.omni) }),
      brain: createChatClient({ baseUrl: BRAIN_BASE, model: brain.model }),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [router, brain.model],
  );

  const tools = useCallback(
    (kind: Session["kind"]) => {
      const base = demoTools({
        getReminders: () => remindersRef.current,
        setReminders: (update) => {
          remindersRef.current = update(remindersRef.current);
          setReminders(remindersRef.current);
        },
        setShopping,
      });
      if (!settingsRef.current.specialists) return base;
      const look = lookAtImageTool({ vision: clients.vision, getImage: () => imageRef.current });
      // The big brain reasons well itself; only Omni gets the reasoning specialist.
      return kind === "big" ? [...base, look] : [...base, look, thinkThroughTool({ thinker: clients.thinker })];
    },
    [clients],
  );

  const update = useCallback((id: string, change: (entry: Entry) => Entry) => {
    setEntries((list) => list.map((e) => (e.id === id ? change(e) : e)));
  }, []);
  const add = useCallback((entry: Entry) => setEntries((list) => [...list, entry]), []);

  /** Streams text or reasoning into the assistant bubble for this turn and step, starting one if needed. */
  const appendToAssistant = useCallback(
    (turnId: number, step: number, delta: { text?: string; reasoning?: string }) => {
      const current = assistantEntry.current;
      if (!current || current.turnId !== turnId || current.step !== step) {
        const id = newId();
        assistantEntry.current = { turnId, step, id };
        add({ kind: "assistant", id, text: delta.text ?? "", reasoning: delta.reasoning, done: false });
      } else {
        update(current.id, (e) =>
          e.kind === "assistant"
            ? { ...e, text: e.text + (delta.text ?? ""), reasoning: delta.reasoning ? (e.reasoning ?? "") + delta.reasoning : e.reasoning }
            : e,
        );
      }
    },
    [add, update],
  );

  const onEvent = useCallback(
    (event: AgentEvent) => {
      switch (event.type) {
        case "text.delta":
          appendToAssistant(event.turnId, event.step, { text: event.delta });
          break;
        case "reasoning.delta":
          appendToAssistant(event.turnId, event.step, { reasoning: event.delta });
          break;
        case "tool.called":
          // A bubble that only holds reasoning stays; text after the tool call starts a new one.
          assistantEntry.current = null;
          setEntries((list) => [
            ...list.map((e) => (e.kind === "assistant" && !e.done ? { ...e, done: true } : e)),
            { kind: "tool", id: event.call.id, call: event.call, status: "called" },
          ]);
          break;
        case "tool.confirming":
          update(event.call.id, (e) =>
            e.kind === "tool" ? { ...e, status: "confirming", args: event.args, action: describeAction(event.call.name, event.args) } : e,
          );
          break;
        case "tool.running":
          update(event.call.id, (e) => (e.kind === "tool" ? { ...e, status: "running", args: event.args } : e));
          break;
        case "tool.progress":
          update(event.call.id, (e) => (e.kind === "tool" ? { ...e, progress: event.update } : e));
          break;
        case "tool.finished":
          update(event.call.id, (e) => (e.kind === "tool" ? { ...e, status: "finished", outcome: event.outcome, ms: event.ms } : e));
          break;
        case "turn.finished": {
          const { result } = event;
          setEntries((list) => [
            ...list.map((e) => (e.kind === "assistant" && !e.done ? { ...e, done: true } : e)),
            { kind: "turn", id: newId(), ms: result.ms, steps: result.steps, stopped: result.stopped },
          ]);
          assistantEntry.current = null;
          if (settingsRef.current.speakReplies && result.text && result.stopped === "done") speak(result.text, settingsRef.current.language);
          break;
        }
        case "error":
          add({ kind: "note", id: newId(), text: event.error.message, tone: "error" });
          break;
      }
    },
    [add, update, appendToAssistant],
  );

  const confirm = useCallback(
    ({ call, args, signal }: ConfirmRequest) =>
      new Promise<ConfirmDecision>((resolve) => {
        const action = describeAction(call.name, args);
        const finish = (decision: ConfirmDecision) => {
          confirmRef.current = null;
          setPendingConfirm(null);
          resolve(decision);
        };
        confirmRef.current = { callId: call.id, action, resolve: finish };
        setPendingConfirm(call.id);
        signal.addEventListener("abort", () => finish(false));
      }),
    [],
  );

  /** The brain this conversation would use now: the big one when chosen and reachable. */
  const brainKind = useCallback((): Session["kind"] => (settingsRef.current.brain === "big" && brainRef.current.state === "up" ? "big" : "omni"), []);

  /** One agent (one conversation) until Reset. */
  const getSession = useCallback(() => {
    if (agentRef.current) return agentRef.current.session;
    const kind = brainKind();
    let session: Promise<Session>;
    if (kind === "big") {
      const agent = createChatAgent({
        chat: clients.brain,
        instructions: instructionsFor(settingsRef.current, "big"),
        tools: tools("big"),
        confirm,
        onEvent,
      });
      session = Promise.resolve({ kind, agent, label: brainRef.current.label });
    } else {
      setConnection("connecting");
      session = createVoiceAgent({
        baseUrl: LLAMA_BASE,
        model: model(MODELS.omni),
        instructions: instructionsFor(settingsRef.current, "omni"),
        tools: tools("omni"),
        sampleRate: micRef.current?.sampleRate,
        confirm,
        onEvent,
      }).then((agent) => ({ kind, agent }));
    }
    agentRef.current = { session };
    session.then(
      () => setConnection("ready"),
      (e: unknown) => {
        if (agentRef.current?.session === session) agentRef.current = null;
        setConnection("failed");
        setError(describeError(e));
      },
    );
    return session;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [brainKind, clients, confirm, onEvent, tools, router]);

  // The mic may open (with its own rate) after the agent started; the rate can change any time.
  const syncSampleRate = useCallback(async (session: Session) => {
    const sampleRate = micRef.current?.sampleRate;
    if (sampleRate && session.kind === "omni") await session.agent.configure({ sampleRate });
  }, []);

  const closeSession = useCallback(() => {
    const current = agentRef.current;
    agentRef.current = null;
    setConnection("idle");
    void current?.session.then(
      (s) => (s.kind === "omni" ? s.agent.close() : s.agent.cancel()),
      () => {},
    );
  }, []);

  // Omni's instructions (language) and tools (specialists) are fixed once a conversation has
  // started, so changing them starts a new one. The big brain takes them mid-conversation.
  const firstRender = useRef(true);
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    const current = agentRef.current;
    if (!current) return;
    void current.session.then(
      (session) => {
        if (session.kind === "big" && brainKind() === "big") {
          session.agent.configure({ instructions: instructionsFor(settingsRef.current, "big"), tools: tools("big") });
          add({ kind: "note", id: newId(), text: "Settings changed: they apply from the next message.", tone: "info" });
        } else {
          closeSession();
          add({ kind: "note", id: newId(), text: "Settings changed: the next message starts a new conversation.", tone: "info" });
        }
      },
      () => {},
    );
  }, [settings.language, settings.specialists, settings.brain, brain.state, add, brainKind, closeSession, tools]);

  const getTranscriber = useCallback(() => {
    const sampleRate = micRef.current?.sampleRate;
    const key = `${settingsRef.current.language}|${sampleRate}`;
    if (transcriberRef.current?.key === key) return transcriberRef.current.session;
    transcriberRef.current?.session.then(
      (s) => s.close(),
      () => {},
    );
    const session = clients.speech.openTranscription({ mode: "utterance", language: settingsRef.current.language, sampleRate });
    transcriberRef.current = { session, key };
    session.catch(() => {
      if (transcriberRef.current?.session === session) transcriberRef.current = null;
    });
    return session;
  }, [clients]);

  /** A typed or spoken reply to a pending confirmation, read by d1. */
  const answerConfirmation = useCallback(
    async (reply: string) => {
      const pending = confirmRef.current;
      if (!pending) return;
      try {
        const verdict = await judgeConfirmation(clients.decider, pending.action, reply);
        update(pending.callId, (e) => (e.kind === "tool" ? { ...e, verdict: { reply, ...verdict } } : e));
        if (verdict.choice === "approve" && verdict.confidence >= APPROVE_CONFIDENCE) pending.resolve(true);
        else if (verdict.choice === "change")
          pending.resolve({ approved: false, reason: "Not done: the user wants a change, see their message.", userMessage: reply });
        else pending.resolve({ approved: false, reason: "Not done: the user declined. Do not call it again; ask what they want instead." });
      } catch (e) {
        add({ kind: "note", id: newId(), text: `d1 failed: ${describeError(e)}. Use the buttons.`, tone: "error" });
      }
    },
    [add, clients, update],
  );

  /**
   * Work before a turn. With the big brain, d1 (when thinking is 'auto')
   * decides whether it reasons first; it calls look_at_image itself. With
   * Omni, d1 picks fast/think/vision, and since Omni rarely delegates on its
   * own, the specialist runs here first (shown as a tool card) and its
   * answer goes to Omni as a note on the turn.
   */
  const prepare = useCallback(
    async (text: string, hasImage: boolean, kind: Session["kind"]): Promise<{ note?: string; extra?: Record<string, unknown> }> => {
      const { language, specialists, route, thinking } = settingsRef.current;
      const note = hasImage && specialists ? imageNote(language) : undefined;
      const think = { reasoning_effort: "medium" };
      if (kind === "big" && thinking !== "auto") return { note, extra: thinking === "always" ? think : undefined };
      if (kind === "omni" && (!specialists || !route)) return { note };
      if (!text) return { note };

      const routeId = newId();
      const label = kind === "big" ? brainRef.current.label : undefined;
      add({ kind: "route", id: routeId, state: "deciding", brain: label });
      let choice: Route;
      try {
        const verdict = await routeRequest(clients.decider, { text, hasImage });
        choice = verdict.choice;
        update(routeId, () => ({ kind: "route", id: routeId, state: "done", choice, probabilities: verdict.probabilities, ms: verdict.ms, brain: label }));
      } catch {
        update(routeId, () => ({ kind: "route", id: routeId, state: "failed", brain: label }));
        return { note };
      }
      if (kind === "big") return { note, extra: choice === "think" ? think : undefined };
      if (choice === "fast" || (choice === "vision" && !hasImage)) return { note };

      const name = choice === "vision" ? "look_at_image" : "think_through";
      const call: ToolCall = { id: newId(), name, arguments: JSON.stringify(choice === "vision" ? { question: text } : { problem: text }) };
      add({ kind: "tool", id: call.id, call, status: "running" });
      const started = performance.now();
      const outcome = await executeToolCall(tools("omni"), call, {
        signal: new AbortController().signal,
        progress: (progress) => update(call.id, (e) => (e.kind === "tool" ? { ...e, progress } : e)),
      });
      update(call.id, (e) => (e.kind === "tool" ? { ...e, status: "finished", outcome, ms: Math.round(performance.now() - started) } : e));
      if (outcome.status !== "ok") return { note };
      const answer = (outcome.result as { answer?: string }).answer ?? JSON.stringify(outcome.result);
      const who = choice === "vision" ? "LFM3-VL-2B (looked at the image)" : "LFM3-1.7B (reasoning model)";
      return {
        note:
          language === "sv"
            ? `(Svar från ${who}: ${answer} Använd det svaret, räkna inte om.)`
            : `(Answer from ${who}: ${answer} Use that answer; do not recompute it.)`,
      };
    },
    [add, clients, tools, update],
  );

  const runTurn = useCallback(
    async (start: (session: Session) => Promise<unknown>) => {
      setError(null);
      setBusy(true);
      try {
        await start(await getSession());
      } catch (e) {
        setError(describeError(e));
      } finally {
        setBusy(false);
      }
    },
    [getSession],
  );

  const sendText = useCallback(
    async (text: string) => {
      const trimmed = text.trim();
      if (!trimmed) return;
      if (confirmRef.current) {
        add({ kind: "user", id: newId(), input: "text", text: trimmed });
        await answerConfirmation(trimmed);
        return;
      }
      const attached = imageRef.current;
      add({ kind: "user", id: newId(), input: "text", text: trimmed, image: attached });
      setBusy(true);
      const session = await getSession().catch(() => null);
      const { note, extra } = await prepare(trimmed, !!attached, session?.kind ?? brainKind());
      await runTurn((s) => (s.kind === "big" ? s.agent.sendText(trimmed, { note, extra }) : s.agent.sendText(trimmed, { note })));
    },
    [add, answerConfirmation, brainKind, getSession, prepare, runTurn],
  );

  const endTalk = useCallback(async () => {
    const voice = voiceRef.current;
    if (!voice) return;
    voiceRef.current = null;
    setTalking(false);
    const sampleRate = micRef.current?.sampleRate ?? 48000;
    const seconds = voice.samples / sampleRate;

    if (!voice.pauses.hasPendingSpeech && voice.samples < sampleRate * 0.5) {
      // Nothing worth sending: committing silence makes the model invent words.
      setEntries((list) => list.filter((e) => e.id !== voice.entryId));
      if (voice.toOmni)
        void agentRef.current?.session.then(
          (s) => s.kind === "omni" && s.agent.discardAudio(),
          () => {},
        );
      if (voice.transcribe)
        void transcriberRef.current?.session.then(
          (s) => s.commit(),
          () => {},
        );
      return;
    }

    const transcript = voice.transcribe ? getTranscriber().then((s) => s.commit()) : null;
    const shown = voice.transcript ? transcript : null;
    update(voice.entryId, (e) => (e.kind === "user" && e.input === "voice" ? { ...e, seconds, transcript: shown ? null : undefined } : e));
    shown?.then(
      (text) => update(voice.entryId, (e) => (e.kind === "user" && e.input === "voice" ? { ...e, transcript: text || "(nothing heard)" } : e)),
      () => update(voice.entryId, (e) => (e.kind === "user" && e.input === "voice" ? { ...e, transcript: "(transcript failed)" } : e)),
    );

    if (voice.forConfirm) {
      const text = await transcript!.catch(() => "");
      if (text) await answerConfirmation(text);
      return;
    }
    const attached = imageRef.current;
    setBusy(true);
    if (!voice.toOmni) {
      // The big brain gets Omni's transcript as the user's message.
      const text = await transcript!.catch(() => "");
      if (!text) {
        setBusy(false);
        add({ kind: "note", id: newId(), text: "Nothing was heard, so nothing was sent.", tone: "info" });
        return;
      }
      const { note, extra } = await prepare(text, !!attached, "big");
      await runTurn((s) => (s.kind === "big" ? s.agent.sendText(text, { note, extra, input: "voice" }) : s.agent.sendText(text, { note })));
      return;
    }
    // Routing needs words, so a routed voice turn waits for its transcript (about a second).
    const { note } = voice.routing && transcript ? await prepare(await transcript.catch(() => ""), !!attached, "omni") : await prepare("", !!attached, "omni");
    await runTurn((s) => (s.kind === "omni" ? s.agent.endVoiceTurn({ note }) : Promise.resolve()));
  }, [add, answerConfirmation, getTranscriber, prepare, runTurn, update]);

  const endTalkRef = useRef(endTalk);
  endTalkRef.current = endTalk;

  const ensureMic = useCallback(async () => {
    if (micRef.current) return micRef.current;
    setMic("starting");
    try {
      const opened = await openMic({
        onPcm: (pcm, rms) => {
          setLevel(rms);
          const voice = voiceRef.current;
          if (!voice) return;
          voice.samples += pcm.length;
          if (voice.toOmni)
            void agentRef.current?.session.then(
              (s) => s.kind === "omni" && s.agent.appendAudio(pcm),
              () => {},
            );
          if (voice.transcribe)
            void transcriberRef.current?.session.then(
              (s) => s.append(pcm),
              () => {},
            );
          if (voice.pauses.push(pcm) && settingsRef.current.autoSend) void endTalkRef.current();
        },
      });
      micRef.current = opened;
      setMic("on");
      return opened;
    } catch (e) {
      setMic("off");
      throw e;
    }
  }, []);

  const startTalk = useCallback(async () => {
    if (voiceRef.current) return;
    setError(null);
    try {
      const opened = await ensureMic();
      const forConfirm = confirmRef.current !== null;
      const session = forConfirm ? null : await getSession();
      const toOmni = session?.kind === "omni";
      // With the big brain the transcript is the message, so it is always shown.
      const transcript = settingsRef.current.showTranscript || forConfirm || session?.kind === "big";
      const routing = toOmni && settingsRef.current.specialists && settingsRef.current.route;
      const transcribe = transcript || routing;
      // Both sessions must be ready before audio flows, or the start of the sentence is lost.
      await Promise.all([session ? syncSampleRate(session) : null, transcribe ? getTranscriber() : null]);
      const entryId = newId();
      add({ kind: "user", id: entryId, input: "voice", seconds: 0, image: forConfirm ? undefined : imageRef.current });
      voiceRef.current = {
        entryId,
        samples: 0,
        pauses: createPauseDetector({ sampleRate: opened.sampleRate, silenceMs: 900 }),
        forConfirm,
        transcript,
        transcribe,
        toOmni,
        routing,
      };
      setTalking(true);
    } catch (e) {
      setError(describeError(e));
    }
  }, [add, ensureMic, getSession, getTranscriber, syncSampleRate]);

  const micOff = useCallback(async () => {
    if (voiceRef.current) await endTalk();
    const current = micRef.current;
    micRef.current = null;
    setMic("off");
    setLevel(0);
    await current?.close();
  }, [endTalk]);

  const decide = useCallback((approved: boolean) => {
    confirmRef.current?.resolve(
      approved ? true : { approved: false, reason: "Not done: the user declined. Do not call it again; ask what they want instead." },
    );
  }, []);

  const cancel = useCallback(() => {
    void agentRef.current?.session.then(
      (s) => s.agent.cancel(),
      () => {},
    );
    add({ kind: "note", id: newId(), text: "Stopped.", tone: "info" });
  }, [add]);

  const reset = useCallback(() => {
    closeSession();
    setEntries([]);
    setError(null);
  }, [closeSession]);

  useEffect(
    () => () => {
      void agentRef.current?.session.then(
        (s) => (s.kind === "omni" ? s.agent.close() : s.agent.cancel()),
        () => {},
      );
      transcriberRef.current?.session.then(
        (s) => s.close(),
        () => {},
      );
      void micRef.current?.close();
    },
    [],
  );

  return {
    /** Which brain the current (or next) conversation uses. */
    activeBrain: (settings.brain === "big" && brain.state === "up" ? "big" : "omni") as Session["kind"],
    settings,
    setSettings,
    entries,
    busy,
    connection,
    error,
    image,
    setImage,
    reminders,
    shopping,
    clearShopping: () => setShopping([]),
    mic,
    talking,
    level,
    pendingConfirm,
    sendText,
    startTalk,
    endTalk,
    micOff,
    decide,
    cancel,
    reset,
  };
}

function speak(text: string, language: Language) {
  if (!("speechSynthesis" in window)) return;
  const utterance = new SpeechSynthesisUtterance(text.replace(/[*_`#]/g, ""));
  utterance.lang = language === "sv" ? "sv-SE" : "en-GB";
  const voice = speechSynthesis.getVoices().find((v) => v.lang.toLowerCase().startsWith(language));
  if (voice) utterance.voice = voice;
  speechSynthesis.cancel();
  speechSynthesis.speak(utterance);
}
