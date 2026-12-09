/**
 * Tools a model can call: a name, a description, zod-typed parameters and
 * a `run` function. Shared by the realtime voice agent and the chat
 * client, so one definition works with both.
 */
import { toJSONSchema, type z } from "zod";

export interface ToolContext {
  /** Aborted when the turn is cancelled. */
  signal: AbortSignal;
  /** Reports partial output (e.g. a specialist model's streamed text) to the agent's `onEvent`. */
  progress(update: string): void;
}

export interface Tool<S extends z.ZodType = z.ZodType, R = unknown> {
  name: string;
  /** Tells the model what the tool does and when to use it. */
  description: string;
  parameters: S;
  /** Ask the user before running it (the agent's `confirm` hook decides). For anything with side effects. */
  confirm?: boolean;
  /** Returns the tool's result; it is sent to the model as JSON. A thrown error is sent as `{ error }`. */
  run(args: z.infer<S>, context: ToolContext): Promise<R> | R;
}

// `run` is declared as a method, so a Tool<SpecificSchema> is assignable here.
export type AnyTool = Tool<z.ZodType, unknown>;

/** Identity helper that infers `args` in `run` from the zod schema. */
export function defineTool<S extends z.ZodType, R>(tool: Tool<S, R>): Tool<S, R> {
  return tool;
}

/** The JSON Schema of a tool's parameters, as the OpenAI-style APIs expect it. */
export function toolParametersSchema(tool: AnyTool): Record<string, unknown> {
  const { $schema: _ignored, ...schema } = toJSONSchema(tool.parameters) as Record<string, unknown>;
  return schema;
}

export interface ToolCall {
  /** The server's call id, echoed back with the result. */
  id: string;
  name: string;
  /** The raw JSON string the model produced. */
  arguments: string;
}

export type ConfirmDecision =
  | boolean
  | {
      approved: false;
      /** Told to the model as the tool's error. */
      reason: string;
      /**
       * The user's own words, added to the conversation as their message
       * (e.g. "change it to seven first"). Small models act on a user
       * message far more reliably than on a request buried in a tool error.
       */
      userMessage?: string;
    };

export type ToolOutcome =
  | { status: "ok"; result: unknown }
  | { status: "unknown_tool" | "invalid_arguments" | "failed"; error: string }
  | { status: "declined"; error: string; userMessage?: string };

export interface ExecuteToolHooks {
  signal: AbortSignal;
  /** Called with the validated arguments before a `confirm: true` tool runs. Missing, such tools are declined. */
  confirm?: (call: ToolCall, args: unknown) => Promise<ConfirmDecision> | ConfirmDecision;
  /** Called once the arguments are valid (and confirmed, if needed), right before `run`. */
  onStart?: (args: unknown) => void;
  progress?: (update: string) => void;
}

/**
 * Validates a model's tool call, asks for confirmation if the tool needs
 * it, runs it, and never throws: every failure becomes an outcome the
 * model can read and recover from (e.g. retry with fixed arguments).
 */
export async function executeToolCall(tools: readonly AnyTool[], call: ToolCall, hooks: ExecuteToolHooks): Promise<ToolOutcome> {
  const tool = tools.find((t) => t.name === call.name);
  if (!tool) {
    return { status: "unknown_tool", error: `There is no tool named "${call.name}". Available: ${tools.map((t) => t.name).join(", ")}` };
  }

  let raw: unknown;
  try {
    raw = call.arguments.trim() === "" ? {} : JSON.parse(call.arguments);
  } catch {
    return { status: "invalid_arguments", error: `Arguments are not valid JSON: ${call.arguments}` };
  }
  const parsed = tool.parameters.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`).join("; ");
    return { status: "invalid_arguments", error: `Invalid arguments for ${tool.name}: ${issues}` };
  }

  if (tool.confirm) {
    const decision = hooks.confirm ? await hooks.confirm(call, parsed.data) : false;
    if (decision !== true) {
      if (typeof decision === "object") return { status: "declined", error: decision.reason, userMessage: decision.userMessage };
      return { status: "declined", error: "The user did not approve this action." };
    }
  }

  hooks.onStart?.(parsed.data);
  try {
    const result = await tool.run(parsed.data, { signal: hooks.signal, progress: hooks.progress ?? (() => {}) });
    return { status: "ok", result: result === undefined ? { ok: true } : result };
  } catch (error) {
    return { status: "failed", error: error instanceof Error ? error.message : String(error) };
  }
}

/** What the model gets back for a tool call. */
export function toolOutputForModel(outcome: ToolOutcome): string {
  return JSON.stringify(outcome.status === "ok" ? outcome.result : { error: outcome.error });
}
