import { describe, expect, it } from "vitest";
import { configFrom, serviceNameFrom } from "./config.js";

describe("configFrom", () => {
  it("stays off without an endpoint, or when the SDK is disabled", () => {
    expect(configFrom({})).toEqual({ enabled: false, reason: "no OTEL_EXPORTER_OTLP_ENDPOINT", defaults: {} });
    expect(configFrom({ OTEL_EXPORTER_OTLP_ENDPOINT: "http://x", OTEL_SDK_DISABLED: "true" }).enabled).toBe(false);
  });

  it("starts with an endpoint, a per-signal endpoint or a config file", () => {
    expect(configFrom({ OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:4318" }).enabled).toBe(true);
    expect(configFrom({ OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: "http://x/v1/traces" }).enabled).toBe(true);
    expect(configFrom({ OTEL_CONFIG_FILE: "/etc/otel.yaml" }).enabled).toBe(true);
  });

  it("fills in OTLP/HTTP for all three signals and never overrides the app's own settings", () => {
    const { defaults } = configFrom({ OTEL_EXPORTER_OTLP_ENDPOINT: "http://x", OTEL_LOGS_EXPORTER: "none" });
    expect(defaults).toMatchObject({
      OTEL_EXPORTER_OTLP_PROTOCOL: "http/protobuf",
      OTEL_TRACES_EXPORTER: "otlp",
      OTEL_METRICS_EXPORTER: "otlp",
      OTEL_METRIC_EXPORT_INTERVAL: "15000",
    });
    expect(defaults.OTEL_LOGS_EXPORTER).toBeUndefined();
  });

  it("leaves the process detector out, since command lines can carry secrets", () => {
    expect(configFrom({ OTEL_EXPORTER_OTLP_ENDPOINT: "http://x" }).defaults.OTEL_NODE_RESOURCE_DETECTORS).toBe("env,host,os");
  });
});

describe("serviceNameFrom", () => {
  it("names the service after the package without its scope", () => {
    expect(serviceNameFrom({}, "@hodnypes/app")).toBe("hodnypes");
    expect(serviceNameFrom({}, "@hakeee/demo")).toBe("demo");
    expect(serviceNameFrom({}, "atlas")).toBe("atlas");
  });

  it("keeps a name the app set itself", () => {
    expect(serviceNameFrom({ OTEL_SERVICE_NAME: "api" }, "@hakeee/demo")).toBeUndefined();
    expect(serviceNameFrom({ OTEL_RESOURCE_ATTRIBUTES: "devhost.name=x,service.name=api" }, "@hakeee/demo")).toBeUndefined();
    expect(serviceNameFrom({}, undefined)).toBeUndefined();
  });
});
