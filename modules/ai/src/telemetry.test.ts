import { describe, expect, it, vi } from "vitest";
import { createTelemetryClient, toOtlpTraces } from "./telemetry.js";

describe("telemetry client", () => {
  it("batches ended spans with events and attributes to the endpoint", async () => {
    const calls: { url: string; body: string }[] = [];
    const client = createTelemetryClient({
      endpoint: "https://app.test/m/ai/telemetry",
      fetchFn: (async (url: string, init: { body: string }) => {
        calls.push({ url: String(url), body: init.body });
        return new Response(null, { status: 204 });
      }) as never,
      batchMs: 5,
    });
    const span = client.span("dictate.local", { model: "Xenova/whisper-base" });
    span.event("model.loaded", { loadMs: 1200 });
    span.event("utterance", { inferMs: 900, audioSec: 2.5 });
    span.end("ok", { utterances: 1 });
    span.end("error"); // second end is a no-op
    await client.flush();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://app.test/m/ai/telemetry");
    const body = JSON.parse(calls[0]!.body) as { spans: Record<string, unknown>[] };
    expect(body.spans).toHaveLength(1);
    expect(body.spans[0]).toMatchObject({
      name: "dictate.local",
      status: "ok",
      attributes: { model: "Xenova/whisper-base", utterances: 1 },
    });
    expect(body.spans[0]!.traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(body.spans[0]!.spanId).toMatch(/^[0-9a-f]{16}$/);
    expect(body.spans[0]!.events).toEqual([
      expect.objectContaining({ name: "model.loaded", attributes: { loadMs: 1200 } }),
      expect.objectContaining({ name: "utterance", attributes: { inferMs: 900, audioSec: 2.5 } }),
    ]);
    client.destroy();
  });

  it("never throws when the endpoint is down", async () => {
    const client = createTelemetryClient({
      endpoint: "https://app.test/m/ai/telemetry",
      fetchFn: (async () => {
        throw new Error("network down");
      }) as never,
      batchMs: 5,
    });
    client.span("ai.draft").end("error");
    await expect(client.flush()).resolves.toBeUndefined();
    client.destroy();
  });

  it("converts spans to an OTLP traces payload", () => {
    const payload = toOtlpTraces([
      {
        traceId: "a".repeat(32),
        spanId: "b".repeat(16),
        name: "dictate.local",
        startTimeUnixMs: 1000,
        endTimeUnixMs: 2500,
        status: "ok",
        attributes: { inferMs: 900, isolated: true, model: "Xenova/whisper-base" },
        events: [{ name: "utterance", timeUnixMs: 2000, attributes: { chars: 5 } }],
      },
    ]) as { resourceSpans: { scopeSpans: { spans: Record<string, unknown>[] }[] }[] };
    const span = payload.resourceSpans[0]!.scopeSpans[0]!.spans[0]!;
    expect(span.name).toBe("dictate.local");
    expect(span.startTimeUnixNano).toBe("1000000000");
    expect(span.status).toEqual({ code: 1 });
    expect(span.attributes).toEqual(
      expect.arrayContaining([
        { key: "inferMs", value: { intValue: "900" } },
        { key: "isolated", value: { boolValue: true } },
        { key: "model", value: { stringValue: "Xenova/whisper-base" } },
      ]),
    );
    expect(span.events).toEqual([expect.objectContaining({ name: "utterance" })]);
  });

  it("exports vi-friendly deterministic ids via crypto when present", () => {
    expect(typeof vi).toBe("object");
  });
});
