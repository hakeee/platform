/**
 * The push web part: `PushToggle`, which turns notifications on or off in
 * the current browser. The app registers a service worker that calls
 * `handlePush(self)` (`@hakeee/module-push/sw`); this part waits for it
 * (`navigator.serviceWorker.ready`). Others show it through the contract:
 *
 * ```tsx
 * <mod.Component of={pushContract.components.PushToggle} description="Reminders before your lessons." />
 * ```
 */
import { webModule } from "@hakeee/module-host/web";
import { Alert, AlertDescription, Button } from "@hakeee/ui";
import { useEffect, useState } from "react";
import { pushContract, type PushToggleProps } from "./contract.js";
import { pushStrings } from "./strings.js";

export { pushStrings } from "./strings.js";

const mod = webModule({ contract: pushContract, strings: pushStrings });

// The browser APIs used, read from globalThis so tests can provide them.
interface BrowserSubscription {
  readonly endpoint: string;
  toJSON(): { endpoint?: string; keys?: Record<string, string> };
  unsubscribe(): Promise<boolean>;
}
interface Browser {
  registration(): Promise<{
    pushManager: {
      getSubscription(): Promise<BrowserSubscription | null>;
      subscribe(options: { userVisibleOnly: true; applicationServerKey: Uint8Array<ArrayBuffer> }): Promise<BrowserSubscription>;
    };
  }>;
  permission(): NotificationPermission;
  requestPermission(): Promise<NotificationPermission>;
}

function browser(): Browser | null {
  const g = globalThis as {
    navigator?: { serviceWorker?: { ready: Promise<unknown> } };
    PushManager?: unknown;
    Notification?: { permission: NotificationPermission; requestPermission(): Promise<NotificationPermission> };
  };
  const worker = g.navigator?.serviceWorker;
  const notification = g.Notification;
  if (!worker || !g.PushManager || !notification) return null;
  return {
    registration: () => worker.ready as ReturnType<Browser["registration"]>,
    permission: () => notification.permission,
    requestPermission: () => notification.requestPermission(),
  };
}

/** A VAPID key (base64url) as the bytes `pushManager.subscribe` wants. */
export function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const base64 = base64url
    .replace(/-/g, "+")
    .replace(/_/g, "/")
    .padEnd(Math.ceil(base64url.length / 4) * 4, "=");
  return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
}

type State = "checking" | "unsupported" | "blocked" | "off" | "on";

/** Notifications on or off in this browser, and how many of the user's browsers get them. */
export function PushToggle({ title, description }: PushToggleProps) {
  const t = mod.useT();
  const push = mod.useModule(pushContract);
  const mine = push.queries.mine.useQuery({});
  const [state, setState] = useState<State>("checking");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<"dismissed" | "error.other" | null>(null);

  useEffect(() => {
    const b = browser();
    if (!b) return setState("unsupported");
    if (b.permission() === "denied") return setState("blocked");
    let live = true;
    void b
      .registration()
      .then((r) => r.pushManager.getSubscription())
      .then((sub) => live && setState(sub && b.permission() === "granted" ? "on" : "off"))
      .catch(() => live && setState("unsupported"));
    return () => {
      live = false;
    };
  }, []);

  const turnOn = async () => {
    const b = browser()!;
    const permission = await b.requestPermission();
    if (permission === "denied") return setState("blocked");
    if (permission !== "granted") return setProblem("dismissed");
    const { key } = await push.queries.publicKey.fetch({});
    const sub = await (await b.registration()).pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) });
    const { endpoint, keys } = sub.toJSON();
    try {
      await push.commands.subscribe.call({ endpoint: endpoint ?? sub.endpoint, keys: { p256dh: keys?.p256dh ?? "", auth: keys?.auth ?? "" } });
    } catch (error) {
      // The server refused it: don't leave a browser subscription nobody sends to.
      await sub.unsubscribe();
      throw error;
    }
    setState("on");
  };
  const turnOff = async () => {
    const sub = await (await browser()!.registration()).pushManager.getSubscription();
    if (sub) {
      await push.commands.unsubscribe.call({ endpoint: sub.endpoint });
      await sub.unsubscribe();
    }
    setState("off");
  };
  const change = async (action: () => Promise<unknown>) => {
    setProblem(null);
    setBusy(true);
    try {
      await action();
    } catch {
      setProblem("error.other");
    } finally {
      setBusy(false);
      await push.queries.mine.invalidate();
    }
  };

  const devices = mine.data?.devices ?? 0;
  return (
    <section className="space-y-3" aria-label={title ?? t("title")}>
      <h2 className="text-lg font-semibold">{title ?? t("title")}</h2>
      {description && <p className="text-sm text-muted-foreground">{description}</p>}
      {state === "checking" ? (
        <p className="text-sm text-muted-foreground">{t("checking")}</p>
      ) : state === "unsupported" || state === "blocked" ? (
        <p className="text-sm">{t(state)}</p>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-sm" role="status">
            {t(state)}
          </span>
          <Button size="sm" variant={state === "on" ? "secondary" : "default"} disabled={busy} onClick={() => void change(state === "on" ? turnOff : turnOn)}>
            {busy ? t("working") : state === "on" ? t("turnOff") : t("turnOn")}
          </Button>
        </div>
      )}
      {devices > 0 && <p className="text-sm text-muted-foreground">{t.plural("devices", devices)}</p>}
      {problem && (
        <Alert variant="destructive">
          <AlertDescription>{t(problem)}</AlertDescription>
        </Alert>
      )}
    </section>
  );
}

/** The push web module: `PushToggle`. */
export const pushWeb = mod.define({ components: { PushToggle } });
export default pushWeb;
