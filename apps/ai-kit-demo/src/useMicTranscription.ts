import { useCallback, useEffect, useRef, useState } from "react";
import { createPauseDetector, type SpeechClient, type TranscriptionSession } from "@hakeee/ai-kit/speech";
import { openMic, type Mic } from "./mic";
import { describeError } from "./ui";

export type Mode = "live" | "utterance";

export interface TimelineEntry {
  ms: number;
  label: string;
}

export interface Utterance {
  itemId: string;
  text: string;
  done: boolean;
}

interface Running {
  mic: Mic;
  session: TranscriptionSession;
  hasPendingSpeech: () => boolean;
}

/** Mic → realtime transcription session, committing at each pause. */
export function useMicTranscription(speech: SpeechClient) {
  const [state, setState] = useState<"idle" | "starting" | "listening" | "stopping">("idle");
  const [utterances, setUtterances] = useState<Utterance[]>([]);
  const [level, setLevel] = useState(0);
  const [lastLatencyMs, setLastLatencyMs] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Startup steps with their time since Start, to see where a slow start goes.
  const [timeline, setTimeline] = useState<TimelineEntry[]>([]);
  const running = useRef<Running | null>(null);

  const upsert = useCallback((itemId: string, update: (previous: Utterance | undefined) => Utterance) => {
    setUtterances((list) => {
      const index = list.findIndex((u) => u.itemId === itemId);
      if (index === -1) return [...list, update(undefined)];
      const next = list.slice();
      next[index] = update(list[index]);
      return next;
    });
  }, []);

  const start = useCallback(
    async (options: { mode: Mode; language?: string; silenceMs: number; threshold: number }) => {
      if (running.current) return;
      setError(null);
      setState("starting");
      const startedAt = performance.now();
      setTimeline([]);
      const marked = new Set<string>();
      const mark = (label: string) => setTimeline((list) => [...list, { ms: Math.round(performance.now() - startedAt), label }]);
      const markOnce = (label: string) => {
        if (marked.has(label)) return;
        marked.add(label);
        mark(label);
      };

      // Audio that arrives before the server session is ready is dropped.
      let session: TranscriptionSession | undefined;
      let pauses: ReturnType<typeof createPauseDetector> | undefined;
      let mic: Mic | undefined;
      try {
        mic = await openMic({
          onMark: mark,
          onPcm: (pcm, rms) => {
            setLevel(rms);
            if (rms >= options.threshold) markOnce("first speech above the silence level");
            if (!session || !pauses) return;
            try {
              session.append(pcm);
            } catch {
              return; // session already closed
            }
            if (pauses.push(pcm)) {
              const committedAt = performance.now();
              session.commit().then(
                () => setLastLatencyMs(Math.round(performance.now() - committedAt)),
                () => {},
              );
            }
          },
        });
        const callbacks = {
          onDelta: (delta: string, itemId: string) => {
            markOnce("first text from server");
            upsert(itemId, (u) => ({ itemId, text: (u?.text ?? "") + delta, done: false }));
          },
          onTranscript: (text: string, itemId: string) => {
            markOnce("first text from server");
            upsert(itemId, () => ({ itemId, text, done: true }));
          },
          onError: (e: Error) => setError(e.message),
        };
        const opened = await speech.openTranscription(
          options.mode === "live"
            ? { mode: "live", sampleRate: mic.sampleRate, ...callbacks }
            : { mode: "utterance", sampleRate: mic.sampleRate, language: options.language, ...callbacks },
        );
        mark("server session ready");
        const detector = createPauseDetector({ sampleRate: mic.sampleRate, silenceMs: options.silenceMs, threshold: options.threshold });
        session = opened;
        pauses = detector;
        running.current = { mic, session: opened, hasPendingSpeech: () => detector.hasPendingSpeech };
        setState("listening");
      } catch (e) {
        void mic?.close();
        setError(describeError(e));
        setState("idle");
      }
    },
    [speech, upsert],
  );

  const stop = useCallback(async () => {
    const r = running.current;
    if (!r) return;
    running.current = null;
    setState("stopping");
    await r.mic.close();
    setLevel(0);
    // Committing pure silence makes the model invent a word, so only flush real speech.
    if (r.hasPendingSpeech()) {
      await r.session.end().catch((e: unknown) => setError(describeError(e)));
    } else {
      r.session.close();
    }
    setState("idle");
  }, []);

  useEffect(
    () => () => {
      const r = running.current;
      if (!r) return;
      void r.mic.close();
      r.session.close();
    },
    [],
  );

  return { state, utterances, level, lastLatencyMs, error, timeline, start, stop, clear: () => setUtterances([]) };
}
