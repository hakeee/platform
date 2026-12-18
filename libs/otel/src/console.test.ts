import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { context, logs, propagation, SeverityNumber, trace } from "@opentelemetry/api";
import { InMemoryLogRecordExporter, LoggerProvider, SimpleLogRecordProcessor } from "@opentelemetry/sdk-logs";
import { TracerProvider } from "@opentelemetry/sdk-trace";
import { afterAll, describe, expect, it } from "vitest";
import { installConsoleBridge, type ConsoleLike } from "./console.js";
import { telemetryState } from "./state.js";

const exporter = new InMemoryLogRecordExporter();
const loggerProvider = new LoggerProvider({ processors: [new SimpleLogRecordProcessor({ exporter })] });
const tracerProvider = new TracerProvider({ spanProcessors: [] });
context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
trace.setGlobalTracerProvider(tracerProvider);
logs.setGlobalLoggerProvider(loggerProvider);

afterAll(async () => {
  await loggerProvider.shutdown();
  await tracerProvider.shutdown();
  logs.disable();
  trace.disable();
  context.disable();
});

/** A console that remembers what the real one would have printed. */
function fakeConsole() {
  const printed: [string, unknown[]][] = [];
  const make =
    (level: string) =>
    (...args: unknown[]) =>
      printed.push([level, args]);
  const fake: ConsoleLike = { error: make("error"), warn: make("warn"), info: make("info"), log: make("log"), debug: make("debug"), trace: make("trace") };
  return { fake, printed };
}

describe("installConsoleBridge", () => {
  it("sends console lines as log records on the active span, and still prints them", async () => {
    const { fake } = fakeConsole();
    const undo = installConsoleBridge({ console: fake });
    const tracer = trace.getTracer("test");
    await tracer.startActiveSpan("op", async (span) => {
      const error = new Error("boom");
      fake.error("module-host: people.get failed", error);
      fake.warn("careful");
      span.end();
      await loggerProvider.forceFlush();
      const records = exporter.getFinishedLogRecords();
      expect(records).toHaveLength(2);
      const [first, second] = records;
      expect(first!.severityNumber).toBe(SeverityNumber.ERROR);
      expect(first!.severityText).toBe("ERROR");
      expect(String(first!.body)).toContain("module-host: people.get failed");
      expect(String(first!.body)).toContain("boom");
      expect(first!.attributes["exception.type"]).toBe("Error");
      expect(first!.attributes["exception.message"]).toBe("boom");
      expect(String(first!.attributes["exception.stacktrace"])).toContain("boom");
      expect(first!.spanContext?.traceId).toBe(span.spanContext().traceId);
      expect(first!.spanContext?.spanId).toBe(span.spanContext().spanId);
      expect(second!.severityText).toBe("WARN");
      expect(second!.spanContext?.traceId).toBe(span.spanContext().traceId);
    });
    undo();
  });

  it("formats placeholders, maps levels, and records lines outside a span with no trace", async () => {
    const { fake, printed } = fakeConsole();
    const before = exporter.getFinishedLogRecords().length;
    const undo = installConsoleBridge({ console: fake });
    fake.log("hello %s", "world");
    fake.debug("details");
    undo();
    await loggerProvider.forceFlush();
    const records = exporter.getFinishedLogRecords().slice(before);
    expect(records.map((r) => [r.severityText, String(r.body), r.spanContext])).toEqual([
      ["INFO", "hello world", undefined],
      ["DEBUG", "details", undefined],
    ]);
    // The console itself still got the lines, with their arguments untouched.
    expect(printed).toEqual([
      ["log", ["hello %s", "world"]],
      ["debug", ["details"]],
    ]);
  });

  it("puts the app's state on each line, the caller's from baggage too", async () => {
    const { fake } = fakeConsole();
    const before = exporter.getFinishedLogRecords().length;
    const undo = installConsoleBridge({ console: fake });
    telemetryState.set({ "vault.unlocked": false });
    const fromBrowser = propagation.setBaggage(context.active(), propagation.createBaggage({ "app.session.logged_in": { value: "true" } }));
    context.with(fromBrowser, () => fake.error("refused"));
    telemetryState.clear();
    undo();
    await loggerProvider.forceFlush();
    const [record] = exporter.getFinishedLogRecords().slice(before);
    expect(record!.attributes).toMatchObject({ "app.vault.unlocked": false, "client.app.session.logged_in": "true" });
  });

  it("never recurses into itself, and restores the console it was given", () => {
    const { fake, printed } = fakeConsole();
    const noisy = {
      emit: () => fake.log("from inside emit"),
      enabled: () => true,
    } as never;
    const original = fake.log;
    const undo = installConsoleBridge({ console: fake, logger: noisy });
    fake.log("outer");
    expect(printed.map(([level, args]) => args[0])).toEqual(["from inside emit", "outer"]);
    undo();
    expect(fake.log).toBe(original);
    fake.log("after undo");
    expect(printed.at(-1)).toEqual(["log", ["after undo"]]);
  });

  it("survives a logger that throws", () => {
    const { fake, printed } = fakeConsole();
    const broken = {
      emit: () => {
        throw new Error("exporter down");
      },
      enabled: () => true,
    } as never;
    const undo = installConsoleBridge({ console: fake, logger: broken });
    expect(() => fake.error("still printed")).not.toThrow();
    undo();
    expect(printed).toEqual([["error", ["still printed"]]]);
  });
});
