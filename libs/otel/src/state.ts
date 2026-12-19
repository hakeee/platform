/**
 * The app's state as telemetry sees it: a few current values of this instance (a browser tab, a
 * server process) such as "logged in" or "vault unlocked", on every span it starts, so a viewer can
 * filter and group by them (`attr.app.vault.unlocked=false status=Error`).
 *
 *   import { telemetryState } from "@hakeee/otel/web";
 *   telemetryState.set({ "session.logged_in": true, "vault.unlocked": false });
 *
 * Keys get the `app.` prefix (`app.vault.unlocked`); `null` or `undefined` removes one. It's the
 * instance's state, not a request's: what was true when the span started.
 *
 * OpenTelemetry baggage carries it across a process boundary. The browser sends its state with
 * every call to its own server (module-host's web calls inject the `baggage` header), and the
 * server's spans record what the client said as `client.app.*`: claimed, not checked, so never
 * a reason to allow anything, and kept apart from what the server knows itself. Only `app.*`
 * entries are taken in, at most 16, each value cut to 128 characters. A server doesn't pass its own
 * state on unless told to (`propagate`): its outgoing calls mostly go to other parties
 * (ClickHouse, a model server, an API).
 *
 * State is sent in a header and kept with every span: coarse values only (yes/no, a mode, a page
 * kind), never ids, names or anything personal.
 */
import {
  context as contextApi,
  propagation,
  type Attributes,
  type Context,
  type Link,
  type SpanKind,
  type TextMapGetter,
  type TextMapPropagator,
  type TextMapSetter,
} from "@opentelemetry/api";
// Types only: browsers load the SDK lazily (web.ts), and this file comes with `telemetryState`.
import type { Sampler, SamplingResult } from "@opentelemetry/sdk-trace";

/** `SamplingDecision.NOT_RECORD`, without importing the SDK for one number. */
const NOT_RECORD = 0;

export const STATE_PREFIX = "app.";
export const CLIENT_PREFIX = "client.";
export const MAX_ENTRIES = 16;
export const MAX_VALUE = 128;
const KEY = /^[a-z0-9_.-]{1,64}$/i;

export type StateValue = string | number | boolean;

/** The current values, as span attributes (`app.<key>`). */
export class TelemetryState {
  private values = new Map<string, StateValue>();

  /** Sets (or, with `null`/`undefined`, removes) values; keys without `app.` get it. Bad keys are ignored. */
  set(values: Readonly<Record<string, StateValue | null | undefined>>): void {
    for (const [raw, value] of Object.entries(values)) {
      const key = raw.startsWith(STATE_PREFIX) ? raw : `${STATE_PREFIX}${raw}`;
      if (!KEY.test(key)) continue;
      if (value === null || value === undefined) this.values.delete(key);
      else if (this.values.has(key) || this.values.size < MAX_ENTRIES) this.values.set(key, typeof value === "string" ? value.slice(0, MAX_VALUE) : value);
    }
  }

  clear(): void {
    this.values.clear();
  }

  get(): Attributes {
    return Object.fromEntries(this.values);
  }
}

/**
 * This tab's or process's state, shared by the app, the SDK and the propagator: kept on `globalThis`, so two
 * copies of this package in one app still mean one state.
 */
export const telemetryState: TelemetryState = ((globalThis as { [k: symbol]: TelemetryState })[Symbol.for("@hakeee/otel.state")] ??= new TelemetryState());

/** What a caller said about its state, from the context's baggage, as `client.app.*` attributes. */
export function clientStateOf(ctx: Context): Attributes {
  const baggage = propagation.getBaggage(ctx);
  if (!baggage) return {};
  const out: Attributes = {};
  let n = 0;
  for (const [key, entry] of baggage.getAllEntries()) {
    if (!key.startsWith(STATE_PREFIX) || !KEY.test(key) || n++ >= MAX_ENTRIES) continue;
    out[`${CLIENT_PREFIX}${key}`] = entry.value.slice(0, MAX_VALUE);
  }
  return out;
}

/**
 * A sampler that decides like `delegate` and adds the state to every span it lets through: the
 * instance's own (`app.*`) and what the caller sent as baggage (`client.app.*`). Attributes are
 * how a sampler may shape a span at its start, and unlike a span processor it doesn't make
 * NodeSDK drop the exporters it builds from the environment.
 */
export class StateSampler implements Sampler {
  // Plain fields, not parameter properties: apps type-check this source with erasableSyntaxOnly.
  private readonly delegate: Sampler;
  private readonly state: TelemetryState;

  constructor(delegate: Sampler, state: TelemetryState = telemetryState) {
    this.delegate = delegate;
    this.state = state;
  }

  shouldSample(ctx: Context, traceId: string, name: string, kind: SpanKind, attributes: Attributes, links: Link[]): SamplingResult {
    const result = this.delegate.shouldSample(ctx, traceId, name, kind, attributes, links);
    if ((result.decision as number) === NOT_RECORD) return result;
    return { ...result, attributes: { ...result.attributes, ...clientStateOf(ctx), ...this.state.get() } };
  }

  toString(): string {
    return `StateSampler{${this.delegate.toString()}}`;
  }
}

/**
 * W3C baggage, kept to the app's state. `extract` takes in only `app.*` entries (at most 16, values
 * cut); `inject` sends this instance's state when `propagate` is on (browsers: to their own server),
 * and nothing else: a caller's state is recorded here, not passed further.
 */
export class StateBaggagePropagator implements TextMapPropagator {
  private readonly options: { propagate: boolean; state?: TelemetryState };
  private readonly w3c: TextMapPropagator;

  constructor(options: { propagate: boolean; state?: TelemetryState }, w3c: TextMapPropagator) {
    this.options = options;
    this.w3c = w3c;
  }

  inject(ctx: Context, carrier: unknown, setter: TextMapSetter): void {
    if (!this.options.propagate) return;
    const values = (this.options.state ?? telemetryState).get();
    const entries = Object.fromEntries(Object.entries(values).map(([key, value]) => [key, { value: String(value) }]));
    if (Object.keys(entries).length === 0) return;
    this.w3c.inject(propagation.setBaggage(ctx, propagation.createBaggage(entries)), carrier, setter);
  }

  extract(ctx: Context, carrier: unknown, getter: TextMapGetter): Context {
    const baggage = propagation.getBaggage(this.w3c.extract(contextApi.active(), carrier, getter));
    if (!baggage) return ctx;
    const kept = baggage
      .getAllEntries()
      .filter(([key]) => key.startsWith(STATE_PREFIX) && KEY.test(key))
      .slice(0, MAX_ENTRIES)
      .map(([key, entry]) => [key, { value: entry.value.slice(0, MAX_VALUE) }] as const);
    return kept.length ? propagation.setBaggage(ctx, propagation.createBaggage(Object.fromEntries(kept))) : ctx;
  }

  fields(): string[] {
    return ["baggage"];
  }
}
