import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createReconnectingSocket, websocketUrl } from "./socket.js";

class FakeSocket {
  static all: FakeSocket[] = [];
  readyState = 0;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public url: string) {
    FakeSocket.all.push(this);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.readyState = 3;
    this.onclose?.();
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
}

describe("createReconnectingSocket", () => {
  beforeEach(() => {
    FakeSocket.all = [];
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  it("parses messages, resubscribes on every open, and backs off", () => {
    const messages: unknown[] = [];
    const states: string[] = [];
    const socket = createReconnectingSocket<{ type: string }>({
      url: "ws://h/api/events",
      onMessage: (m) => messages.push(m),
      onOpen: (s) => s.send({ subscribe: "x" }),
      onStateChange: (s) => states.push(s),
      minDelayMs: 100,
      WebSocketImpl: FakeSocket as unknown as { new (url: string): WebSocket },
    });
    const first = FakeSocket.all[0]!;
    first.open();
    expect(first.sent).toEqual(['{"subscribe":"x"}']);
    first.onmessage?.({ data: '{"type":"a"}' });
    first.onmessage?.({ data: "not json" });
    expect(messages).toEqual([{ type: "a" }]);

    first.close();
    expect(socket.state).toBe("closed");
    vi.advanceTimersByTime(99);
    expect(FakeSocket.all).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(FakeSocket.all).toHaveLength(2);
    FakeSocket.all[1]!.close(); // fails again: the next wait doubles
    vi.advanceTimersByTime(150);
    expect(FakeSocket.all).toHaveLength(2);
    vi.advanceTimersByTime(50);
    expect(FakeSocket.all).toHaveLength(3);
    FakeSocket.all[2]!.open();
    expect(FakeSocket.all[2]!.sent).toEqual(['{"subscribe":"x"}']);
    expect(states).toEqual(["connecting", "open", "closed", "connecting", "closed", "connecting", "open"]);
    expect(socket.send({ hi: 1 })).toBe(true);

    socket.close();
    vi.advanceTimersByTime(60_000);
    expect(FakeSocket.all).toHaveLength(3);
    expect(socket.send({ hi: 1 })).toBe(false);
  });

  it("builds ws URLs from the page location", () => {
    expect(websocketUrl("/api/events", { protocol: "http:", host: "topolab.localhost:21300" })).toBe("ws://topolab.localhost:21300/api/events");
    expect(websocketUrl("api/events", { protocol: "https:", host: "x" })).toBe("wss://x/api/events");
  });
});
