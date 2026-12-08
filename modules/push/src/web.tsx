/**
 * The push web part: `PushToggle`, which turns notifications on or off in
 * the current browser; `NotificationBell` for the app's header and the
 * notifications page, the in-app inbox of what `notify` sent. The app registers a service worker that calls
 * `handlePush(self)` (`@hakeee/module-push/sw`); this part waits for it
 * (`navigator.serviceWorker.ready`). Others show it through the contract:
 *
 * ```tsx
 * <mod.Component of={pushContract.components.PushToggle} description="Reminders before your lessons." />
 * ```
 */
import { formatDateTime } from "@hakeee/i18n";
import { useLanguage } from "@hakeee/i18n/react";
import { Link, useCan, useNavigateHref, webModule } from "@hakeee/module-host/web";
import {
  Alert,
  AlertDescription,
  Button,
  Checkbox,
  cn,
  EmptyState,
  Input,
  Popover,
  PopoverContent,
  PopoverTrigger,
  SegmentedControl,
  useToast,
} from "@hakeee/ui";
import { useEffect, useRef, useState, type MouseEvent } from "react";
import { pushContract, type NotificationBellProps, type NotificationDto, type NotificationSettingsProps, type PushToggleProps } from "./contract.js";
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

// --- the inbox -------------------------------------------------------------------------

const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
/** Only paths in the app open from a notification; anything else stays text. */
const inApp = (url: string | null): url is string => !!url && url.startsWith("/") && !url.startsWith("//");

function BellIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden>
      <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
      <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
    </svg>
  );
}

function useInboxActions() {
  const push = mod.useModule(pushContract);
  const after = () => push.queries.inbox.invalidate();
  // Read-only roles see their notifications but may not mark or remove them (commands).
  const canMark = useCan("push:markRead");
  const canRemove = useCan("push:remove");
  return {
    canMark,
    canRemove,
    markRead: (input: { ids: number[] } | { all: true }) => push.commands.markRead.call(input).finally(after),
    remove: (input: { ids: number[] } | { read: true }) => push.commands.remove.call(input).finally(after),
  };
}

/** One notification: unread ones are marked; opening one with a link marks it read and goes there. */
function NotificationItem({ item, onOpen, actions }: { item: NotificationDto; onOpen?: () => void; actions?: boolean }) {
  const t = mod.useT();
  const language = useLanguage();
  const go = useNavigateHref();
  const { markRead, remove, canMark, canRemove } = useInboxActions();
  const open = (event: MouseEvent<HTMLAnchorElement>) => {
    if (item.readAt === null && canMark) void markRead({ ids: [item.id] });
    onOpen?.();
    go(item.url!)(event);
  };
  const unread = item.readAt === null;
  const heading = (
    <span className={cn("block text-sm", unread ? "font-semibold" : "font-medium")}>
      {unread && <span className="sr-only">{t("inbox.new")}: </span>}
      {item.title}
    </span>
  );
  return (
    <li className="flex gap-3 py-2">
      <span aria-hidden className={cn("mt-1.5 size-2 shrink-0 rounded-full", unread ? "bg-primary" : "bg-transparent")} />
      <div className="min-w-0 flex-1 space-y-0.5">
        {inApp(item.url) ? (
          <a href={item.url} onClick={open} className="hover:underline">
            {heading}
          </a>
        ) : (
          heading
        )}
        {item.body && <p className="whitespace-pre-line break-words text-sm text-muted-foreground">{item.body}</p>}
        <p className="text-xs text-muted-foreground">{formatDateTime(item.createdAt, language, timeZone())}</p>
      </div>
      {actions && (
        <div className="flex shrink-0 items-start gap-1">
          {unread && canMark && (
            <Button size="sm" variant="ghost" onClick={() => void markRead({ ids: [item.id] })}>
              {t("inbox.markRead")}
            </Button>
          )}
          {canRemove && (
            <Button size="sm" variant="ghost" onClick={() => void remove({ ids: [item.id] })}>
              {t("inbox.remove")}
            </Button>
          )}
        </div>
      )}
    </li>
  );
}

/** The header's bell: the unread count, and a panel with the latest notifications. */
export function NotificationBell({ limit = 8, pollMs = 30_000 }: NotificationBellProps) {
  const t = mod.useT();
  const push = mod.useModule(pushContract);
  const inbox = push.queries.inbox.useQuery({ limit }, { refetchInterval: pollMs || false, refetchOnWindowFocus: true });
  const { markRead, canMark } = useInboxActions();
  const [open, setOpen] = useState(false);
  const unread = inbox.data?.unread ?? 0;
  const items = inbox.data?.items ?? [];
  // New ones since the bell first loaded pop up as a toast (when the app has a ToastProvider).
  const toast = useToast();
  const go = useNavigateHref();
  const seen = useRef<number | null>(null);
  useEffect(() => {
    if (!inbox.data) return;
    const newest = inbox.data.items[0]?.id ?? 0;
    if (seen.current !== null)
      for (const item of inbox.data.items.filter((i) => i.id > seen.current! && i.readAt === null).reverse())
        toast({
          title: item.title,
          ...(item.body ? { description: item.body.length > 140 ? `${item.body.slice(0, 137)}…` : item.body } : {}),
          ...(inApp(item.url) ? { action: { label: t("inbox.open"), onClick: () => go(item.url!)() } } : {}),
        });
    seen.current = Math.max(seen.current ?? 0, newest);
  }, [inbox.data, toast, go, t]);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="relative inline-flex size-9 items-center justify-center rounded-md hover:bg-muted"
          aria-label={unread ? `${t("inbox.bell")}, ${t.plural("inbox.unread", unread)}` : t("inbox.bell")}
        >
          <BellIcon className="size-5" />
          {unread > 0 && (
            <span className="absolute -right-0.5 -top-0.5 min-w-4 rounded-full bg-destructive px-1 text-center text-[10px] font-semibold leading-4 text-destructive-foreground">
              {unread > 99 ? "99+" : unread}
            </span>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 p-0">
        <div className="flex items-center justify-between gap-2 border-b px-3 py-2">
          <span className="font-semibold">{t("inbox.bell")}</span>
          {unread > 0 && canMark && (
            <Button size="sm" variant="link" className="h-auto p-0" onClick={() => void markRead({ all: true })}>
              {t("inbox.markAllRead")}
            </Button>
          )}
        </div>
        {items.length ? (
          <ul className="max-h-96 divide-y overflow-y-auto px-3">
            {items.map((item) => (
              <NotificationItem key={item.id} item={item} onOpen={() => setOpen(false)} />
            ))}
          </ul>
        ) : (
          <p className="px-3 py-6 text-center text-sm text-muted-foreground">{t("inbox.empty")}</p>
        )}
        <div className="border-t px-3 py-2 text-center text-sm">
          <Link to={pushContract.pages.notifications} className="hover:underline">
            {t("inbox.seeAll")}
          </Link>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** Every notification of the caller in this org, to read, open and clear. */
function NotificationsPage() {
  const t = mod.useT();
  const push = mod.useModule(pushContract);
  const [filter, setFilter] = useState<"all" | "unread">("all");
  const [limit, setLimit] = useState(50);
  const inbox = push.queries.inbox.useQuery({ limit, ...(filter === "unread" ? { unread: true } : {}) }, { refetchOnWindowFocus: true });
  const { markRead, remove, canMark, canRemove } = useInboxActions();
  const items = inbox.data?.items ?? [];
  const unread = inbox.data?.unread ?? 0;
  return (
    <main className="space-y-4">
      <h1 className="text-2xl font-semibold">{t("inbox.bell")}</h1>
      <div className="flex flex-wrap items-center gap-3">
        <SegmentedControl
          aria-label={t("inbox.bell")}
          options={[
            { value: "all", label: t("inbox.all") },
            { value: "unread", label: unread ? `${t("inbox.unreadOnly")} (${unread})` : t("inbox.unreadOnly") },
          ]}
          value={filter}
          onValueChange={setFilter}
        />
        <span className="ml-auto flex gap-2">
          {canMark && (
            <Button size="sm" variant="secondary" disabled={!unread} onClick={() => void markRead({ all: true })}>
              {t("inbox.markAllRead")}
            </Button>
          )}
          {canRemove && (
            <Button size="sm" variant="secondary" disabled={!items.some((i) => i.readAt !== null)} onClick={() => void remove({ read: true })}>
              {t("inbox.removeRead")}
            </Button>
          )}
        </span>
      </div>
      {inbox.isPending ? null : items.length ? (
        <ul className="divide-y rounded-lg border px-3">
          {items.map((item) => (
            <NotificationItem key={item.id} item={item} actions />
          ))}
        </ul>
      ) : (
        <EmptyState icon={<BellIcon className="size-8" />} title={filter === "unread" ? t("inbox.emptyUnread") : t("inbox.empty")} />
      )}
      {inbox.data?.more && limit < 200 && (
        <Button variant="ghost" onClick={() => setLimit((l) => Math.min(200, l + 50))}>
          {t("inbox.more")}
        </Button>
      )}
    </main>
  );
}

/** Per kind of notification, the channels the caller wants, and quiet hours; saved as they change. */
export function NotificationSettings({ title }: NotificationSettingsProps) {
  const t = mod.useT();
  const language = useLanguage();
  const push = mod.useModule(pushContract);
  const prefs = push.queries.preferences.useQuery({ language });
  const [saved, setSaved] = useState(false);
  const [problem, setProblem] = useState(false);
  const data = prefs.data;
  const save = async (input: Parameters<typeof push.commands.savePreferences.call>[0]) => {
    setSaved(false);
    setProblem(false);
    try {
      await push.commands.savePreferences.call(input);
      await push.queries.preferences.invalidate();
      setSaved(true);
    } catch {
      setProblem(true);
    }
  };
  if (!data) return null;
  const channels: ("inbox" | "push" | "email")[] = data.emailAvailable ? ["inbox", "push", "email"] : ["inbox", "push"];
  const quiet = data.quiet;
  return (
    <section className="space-y-4" aria-label={title ?? t("prefs.title")}>
      <h2 className="text-lg font-semibold">{title ?? t("prefs.title")}</h2>
      <table className="text-sm">
        <thead className="text-left text-muted-foreground">
          <tr>
            <th className="py-1 pr-6 font-normal">{t("prefs.kind")}</th>
            {channels.map((c) => (
              <th key={c} className="px-3 py-1 text-center font-normal">
                {t(`prefs.${c}`)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.kinds.map((k) => (
            <tr key={k.key} className="border-t">
              <td className="py-2 pr-6">{k.label}</td>
              {channels.map((c) => (
                <td key={c} className="px-3 py-2 text-center">
                  <Checkbox
                    aria-label={`${k.label}: ${t(`prefs.${c}`)}`}
                    checked={k[c]}
                    onCheckedChange={(v) => void save({ kinds: [{ key: k.key, inbox: k.inbox, push: k.push, email: k.email, [c]: v === true }] })}
                  />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="space-y-2">
        <label className="flex items-center gap-2 text-sm">
          <Checkbox
            checked={quiet !== null}
            onCheckedChange={(v) =>
              void save({ quiet: v === true ? { from: "22:00", to: "07:00", timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone } : null })
            }
          />
          {t("prefs.quiet")}
        </label>
        {quiet && (
          <div className="flex flex-wrap items-center gap-2 pl-6 text-sm">
            <label className="flex items-center gap-1">
              {t("prefs.from")}
              <Input
                type="time"
                className="h-8 w-28"
                value={quiet.from}
                onChange={(e) => e.target.value && void save({ quiet: { ...quiet, from: e.target.value } })}
              />
            </label>
            <label className="flex items-center gap-1">
              {t("prefs.to")}
              <Input
                type="time"
                className="h-8 w-28"
                value={quiet.to}
                onChange={(e) => e.target.value && void save({ quiet: { ...quiet, to: e.target.value } })}
              />
            </label>
            <span className="text-muted-foreground">
              {quiet.timeZone} · {t("prefs.quietHint")}
            </span>
          </div>
        )}
      </div>
      {saved && (
        <p className="text-sm text-muted-foreground" role="status">
          {t("prefs.saved")}
        </p>
      )}
      {problem && (
        <Alert variant="destructive">
          <AlertDescription>{t("error.other")}</AlertDescription>
        </Alert>
      )}
    </section>
  );
}

/** The push web module: `PushToggle`, `NotificationBell` and the notifications page. */
export const pushWeb = mod.define({
  pages: { notifications: NotificationsPage },
  components: { PushToggle, NotificationBell, NotificationSettings },
  nav: [{ label: (t) => t("nav"), to: pushContract.pages.notifications, order: 95 }],
});
export default pushWeb;
