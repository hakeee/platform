/**
 * A JSON WebSocket that reconnects with backoff. `onOpen` runs on every
 * (re)connect, which is where to resubscribe and reload what may have been
 * missed while away. No React.
 */

export type SocketState = "connecting" | "open" | "closed";

export interface ReconnectingSocketOptions<T> {
  /** Absolute `ws(s)://` URL, or a function giving one (evaluated per attempt). See {@link websocketUrl}. */
  url: string | (() => string);
  /** Each message, parsed as JSON. Messages that aren't JSON are dropped. */
  onMessage(message: T): void;
  onOpen?(socket: { send(message: unknown): boolean }): void;
  onStateChange?(state: SocketState): void;
  /** First retry delay; doubles per failure up to `maxDelayMs`. Default 500. */
  minDelayMs?: number;
  /** Default 10 000. */
  maxDelayMs?: number;
  /** For tests. Default: the global `WebSocket`. */
  WebSocketImpl?: { new (url: string): WebSocket };
}

export interface ReconnectingSocket {
  readonly state: SocketState;
  /** Sends JSON if open; returns whether it was sent. */
  send(message: unknown): boolean;
  /** Closes for good: no more reconnects. */
  close(): void;
}

export function createReconnectingSocket<T>(options: ReconnectingSocketOptions<T>): ReconnectingSocket {
  const min = options.minDelayMs ?? 500;
  const max = options.maxDelayMs ?? 10_000;
  const Impl = options.WebSocketImpl ?? WebSocket;
  let ws: WebSocket | null = null;
  let state: SocketState = "closed";
  let delay = min;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let closed = false;

  const setState = (next: SocketState) => {
    if (next === state) return;
    state = next;
    options.onStateChange?.(next);
  };

  const send = (message: unknown) => {
    if (!ws || ws.readyState !== 1 /* OPEN */) return false;
    ws.send(JSON.stringify(message));
    return true;
  };

  const connect = () => {
    if (closed) return;
    setState("connecting");
    const socket = new Impl(typeof options.url === "function" ? options.url() : options.url);
    ws = socket;
    socket.onopen = () => {
      delay = min;
      setState("open");
      options.onOpen?.({ send });
    };
    socket.onmessage = (event: MessageEvent) => {
      if (typeof event.data !== "string") return;
      let parsed: T;
      try {
        parsed = JSON.parse(event.data) as T;
      } catch {
        return;
      }
      options.onMessage(parsed);
    };
    socket.onclose = () => {
      if (ws !== socket) return;
      ws = null;
      setState("closed");
      if (closed) return;
      timer = setTimeout(connect, delay);
      delay = Math.min(delay * 2, max);
    };
    socket.onerror = () => socket.close();
  };

  connect();
  return {
    get state() {
      return state;
    },
    send,
    close() {
      closed = true;
      if (timer) clearTimeout(timer);
      ws?.close();
      ws = null;
      setState("closed");
    },
  };
}

/** `/api/events` → `ws://host/api/events` (or `wss:` under https), relative to the page. */
export function websocketUrl(path: string, base: { protocol: string; host: string } = globalThis.location): string {
  return `${base.protocol === "https:" ? "wss:" : "ws:"}//${base.host}${path.startsWith("/") ? path : `/${path}`}`;
}
