/**
 * The service worker side of push: shows what `push.notify` sends and opens
 * its link when the notification is clicked. In the app's service worker:
 *
 * ```ts
 * import { handlePush } from "@hakeee/module-push/sw";
 * handlePush(self);
 * ```
 *
 * No React and no module-host here: a service worker bundle stays small.
 */

/** What `notify` sends: `{ title, body, url?, tag? }`. */
export interface PushPayload {
  title: string;
  body: string;
  url?: string;
  tag?: string;
}

// The few service worker types used, so apps needn't add the "WebWorker" lib.
interface ExtendableEvent {
  waitUntil(promise: Promise<unknown>): void;
}
interface PushEvent extends ExtendableEvent {
  readonly data: { json(): unknown; text(): string } | null;
}
interface NotificationClickEvent extends ExtendableEvent {
  readonly notification: { readonly data: unknown; close(): void };
}
interface WindowClient {
  readonly url: string;
  focus(): Promise<unknown>;
  navigate?(url: string): Promise<unknown>;
}
export interface ServiceWorkerScope {
  readonly location: { readonly origin: string };
  readonly registration: {
    showNotification(title: string, options: { body: string; tag?: string; data: unknown; icon?: string; badge?: string }): Promise<void>;
  };
  readonly clients: {
    matchAll(options: { type: "window"; includeUncontrolled: boolean }): Promise<readonly WindowClient[]>;
    openWindow(url: string): Promise<unknown>;
  };
  addEventListener(type: "push", listener: (event: PushEvent) => void): void;
  addEventListener(type: "notificationclick", listener: (event: NotificationClickEvent) => void): void;
}

export interface HandlePushOptions {
  /** The app's icon (and the small monochrome badge Android shows). */
  icon?: string;
  badge?: string;
  /** Where a notification without a `url` leads. Default `/`. */
  defaultUrl?: string;
}

/** Reads a push message; anything that isn't a notify payload becomes a plain text notification. */
export function parsePayload(data: PushEvent["data"]): PushPayload {
  if (!data) return { title: "", body: "" };
  try {
    const value = data.json() as Partial<PushPayload>;
    if (value && typeof value.title === "string")
      return { title: value.title, body: String(value.body ?? ""), ...(value.url ? { url: value.url } : {}), ...(value.tag ? { tag: value.tag } : {}) };
  } catch {
    // not JSON
  }
  return { title: "", body: data.text() };
}

/** A link only within the app's own origin, so a payload can't send people elsewhere. */
function sameOrigin(url: string | undefined, origin: string, fallback: string): string {
  try {
    const resolved = new URL(url ?? fallback, origin);
    return resolved.origin === origin ? resolved.href : new URL(fallback, origin).href;
  } catch {
    return new URL(fallback, origin).href;
  }
}

/** Installs the `push` and `notificationclick` handlers on the service worker. */
export function handlePush(scope: ServiceWorkerScope, options: HandlePushOptions = {}): void {
  const fallback = options.defaultUrl ?? "/";
  scope.addEventListener("push", (event) => {
    const payload = parsePayload(event.data);
    event.waitUntil(
      scope.registration.showNotification(payload.title, {
        body: payload.body,
        ...(payload.tag ? { tag: payload.tag } : {}),
        ...(options.icon ? { icon: options.icon } : {}),
        ...(options.badge ? { badge: options.badge } : {}),
        data: { url: sameOrigin(payload.url, scope.location.origin, fallback) },
      }),
    );
  });
  scope.addEventListener("notificationclick", (event) => {
    event.notification.close();
    const url = sameOrigin((event.notification.data as { url?: string } | null)?.url, scope.location.origin, fallback);
    event.waitUntil(
      (async () => {
        // An open tab of the app takes the click; otherwise a new one.
        const tabs = await scope.clients.matchAll({ type: "window", includeUncontrolled: true });
        const tab = tabs.find((c) => new URL(c.url).origin === scope.location.origin);
        if (!tab) return scope.clients.openWindow(url);
        await tab.focus();
        return tab.url === url ? undefined : tab.navigate?.(url);
      })(),
    );
  });
}
