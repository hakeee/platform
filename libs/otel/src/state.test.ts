import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { context, defaultTextMapGetter, defaultTextMapSetter, propagation, ROOT_CONTEXT, SpanKind, trace } from "@opentelemetry/api";
import { W3CBaggagePropagator } from "@opentelemetry/core";
import { AlwaysOffSampler, AlwaysOnSampler, InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { clientStateOf, StateBaggagePropagator, StateSampler, TelemetryState, telemetryState } from "./state.js";

describe("TelemetryState", () => {
  it("keeps the instance's current values under app., removing null ones and ignoring bad keys", () => {
    const state = new TelemetryState();
    state.set({ "vault.unlocked": false, "app.session.logged_in": true, "page kind": "x", mode: "a".repeat(200) });
    expect(state.get()).toEqual({ "app.vault.unlocked": false, "app.session.logged_in": true, "app.mode": "a".repeat(128) });
    state.set({ "vault.unlocked": null, mode: undefined });
    expect(state.get()).toEqual({ "app.session.logged_in": true });
  });

  it("holds at most 16 values, still updating the ones it has", () => {
    const state = new TelemetryState();
    state.set(Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`k${i}`, i])));
    expect(Object.keys(state.get())).toHaveLength(16);
    state.set({ k0: "changed", k19: 1 });
    expect(state.get()["app.k0"]).toBe("changed");
    expect(state.get()["app.k19"]).toBeUndefined();
  });

  it("is one per process, even across copies of the package", () => {
    expect((globalThis as Record<symbol, unknown>)[Symbol.for("@hakeee/otel.state")]).toBe(telemetryState);
  });
});

describe("baggage", () => {
  const w3c = new W3CBaggagePropagator();
  const headersOf = (ctx = ROOT_CONTEXT, propagate = true, state = new TelemetryState()) => {
    const headers: Record<string, string> = {};
    new StateBaggagePropagator({ propagate, state }, w3c).inject(ctx, headers, defaultTextMapSetter);
    return headers;
  };

  it("sends the instance's state when told to, and nothing else", () => {
    const state = new TelemetryState();
    state.set({ "vault.unlocked": false, "session.logged_in": true });
    expect(headersOf(ROOT_CONTEXT, true, state)).toEqual({ baggage: "app.vault.unlocked=false,app.session.logged_in=true" });
    expect(headersOf(ROOT_CONTEXT, false, state)).toEqual({});
    // A caller's state isn't passed further.
    const fromCaller = propagation.setBaggage(ROOT_CONTEXT, propagation.createBaggage({ "app.x": { value: "1" } }));
    expect(headersOf(fromCaller, true, new TelemetryState())).toEqual({});
  });

  it("takes in only app state, at most 16 entries, values cut", () => {
    const header = ["user.id=42", "app.vault.unlocked=false", `app.long=${"b".repeat(300)}`, ...Array.from({ length: 20 }, (_, i) => `app.n${i}=${i}`)].join(
      ",",
    );
    const ctx = new StateBaggagePropagator({ propagate: false }, w3c).extract(ROOT_CONTEXT, { baggage: header }, defaultTextMapGetter);
    const attributes = clientStateOf(ctx);
    expect(attributes["client.app.vault.unlocked"]).toBe("false");
    expect(attributes["client.user.id"]).toBeUndefined();
    expect(attributes["client.app.long"]).toHaveLength(128);
    expect(Object.keys(attributes)).toHaveLength(16);
  });
});

describe("StateSampler", () => {
  const exporter = new InMemorySpanExporter();
  const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })], sampler: new StateSampler(new AlwaysOnSampler()) });
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  beforeEach(() => {
    exporter.reset();
    telemetryState.clear();
  });
  afterAll(async () => {
    await provider.shutdown();
    context.disable();
  });

  it("puts this instance's state and what the caller sent on every span", async () => {
    telemetryState.set({ "jobs.paused": true });
    const fromBrowser = propagation.setBaggage(ROOT_CONTEXT, propagation.createBaggage({ "app.vault.unlocked": { value: "false" } }));
    const tracer = provider.getTracer("test");
    context.with(fromBrowser, () => {
      const request = tracer.startSpan("POST /m/notes/rpc/:op", { kind: SpanKind.SERVER });
      context.with(trace.setSpan(context.active(), request), () => tracer.startSpan("SELECT notes_note").end());
      request.end();
    });
    await provider.forceFlush();
    const spans = exporter.getFinishedSpans();
    expect(spans).toHaveLength(2);
    for (const span of spans) expect(span.attributes).toMatchObject({ "app.jobs.paused": true, "client.app.vault.unlocked": "false" });
  });

  it("decides like the sampler it wraps", () => {
    const off = new StateSampler(new AlwaysOffSampler());
    expect(off.shouldSample(ROOT_CONTEXT, "t", "n", SpanKind.INTERNAL, {}, []).attributes).toBeUndefined();
    expect(off.toString()).toBe("StateSampler{AlwaysOffSampler}");
  });
});
