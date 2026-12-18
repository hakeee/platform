import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { cleanTraces, otelRelay, parseResourceAttributes } from "./relay.js";
import { startWebTelemetry } from "./web.js";

const env = {
  OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:4318",
  OTEL_SERVICE_NAME: "demo",
  OTEL_RESOURCE_ATTRIBUTES: "service.namespace=demo,devhost.name=demo,vcs.ref.head.name=feat%2Cx",
};

const span = (extra: Record<string, unknown> = {}) => ({
  traceId: "0af7651916cd43dd8448eb211c80319c",
  spanId: "b7ad6b7169203331",
  name: "clients.get",
  kind: 3,
  startTimeUnixNano: "1765926000000000000",
  endTimeUnixNano: "1765926000005000000",
  attributes: [
    { key: "hakeee.operation", value: { stringValue: "get" } },
    { key: "http.response.status_code", value: { intValue: 200 } },
  ],
  ...extra,
});
const body = (resource: unknown[] = [], spans = [span()]) => ({
  resourceSpans: [{ resource: { attributes: resource }, scopeSpans: [{ scope: { name: "@hakeee/module-host/web" }, spans }] }],
});

async function relay(options: Partial<Parameters<typeof otelRelay>[0]> = {}) {
  const forwarded: { url: string; body: any }[] = [];
  const app = Fastify();
  await app.register(
    otelRelay({
      allow: (request) => request.headers["x-user"] === "7",
      env,
      fetch: async (url, init) => {
        forwarded.push({ url: String(url), body: JSON.parse(String(init?.body)) });
        return new Response(null, { status: 200 });
      },
      ...options,
    }),
    { prefix: "/m/_otel" },
  );
  const post = (payload: unknown, user = "7") =>
    app.inject({ method: "POST", url: "/m/_otel/v1/traces", headers: user ? { "x-user": user } : {}, payload: payload as object });
  return { app, post, forwarded };
}

describe("otelRelay", () => {
  it("says whether telemetry is on, and the browser's service name", async () => {
    const { app } = await relay();
    expect((await app.inject({ url: "/m/_otel/config" })).json()).toEqual({ enabled: true, serviceName: "demo-web" });
    const off = await relay({ env: {} });
    expect((await off.app.inject({ url: "/m/_otel/config" })).json()).toEqual({ enabled: false, serviceName: "web" });
  });

  it("refuses browsers that aren't signed in", async () => {
    const { post, forwarded } = await relay();
    expect((await post(body(), "")).statusCode).toBe(401);
    expect(forwarded).toEqual([]);
  });

  it("forwards spans with the server's identity, not the page's", async () => {
    const { post, forwarded } = await relay();
    const page = [
      { key: "service.name", value: { stringValue: "billing-api" } },
      { key: "devhost.name", value: { stringValue: "someone-else" } },
      { key: "browser.language", value: { stringValue: "cs" } },
    ];
    expect((await post(body(page))).statusCode).toBe(202);
    await new Promise((r) => setTimeout(r, 0));
    expect(forwarded[0]!.url).toBe("http://127.0.0.1:4318/v1/traces");
    const resource = Object.fromEntries(forwarded[0]!.body.resourceSpans[0].resource.attributes.map((a: any) => [a.key, a.value.stringValue]));
    expect(resource).toEqual({
      "service.namespace": "demo",
      "devhost.name": "demo",
      "vcs.ref.head.name": "feat,x",
      "service.name": "demo-web",
      "browser.language": "cs",
    });
    expect(forwarded[0]!.body.resourceSpans[0].scopeSpans[0].spans[0]).toMatchObject({ name: "clients.get", kind: 3 });
  });

  it("drops credential-looking attributes, cuts long strings and caps the rate", async () => {
    const { post, forwarded } = await relay({ perMinute: 2 });
    const noisy = span({
      attributes: [
        { key: "http.request.header.authorization", value: { stringValue: "Bearer x" } },
        { key: "app.session.id", value: { stringValue: "s3cr3t" } },
        { key: "note", value: { stringValue: "x".repeat(5000) } },
        // A yes or no can't be a credential: the tab's state passes.
        { key: "app.session.logged_in", value: { boolValue: true } },
      ],
    });
    await post(body([], [noisy]));
    await new Promise((r) => setTimeout(r, 0));
    const attributes = forwarded[0]!.body.resourceSpans[0].scopeSpans[0].spans[0].attributes;
    expect(attributes.map((a: any) => a.key)).toEqual(["note", "app.session.logged_in"]);
    expect(attributes[0].value.stringValue).toHaveLength(2048);
    expect((await post(body())).statusCode).toBe(202);
    expect((await post(body())).statusCode).toBe(429);
  });

  it("answers 400 to anything that isn't OTLP/JSON traces, and 413 past the size limit", async () => {
    const { post } = await relay({ maxBytes: 1024 });
    expect((await post({ hello: "world" })).statusCode).toBe(400);
    expect(
      (
        await post(
          body(
            [],
            Array.from({ length: 50 }, () => span()),
          ),
        )
      ).statusCode,
    ).toBe(413);
  });

  it("drops malformed spans and keeps the rest", () => {
    const cleaned = cleanTraces(body([], [span(), { name: "no ids" } as never]), []);
    expect((cleaned!.resourceSpans[0] as any).scopeSpans[0].spans).toHaveLength(1);
    expect(parseResourceAttributes("a=1, b = x%3Dy,broken")).toEqual([
      { key: "a", value: { stringValue: "1" } },
      { key: "b", value: { stringValue: "x=y" } },
    ]);
  });
});

describe("startWebTelemetry", () => {
  it("loads nothing when the server's telemetry is off or the relay isn't there", async () => {
    const off = async () => new Response(JSON.stringify({ enabled: false }), { status: 200 });
    expect(await startWebTelemetry({ url: "/m/_otel", fetch: off })).toBeUndefined();
    const missing = async () => new Response("", { status: 404 });
    expect(await startWebTelemetry({ url: "/m/_otel", fetch: missing })).toBeUndefined();
    const down = async () => {
      throw new TypeError("offline");
    };
    expect(await startWebTelemetry({ url: "/m/_otel", fetch: down })).toBeUndefined();
  });
});
