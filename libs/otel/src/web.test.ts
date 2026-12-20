import { trace } from "@opentelemetry/api";
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace";
import { afterAll, describe, expect, it } from "vitest";
import { recordVital } from "./web.js";

const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });
trace.setGlobalTracerProvider(provider);
afterAll(() => trace.disable());

const ms = (t: [number, number]) => t[0] * 1000 + t[1] / 1e6;

describe("recordVital", () => {
  it("records a timing as a span lasting as long as the value, with its rating and page", () => {
    recordVital({ name: "LCP", value: 2480.4, rating: "good", id: "v5-1", navigationType: "navigate" }, "/notes");
    const [span] = exporter.getFinishedSpans();
    expect(span!.name).toBe("web-vital LCP");
    expect(ms(span!.endTime) - ms(span!.startTime)).toBeCloseTo(2480.4, 0);
    expect(span!.attributes).toEqual({
      "web_vital.name": "LCP",
      "web_vital.value": 2480.4,
      "web_vital.rating": "good",
      "web_vital.navigation_type": "navigate",
      "web_vital.id": "v5-1",
      "url.path": "/notes",
    });
  });

  it("records CLS, a score, as a zero-length span", () => {
    exporter.reset();
    recordVital({ name: "CLS", value: 0.1234, rating: "needs-improvement" });
    const [span] = exporter.getFinishedSpans();
    expect(ms(span!.endTime) - ms(span!.startTime)).toBe(0);
    expect(span!.attributes["web_vital.value"]).toBe(0.123);
  });
});
