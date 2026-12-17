import { afterEach, describe, expect, it, vi } from "vitest";
import { createModelSettings, fetchAvailableModels, resolveModel, type AvailableModel, type ModelSettingsStorage } from "./models.ts";

const mem = (): ModelSettingsStorage & { map: Map<string, string> } => {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
  };
};

const model = (id: string, modalities: string[], started?: boolean): AvailableModel => {
  const slash = id.indexOf("/");
  return { id, provider: id.slice(0, slash), model: id.slice(slash + 1), modalities, started };
};

const AVAILABLE: AvailableModel[] = [
  model("ollama/qwen3.5:9b", ["chat", "vision"], false),
  model("ollama/llama3.2:latest", ["chat"], true),
  model("ollama/nomic-embed-text:latest", ["embeddings"], false),
  model("llama/omni", ["chat", "audio"], true),
  model("llama/audio", ["audio"], false),
  model("whispercpp/ggml-large-v3-turbo-q5_0", ["audio"], true),
  model("colibri/qwen3.6-colibri", ["chat"], true),
];

describe("resolveModel", () => {
  it("honours an explicit per-app choice when it supports the task", () => {
    const settings = createModelSettings({ app: "demo", storage: mem() });
    settings.set("chat", "ollama/llama3.2:latest");
    expect(resolveModel({ task: "chat", available: AVAILABLE, settings })?.id).toBe("ollama/llama3.2:latest");
  });

  it("ignores a stale choice that is no longer available or lacks the modality", () => {
    const settings = createModelSettings({ app: "demo", storage: mem() });
    settings.set("chat", "ollama/gone:latest");
    settings.set("audio", "ollama/llama3.2:latest"); // text-only: cannot do audio
    expect(resolveModel({ task: "chat", available: AVAILABLE, settings })?.id).toBe("colibri/qwen3.6-colibri");
    expect(resolveModel({ task: "audio", available: AVAILABLE, settings })?.id).toBe("llama/omni");
  });

  it("auto-picks by task: started first, modality-filtered", () => {
    expect(resolveModel({ task: "chat", available: AVAILABLE })?.id).toBe("colibri/qwen3.6-colibri");
    // llama-omni is the default audio engine when present (fastest measured).
    expect(resolveModel({ task: "transcribe", available: AVAILABLE })?.id).toBe("llama/omni");
    expect(resolveModel({ task: "audio", available: AVAILABLE })?.id).toBe("llama/omni");
    expect(resolveModel({ task: "embed", available: AVAILABLE })?.id).toBe("ollama/nomic-embed-text:latest");
    expect(resolveModel({ task: "vision", available: AVAILABLE })?.id).toBe("ollama/qwen3.5:9b");
  });

  it("accepts a plain choices record and custom defaults", () => {
    const hit = resolveModel({
      task: "chat",
      available: AVAILABLE,
      settings: { chat: "llama/omni" },
      defaults: ["ollama/*"],
    });
    expect(hit?.id).toBe("llama/omni");
    const byDefaults = resolveModel({ task: "chat", available: AVAILABLE, defaults: ["ollama/llama3.2"] });
    expect(byDefaults?.id).toBe("ollama/llama3.2:latest");
  });

  it("returns null when nothing supports the task", () => {
    expect(resolveModel({ task: "audio", available: [model("ollama/llama3.2:latest", ["chat"], true)] })).toBeNull();
    expect(resolveModel({ task: "chat", available: [] })).toBeNull();
  });
});

describe("createModelSettings", () => {
  it("persists choices per app in the injected storage", () => {
    const storage = mem();
    const a = createModelSettings({ app: "ebba", storage });
    a.set("chat", "colibri/qwen3.6-colibri");
    a.set("transcribe", "llama/omni");
    const b = createModelSettings({ app: "ebba", storage });
    expect(b.get("chat")).toBe("colibri/qwen3.6-colibri");
    expect(b.choices()).toEqual({ chat: "colibri/qwen3.6-colibri", transcribe: "llama/omni" });
    const other = createModelSettings({ app: "other", storage });
    expect(other.get("chat")).toBeNull();
  });

  it("set(task, null) resets to auto", () => {
    const settings = createModelSettings({ app: "demo", storage: mem() });
    settings.set("embed", "ollama/nomic-embed-text:latest");
    settings.set("embed", null);
    expect(settings.get("embed")).toBeNull();
    expect(settings.choices()).toEqual({});
  });

  it("tolerates corrupt stored JSON", () => {
    const storage = mem();
    storage.setItem("ai-kit:model-settings:demo", "{nope");
    const settings = createModelSettings({ app: "demo", storage });
    expect(settings.choices()).toEqual({});
    settings.set("chat", "llama/omni");
    expect(settings.get("chat")).toBe("llama/omni");
  });
});

describe("fetchAvailableModels", () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("normalizes a router-shaped /v1/models response", async () => {
    globalThis.fetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            object: "list",
            data: [
              { id: "ollama/qwen3.5:9b", owned_by: "ollama", started: false, modalities: ["chat", "vision"] },
              { id: "llama/omni", owned_by: "llama", started: true, modalities: ["chat", "audio"] },
            ],
          }),
          { status: 200 },
        ),
    ) as unknown as typeof fetch;
    const models = await fetchAvailableModels("https://ai.dev.hakeee.cc");
    expect(models).toEqual([
      { id: "ollama/qwen3.5:9b", provider: "ollama", model: "qwen3.5:9b", modalities: ["chat", "vision"], started: false },
      { id: "llama/omni", provider: "llama", model: "omni", modalities: ["chat", "audio"], started: true },
    ]);
  });

  it("normalizes a plain llama.cpp router response (architecture modalities, status)", async () => {
    globalThis.fetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            data: [
              { id: "audio", owned_by: "llamacpp", status: { value: "unloaded" }, architecture: { input_modalities: ["text", "audio"] } },
              { id: "decider", owned_by: "llamacpp", status: { value: "loaded" }, architecture: { input_modalities: ["text", "image", "video"] } },
            ],
          }),
          { status: 200 },
        ),
    ) as unknown as typeof fetch;
    const models = await fetchAvailableModels("http://127.0.0.1:9931");
    expect(models[0]).toMatchObject({ provider: "llamacpp", model: "audio", started: false });
    expect(models[0]?.modalities).toContain("audio");
    expect(models[1]?.modalities).toContain("vision");
  });

  it("throws on HTTP errors and malformed bodies", async () => {
    globalThis.fetch = vi.fn(async () => new Response("nope", { status: 503 })) as unknown as typeof fetch;
    await expect(fetchAvailableModels("http://127.0.0.1:9")).rejects.toThrow(/503/);
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ nope: true }), { status: 200 })) as unknown as typeof fetch;
    await expect(fetchAvailableModels("http://127.0.0.1:9")).rejects.toThrow(/data\[\]/);
  });
});
