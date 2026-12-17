/**
 * Available-model discovery and per-app model settings: the selector
 * logic every app needs so model choice is a setting, not a constant
 * scattered through call sites.
 *
 * Flow: `fetchAvailableModels(routerUrl)` lists what the local router
 * (Repo Atlas's ai-router, or any OpenAI-compatible server) can serve
 * right now. `createModelSettings({ app })` persists each app's chosen
 * model per task ("auto" = let the defaults decide) — localStorage in
 * the browser, an in-memory store elsewhere; nothing touches disk
 * (see diskGuard.test.ts). `resolveModel` turns (task, available,
 * settings, defaults) into the one model to call: explicit choice if
 * still available and modality-capable, else preference patterns,
 * else the first started model that fits the task.
 *
 * Nothing here knows about any specific app: an app supplies its name
 * (settings namespace) and renders its own selector UI from
 * `AvailableModel[]` + `ModelSettings`.
 */

export type ModelTask = "chat" | "vision" | "audio" | "transcribe" | "embed";

export interface AvailableModel {
  /** Router-style id: "ollama/qwen3.5:9b", "llama/omni", "colibri/qwen3.6-colibri". */
  id: string;
  /** Id prefix before the first "/", or the server's owned_by, else "unknown". */
  provider: string;
  /** Everything after the first "/" in `id` (the upstream model id). */
  model: string;
  /** Any of "chat" | "vision" | "audio" | "embeddings" (plus unknowns kept verbatim). */
  modalities: string[];
  /** False when the server can load it on demand but it is not running yet. */
  started?: boolean;
}

export interface ModelSettingsStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface ModelSettings {
  /** The app's explicit choice for a task, or null for "auto". */
  get(task: ModelTask): string | null;
  /** Persist a choice; null resets the task to "auto". */
  set(task: ModelTask, modelId: string | null): void;
  /** All explicit choices, keyed by task. */
  choices(): Partial<Record<ModelTask, string>>;
}

export const DEFAULT_MODEL_PREFERENCES: Record<ModelTask, string[]> = {
  chat: ["colibri/*", "llama/*", "ollama/qwen3.5:9b", "ollama/llama3.1:8b", "ollama/qwen3.5:4b", "ollama/llama3.2", "ollama/*"],
  vision: ["ollama/qwen3.5:9b", "ollama/qwen3.5:35b-a3b", "ollama/qwen3.5:4b", "colibri/*", "llama/*", "ollama/*"],
  audio: ["llama/omni", "whispercpp/*", "whisper/*", "llama/audio", "colibri/*", "llama/*"],
  transcribe: ["llama/omni", "whispercpp/*", "whisper/*", "llama/audio", "colibri/*", "llama/*"],
  embed: ["ollama/nomic-embed-text", "ollama/*", "llama/*"],
};

const memoryStorage = (): ModelSettingsStorage => {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
  };
};

function defaultStorage(): ModelSettingsStorage {
  try {
    const ls = (globalThis as { localStorage?: ModelSettingsStorage }).localStorage;
    if (ls && typeof ls.getItem === "function") {
      // Access can throw in locked-down contexts; probe once.
      ls.getItem("ai-kit:probe");
      return ls;
    }
  } catch {
    /* fall through to memory */
  }
  return memoryStorage();
}

export function createModelSettings(config: {
  /** Namespace for this app's choices, e.g. "ebba" or "repo-atlas-demo". */
  app: string;
  storage?: ModelSettingsStorage;
  /** Defaults to `ai-kit:model-settings:<app>`. */
  storageKey?: string;
}): ModelSettings {
  const storage = config.storage ?? defaultStorage();
  const key = config.storageKey ?? `ai-kit:model-settings:${config.app}`;
  const load = (): Partial<Record<ModelTask, string>> => {
    try {
      const raw = storage.getItem(key);
      if (!raw) return {};
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (!parsed || typeof parsed !== "object") return {};
      const out: Partial<Record<ModelTask, string>> = {};
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === "string" && v) out[k as ModelTask] = v;
      }
      return out;
    } catch {
      return {};
    }
  };
  const save = (choices: Partial<Record<ModelTask, string>>) => {
    try {
      storage.setItem(key, JSON.stringify(choices));
    } catch {
      /* private mode: keep in-memory only */
    }
  };
  return {
    get: (task) => load()[task] ?? null,
    set: (task, modelId) => {
      const next = load();
      if (modelId) next[task] = modelId;
      else delete next[task];
      save(next);
    },
    choices: () => load(),
  };
}

export function modelSupportsTask(model: AvailableModel, task: ModelTask): boolean {
  const mods = model.modalities.length ? model.modalities : ["chat"];
  switch (task) {
    case "chat":
      return mods.includes("chat");
    case "vision":
      return mods.includes("vision");
    case "audio":
      return mods.includes("audio");
    case "transcribe":
      return mods.includes("audio");
    case "embed":
      return mods.includes("embeddings");
  }
}

function patternMatches(pattern: string, model: AvailableModel): boolean {
  const slash = pattern.indexOf("/");
  if (slash < 0) return model.model.includes(pattern) || model.id.includes(pattern);
  const pProv = pattern.slice(0, slash);
  const pModel = pattern.slice(slash + 1);
  if (pProv !== "*" && pProv !== model.provider) return false;
  return pModel === "*" || model.model === pModel || model.model.includes(pModel);
}

export function resolveModel(args: {
  task: ModelTask;
  available: readonly AvailableModel[];
  /** A ModelSettings instance, a plain choices record, or null for auto-only. */
  settings?: ModelSettings | Partial<Record<ModelTask, string>> | null;
  /** Preference patterns for the task; defaults to DEFAULT_MODEL_PREFERENCES[task]. */
  defaults?: readonly string[];
}): AvailableModel | null {
  const pool = args.available.filter((m) => modelSupportsTask(m, args.task));
  if (!pool.length) return null;
  const settings = args.settings;
  const choice = settings
    ? typeof (settings as ModelSettings).get === "function"
      ? (settings as ModelSettings).get(args.task)
      : ((settings as Partial<Record<ModelTask, string>>)[args.task] ?? null)
    : null;
  if (choice) {
    const hit = pool.find((m) => m.id === choice);
    if (hit) return hit;
  }
  const patterns = args.defaults ?? DEFAULT_MODEL_PREFERENCES[args.task];
  for (const pattern of patterns) {
    const hit = pool.find((m) => m.started && patternMatches(pattern, m)) ?? pool.find((m) => patternMatches(pattern, m));
    if (hit) return hit;
  }
  return pool.find((m) => m.started) ?? pool[0] ?? null;
}

function modalitiesFromEntry(entry: Record<string, unknown>): string[] {
  const rawMods = entry.modalities ?? entry.input_modalities;
  if (Array.isArray(rawMods) && rawMods.length) return rawMods.map(String);
  const arch = entry.architecture as Record<string, unknown> | undefined;
  const archInputs = arch?.input_modalities;
  if (Array.isArray(archInputs) && archInputs.length) {
    const mods = archInputs.map(String).filter((m) => m === "text" || m === "image" || m === "audio" || m === "video");
    return mods.map((m) => (m === "text" ? "chat" : m === "image" || m === "video" ? "vision" : m));
  }
  const caps = Array.isArray(entry.capabilities) ? entry.capabilities.map(String) : [];
  const mods: string[] = [];
  if (caps.includes("completion") || caps.includes("chat") || !caps.length) mods.push("chat");
  if (caps.includes("vision")) mods.push("vision");
  if (caps.includes("audio")) mods.push("audio");
  if (caps.includes("embedding") && !caps.includes("completion")) mods.push("embeddings");
  return mods;
}

/**
 * List what a server can serve, via GET {baseUrl}/v1/models. Works
 * against the AI router (ids already provider-prefixed, with
 * modalities/started) and plain OpenAI-compatible servers (llama.cpp,
 * Colibri) alike.
 */
export async function fetchAvailableModels(baseUrl: string, options: { signal?: AbortSignal } = {}): Promise<AvailableModel[]> {
  const base = baseUrl.replace(/\/+$/, "");
  const response = await fetch(`${base}/v1/models`, options.signal ? { signal: options.signal } : undefined);
  if (!response.ok) throw new Error(`GET ${base}/v1/models answered HTTP ${response.status}`);
  const body = (await response.json()) as { data?: unknown };
  if (!Array.isArray(body?.data)) throw new Error(`GET ${base}/v1/models: no data[] list in response`);
  const out: AvailableModel[] = [];
  for (const raw of body.data as Record<string, unknown>[]) {
    const rawId = typeof raw?.id === "string" ? raw.id : "";
    if (!rawId) continue;
    const slash = rawId.indexOf("/");
    const provider = slash > 0 ? rawId.slice(0, slash) : typeof raw.owned_by === "string" && raw.owned_by ? raw.owned_by : "unknown";
    const model = slash > 0 ? rawId.slice(slash + 1) : rawId;
    const id = slash > 0 ? rawId : `${provider}/${rawId}`;
    const status = (raw.status as Record<string, unknown> | undefined)?.value;
    out.push({
      id,
      provider,
      model,
      modalities: modalitiesFromEntry(raw),
      started: typeof raw.started === "boolean" ? raw.started : typeof status === "string" ? status === "loaded" : undefined,
    });
  }
  return out;
}
