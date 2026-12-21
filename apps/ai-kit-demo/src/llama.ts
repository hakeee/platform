import { useCallback, useEffect, useState } from "react";

// Same origin; Vite proxies /llama to `llama serve` (see vite.config.ts).
export const LLAMA_BASE = `${location.origin}/llama`;

// Same origin; Vite proxies /brain to BRAIN_URL (a bigger chat model, see vite.config.ts).
export const BRAIN_BASE = `${location.origin}/brain`;

/** Preset names from packages/ai-kit/models.ini. */
export const MODELS = {
  omni: "omni",
  vision: "vision",
  thinker: "thinker",
  decider: "decider",
  audio: "audio",
} as const;

export const MODEL_INFO: Record<string, { label: string; role: string }> = {
  omni: { label: "LFM3-Omni-2B", role: "Front end: voice, text, tools" },
  vision: { label: "LFM3-VL-2B", role: "Images (thinks first)" },
  thinker: { label: "LFM3-1.7B", role: "Reasoning (thinks first)" },
  decider: { label: "d1-2B", role: "Decisions and confirmations" },
  audio: { label: "LFM3-Audio-2B", role: "Speech only" },
};

export interface Brain {
  state: "checking" | "up" | "down";
  /** The model id the server reports. */
  model?: string;
  /** A readable name, e.g. "Qwen3.6-35B-A3B". */
  label: string;
}

/**
 * Polls the brain server's model list (`GET /v1/models`) and picks its
 * first model.
 */
export function useBrain(intervalMs = 5000): Brain {
  const [brain, setBrain] = useState<Brain>({ state: "checking", label: "Brain" });
  useEffect(() => {
    let stopped = false;
    const check = async () => {
      try {
        const response = await fetch(`${BRAIN_BASE}/v1/models`);
        if (!response.ok) throw new Error(String(response.status));
        const data = (await response.json()) as { data?: { id: string }[]; models?: { name?: string; description?: string }[] };
        const model = data.data?.[0]?.id;
        if (!model) throw new Error("no models");
        // colibri describes its model ("Qwen3.6-35B-A3B, served by colibri"); otherwise show the id.
        const label = data.models?.[0]?.description?.split(",")[0]?.trim() || model;
        if (!stopped) setBrain({ state: "up", model, label });
      } catch {
        if (!stopped) setBrain((b) => ({ ...b, state: "down" }));
      }
    };
    void check();
    const timer = setInterval(check, intervalMs);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [intervalMs]);
  return brain;
}

export type ModelStatus = "loaded" | "loading" | "unloaded" | "sleeping" | "downloading" | "failed" | "unknown";

export interface RouterModel {
  id: string;
  status: ModelStatus;
  inputs: string[];
}

type ModelsResponse = {
  data?: {
    id: string;
    status?: { value?: string; failed?: boolean };
    architecture?: { input_modalities?: string[] };
  }[];
};

/**
 * Polls the router's model list. `server` is 'down' when nothing answers,
 * and 'single' when the server runs one model (no router), in which case
 * model names in requests are ignored.
 */
export function useRouterModels(intervalMs = 3000) {
  const [models, setModels] = useState<RouterModel[]>([]);
  const [server, setServer] = useState<"checking" | "router" | "single" | "down">("checking");

  const refresh = useCallback(async () => {
    try {
      const response = await fetch(`${LLAMA_BASE}/models`);
      if (!response.ok) throw new Error(String(response.status));
      const data = (await response.json()) as ModelsResponse;
      const list = (data.data ?? []).map((m) => ({
        id: m.id,
        status: (m.status?.failed ? "failed" : (m.status?.value ?? "unknown")) as ModelStatus,
        inputs: m.architecture?.input_modalities ?? [],
      }));
      setModels(list);
      setServer(list.some((m) => m.id === MODELS.omni) ? "router" : "single");
    } catch {
      setServer("down");
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = setInterval(refresh, intervalMs);
    return () => clearInterval(timer);
  }, [refresh, intervalMs]);

  const setLoaded = useCallback(
    async (id: string, load: boolean) => {
      await fetch(`${LLAMA_BASE}/models/${load ? "load" : "unload"}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: id }),
      });
      void refresh();
    },
    [refresh],
  );

  return { models, server, setLoaded };
}

/** Reads a File as a data URL (for images sent to vision models). */
export function readAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

export async function sampleImage(name: string): Promise<string> {
  const response = await fetch(`/samples/${name}`);
  return readAsDataUrl(await response.blob());
}
