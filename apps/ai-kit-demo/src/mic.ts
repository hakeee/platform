import { float32ToPcm16 } from "@hakeee/ai-kit/speech";

export interface Mic {
  sampleRate: number;
  close(): Promise<void>;
}

export interface MicOptions {
  /** Every 100 ms: the samples as PCM16, and their RMS level (0..1). */
  onPcm: (pcm: Int16Array, rms: number) => void;
  /** Startup steps, to see where a slow start goes. */
  onMark?: (label: string) => void;
}

/**
 * Mic → AudioWorklet → PCM16 batches. The context runs at the device's
 * own rate (Firefox refuses to connect a mic to a context at another
 * rate), and the server resamples.
 */
export async function openMic({ onPcm, onMark = () => {} }: MicOptions): Promise<Mic> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  let context: AudioContext | undefined;
  try {
    const track = stream.getAudioTracks()[0];
    onMark(`mic granted: ${track?.label || "unnamed"} (${track?.getSettings().sampleRate ?? "?"} Hz)`);
    context = new AudioContext();
    const ctx = context;
    ctx.onstatechange = () => onMark(`audio context ${ctx.state}`);
    onMark(`audio context created: ${ctx.state}, ${ctx.sampleRate} Hz`);
    // A context made after an await can start suspended (autoplay rules); nothing flows until it resumes.
    await ctx.resume();
    await ctx.audioWorklet.addModule("/pcm-tap.js");
    onMark("worklet loaded");

    let first = true;
    const tap = new AudioWorkletNode(ctx, "pcm-tap");
    tap.port.onmessage = (event: MessageEvent<Float32Array>) => {
      if (event.data.length === 0) return;
      if (first) {
        first = false;
        onMark("first audio from mic");
      }
      let sum = 0;
      for (const s of event.data) sum += s * s;
      onPcm(float32ToPcm16(event.data), Math.sqrt(sum / event.data.length));
    };
    ctx.createMediaStreamSource(stream).connect(tap);
    // The tap writes no output, so this plays silence; it keeps the node pulled by the graph.
    tap.connect(ctx.destination);

    return {
      sampleRate: ctx.sampleRate,
      async close() {
        tap.port.onmessage = null;
        stream.getTracks().forEach((t) => t.stop());
        await ctx.close();
      },
    };
  } catch (e) {
    stream.getTracks().forEach((t) => t.stop());
    void context?.close();
    throw e;
  }
}
