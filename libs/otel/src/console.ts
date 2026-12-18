/**
 * The console bridge: `console.*` lines become OTLP log records, carrying the trace and span
 * that were active when they were written.
 *
 * Apps on the platform mostly log through `console` (module-host's `logError` does), and pino —
 * which `@hakeee/otel` instruments separately — is the exception. Without this bridge a failure
 * logged inside an operation reached Lantern only as devhost's file-parsed output, with no trace
 * id on it; with it, the line belongs to the span: in Lantern's trace view it shows under that
 * span, and in a log search its trace id links back.
 *
 * The original `console` call still runs, so a dev server's output file looks exactly as before.
 * Installed by `register` after the SDK starts; needs a logs provider (NodeSDK from
 * `OTEL_LOGS_EXPORTER=otlp`, which `configFrom` fills in) or the records go nowhere.
 */
import { context, logs, SeverityNumber, type Logger } from "@opentelemetry/api";
import { format } from "node:util";
import { clientStateOf, telemetryState } from "./state.js";

export type ConsoleLevel = "error" | "warn" | "info" | "log" | "debug" | "trace";

/** The console methods bridged, and the severity each writes at. */
const SEVERITIES: Record<ConsoleLevel, { number: SeverityNumber; text: string }> = {
  error: { number: SeverityNumber.ERROR, text: "ERROR" },
  warn: { number: SeverityNumber.WARN, text: "WARN" },
  info: { number: SeverityNumber.INFO, text: "INFO" },
  log: { number: SeverityNumber.INFO, text: "INFO" },
  debug: { number: SeverityNumber.DEBUG, text: "DEBUG" },
  trace: { number: SeverityNumber.TRACE, text: "TRACE" },
};

/** What a console can be: the real one, or a stand-in in tests. */
export type ConsoleLike = Pick<Console, ConsoleLevel>;

export interface ConsoleBridgeOptions {
  /** Where lines go: the global `console` unless said. */
  console?: ConsoleLike;
  /** The logger to emit through: the global provider's `@hakeee/otel` logger unless said. */
  logger?: Logger;
}

const MAX_BODY = 8000;
const MAX_STACK = 8000;

/** One `console.*` call as a log record's body and exception attributes (the first `Error` argument, if any). */
export function consoleRecord(args: readonly unknown[]): { body: string; attributes: Record<string, string> } {
  const body = format(...(args as never[])).slice(0, MAX_BODY);
  const error = args.find((a): a is Error => a instanceof Error);
  const attributes: Record<string, string> = {};
  if (error) {
    attributes["exception.type"] = error.name;
    attributes["exception.message"] = error.message.slice(0, 1000);
    if (error.stack) attributes["exception.stacktrace"] = error.stack.slice(0, MAX_STACK);
  }
  return { body, attributes };
}

/**
 * Sends every `console.*` line to OTLP as well as to the console itself. Returns how to undo it.
 * Emitting is guarded against itself: formatting an argument can run user getters, and the
 * exporter must never turn a log line into a log line forever.
 */
export function installConsoleBridge(options: ConsoleBridgeOptions = {}): () => void {
  const target = options.console ?? console;
  const logger = options.logger ?? logs.getLogger("@hakeee/otel");
  let emitting = false;
  const restore: (() => void)[] = [];
  for (const level of Object.keys(SEVERITIES) as ConsoleLevel[]) {
    const raw = target[level];
    const original = raw.bind(target);
    const wrapped = (...args: unknown[]) => {
      if (!emitting) {
        emitting = true;
        try {
          const { body, attributes } = consoleRecord(args);
          // The same state the spans carry (state.ts), so a line can be filtered by it on its own.
          const state = { ...clientStateOf(context.active()), ...telemetryState.get() };
          logger.emit({ severityNumber: SEVERITIES[level].number, severityText: SEVERITIES[level].text, body, attributes: { ...state, ...attributes } });
        } catch {
          // A bridge must never break the call it rides on.
        } finally {
          emitting = false;
        }
      }
      original(...(args as never[]));
    };
    target[level] = wrapped as ConsoleLike[ConsoleLevel];
    restore.push(() => {
      target[level] = raw;
    });
  }
  return () => {
    for (const undo of restore.reverse()) undo();
  };
}
