/**
 * The capture web part: `CaptureBox` (one field that saves offline and locked), `CaptureInbox` (the person's
 * entries, with other modules' actions through the `entry.actions` slot) and the inbox page. Entries are sealed
 * on the device (`./offline`), sent when online, and opened the next time the vault is unlocked.
 *
 * ```tsx
 * <mod.Component of={captureContract.components.CaptureBox} kinds={["idea", "feeling"]} />
 * ```
 */
import { formatDateTime } from "@hakeee/i18n";
import { useLanguage } from "@hakeee/i18n/react";
import { Slot, useVaultUnlocked, webModule } from "@hakeee/module-host/web";
import { Badge, Button, SegmentedControl, Textarea, useConfirm } from "@hakeee/ui";
import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import { captureContract, type CaptureBoxProps, type CaptureInboxProps, type Entry } from "./contract.js";
import { canSealHere, createCaptureQueue, newClientId, type CaptureQueue } from "./offline.js";
import { captureStrings } from "./strings.js";

export { captureStrings } from "./strings.js";

const mod = webModule({ contract: captureContract, strings: captureStrings });

let shared: CaptureQueue | undefined;
/** This page's queue (in `localStorage`). */
export const captureQueue = (): CaptureQueue => (shared ??= createCaptureQueue());

const online = () => typeof navigator === "undefined" || navigator.onLine !== false;

/**
 * Keeps this device and the server in step: remembers the person's sealing key (publishing it on the first
 * unlock), sends what the device holds when online, and opens what waits on the server when unlocked.
 */
function useCaptureSync() {
  const api = mod.useModule(captureContract);
  const unlocked = useVaultUnlocked();
  const queue = captureQueue();
  const sealKey = api.queries.sealKey.useQuery({});
  const pending = api.queries.pending.useQuery({});
  const serverKey = sealKey.data?.publicKey ?? null;
  if (serverKey) queue.rememberKey(serverKey);
  // The key this device remembers only stands in while the server can't be asked (offline, or locked
  // without a login). When the server says this person has no key yet, the remembered one may be someone
  // else's on a shared device: nothing is sealed until they unlock once.
  const key = sealKey.data ? serverKey : queue.knownKey();
  const local = useSyncExternalStore(queue.subscribe, () => queue.waiting(key ?? undefined));
  const [failed, setFailed] = useState(0);
  // Read when a pass starts, so a pass asked for mid-run uses what's current then.
  const latest = useRef({ api, key, unlocked });
  latest.current = { api, key, unlocked };
  const running = useRef<Promise<void> | undefined>(undefined);
  const again = useRef(false);

  const pass = useCallback(async () => {
    const { api, unlocked } = latest.current;
    let k = latest.current.key;
    if (!k && unlocked) {
      k = (await api.commands.settle.call({})).publicKey;
      queue.rememberKey(k);
      await api.queries.sealKey.invalidate();
    }
    if (!k) return;
    const sent = queue.waiting(k) && online() ? await queue.flush((entries) => api.commands.drop.call({ entries }), k).catch(() => 0) : 0;
    const waiting = sent || (await api.queries.pending.fetch({})).waiting;
    if (unlocked && waiting) {
      const settled = await api.commands.settle.call({});
      if (settled.failed) setFailed((n) => n + settled.failed);
      await Promise.all([api.queries.list.invalidate(), api.queries.pending.invalidate()]);
    } else if (sent) await api.queries.pending.invalidate();
  }, [queue]);

  /**
   * One pass at a time. Asked for while one runs (an entry saved just then), another pass follows it: the
   * running one may have looked before the entry existed. Resolves when both are done.
   */
  const run = useCallback(() => {
    if (running.current) {
      again.current = true;
      return running.current;
    }
    running.current = (async () => {
      do {
        again.current = false;
        await pass();
      } while (again.current);
    })().finally(() => {
      running.current = undefined;
    });
    return running.current;
  }, [pass]);

  const waiting = pending.data?.waiting ?? 0;
  useEffect(() => {
    void run().catch(() => {});
  }, [run, key, unlocked, waiting]);
  useEffect(() => {
    const again = () => void run().catch(() => {});
    window.addEventListener("online", again);
    return () => window.removeEventListener("online", again);
  }, [run]);

  return { key, local, waiting, failed, unlocked, run };
}

/** How long "Saved." stays after saving. */
const SAVED_MS = 3000;

/** One field to write something down. Saves on the device first, sealed; sends and opens it as soon as it can. */
export function CaptureBox({ kinds: offered, placeholder, autoFocus, rows = 3, onCaptured }: CaptureBoxProps) {
  const t = mod.useT();
  const language = useLanguage();
  const id = useId();
  const api = mod.useModule(captureContract);
  const all = api.queries.kinds.useQuery({ language }).data ?? [];
  const kinds = offered ? offered.flatMap((k) => all.filter((a) => a.key === k)) : all;
  const [kind, setKind] = useState<string | undefined>();
  const current = kind && kinds.some((k) => k.key === kind) ? kind : kinds[0]?.key;
  const [text, setText] = useState("");
  const [saved, setSaved] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const sync = useCaptureSync();
  useEffect(() => {
    if (!saved) return;
    const timer = setTimeout(() => setSaved(false), SAVED_MS);
    return () => clearTimeout(timer);
  }, [saved]);

  const sealsHere = canSealHere();
  const save = async () => {
    const value = text.trim();
    if (!value) return;
    setProblem(null);
    setSaved(false);
    if (!sync.key) return setProblem(t("needKey"));
    const entry = { text: value, ...(current ? { kind: current } : {}) };
    if (sealsHere) {
      try {
        await captureQueue().add(entry, sync.key);
      } catch {
        return setProblem(t("error.other"));
      }
    } else {
      // No WebCrypto on this page (plain HTTP): the server seals it on arrival. Nothing is kept on the device,
      // so if it can't be sent, it stays in the box.
      try {
        await api.commands.write.call({ id: newClientId(), entry: { ...entry, capturedAt: new Date().toISOString() } });
      } catch {
        return setProblem(t("notSent"));
      }
      void api.queries.pending.invalidate();
    }
    setText("");
    setSaved(true);
    // Lets go of the field, so a phone's keyboard closes instead of covering the page.
    field.current?.blur();
    onCaptured?.();
    await sync.run().catch(() => {});
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      void save();
    }
  };

  const status =
    sync.local > 0
      ? t.plural("savedOffline", sync.local)
      : sync.waiting > 0 && !sync.unlocked
        ? t.plural("waitingUnlock", sync.waiting)
        : saved
          ? t("saved")
          : null;
  return (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <label htmlFor={id} className="text-sm font-medium">
        {t("field")}
      </label>
      <Textarea
        ref={field}
        id={id}
        value={text}
        rows={rows}
        autoFocus={autoFocus}
        enterKeyHint="done"
        placeholder={placeholder ?? t("placeholder")}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKey}
      />
      <div className="flex flex-wrap items-center gap-2">
        {kinds.length > 1 && current && (
          <SegmentedControl aria-label={t("kind")} options={kinds.map((k) => ({ value: k.key, label: k.label }))} value={current} onValueChange={setKind} />
        )}
        <Button type="submit" size="sm" disabled={!text.trim()}>
          {t("save")}
        </Button>
        <span className="text-xs text-muted-foreground">{t("saveHint")}</span>
      </div>
      {!sync.key && !problem && <p className="text-sm text-muted-foreground">{t("needKey")}</p>}
      {!sealsHere && sync.key && <p className="text-xs text-muted-foreground">{t("notSealedHere")}</p>}
      {status && (
        <p role="status" className="text-sm text-muted-foreground">
          {status} {sync.local > 0 || !sync.unlocked ? t("sealedNote") : ""}
        </p>
      )}
      {sync.failed > 0 && <p className="text-sm text-muted-foreground">{t.plural("failed", sync.failed)}</p>}
      {problem && (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      )}
    </form>
  );
}

/** The person's entries, newest first: open or done, by kind; mark done, delete, and other modules' actions. */
export function CaptureInbox({ kind }: CaptureInboxProps) {
  const t = mod.useT();
  const language = useLanguage();
  const api = mod.useModule(captureContract);
  const sync = useCaptureSync();
  const [status, setStatus] = useState<"open" | "done">("open");
  const kinds = api.queries.kinds.useQuery({ language }).data ?? [];
  const list = api.queries.list.useQuery({ status, ...(kind ? { kind } : {}) }, { enabled: sync.unlocked });
  if (!sync.unlocked) {
    return (
      <p className="text-sm text-muted-foreground">
        {t("locked")} {sync.waiting > 0 ? t.plural("waitingUnlock", sync.waiting) : ""}
      </p>
    );
  }
  const labelOf = (k: string) => kinds.find((x) => x.key === k)?.label ?? k;
  const entries = list.data ?? [];
  return (
    <section className="space-y-3" aria-label={t("title")}>
      <SegmentedControl
        aria-label={t("title")}
        options={[
          { value: "open", label: t("open") },
          { value: "done", label: t("done") },
        ]}
        value={status}
        onValueChange={setStatus}
      />
      {list.isSuccess && entries.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("empty")}</p>
      ) : (
        <ul className="space-y-2">
          {entries.map((e) => (
            <EntryItem key={e.id} entry={e} kindLabel={kinds.length > 1 ? labelOf(e.kind) : undefined} language={language} />
          ))}
        </ul>
      )}
    </section>
  );
}

function EntryItem({ entry, kindLabel, language }: { entry: Entry; kindLabel?: string; language: string }) {
  const t = mod.useT();
  const api = mod.useModule(captureContract);
  const confirm = useConfirm();
  const refresh = () => api.queries.list.invalidate();
  const update = api.commands.update.useMutation({ onSettled: refresh });
  const remove = api.commands.remove.useMutation({ onSettled: refresh });
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return (
    <li className="space-y-2 rounded-md border bg-card p-3">
      <p className="whitespace-pre-wrap text-sm">{entry.text}</p>
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        {kindLabel && <Badge variant="secondary">{kindLabel}</Badge>}
        <span>{formatDateTime(entry.capturedAt, language, timeZone)}</span>
        <span className="flex-1" />
        <Slot slot={captureContract.slots["entry.actions"]} props={{ entry }} />
        <Button
          size="sm"
          variant="secondary"
          disabled={update.isPending}
          onClick={() => update.mutate({ id: entry.id, status: entry.status === "open" ? "done" : "open" })}
        >
          {entry.status === "open" ? t("markDone") : t("reopen")}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={remove.isPending}
          onClick={async () => {
            if (await confirm({ title: t("confirmRemove"), confirmLabel: t("remove"), destructive: true })) remove.mutate({ id: entry.id });
          }}
        >
          {t("remove")}
        </Button>
      </div>
      {(update.isError || remove.isError) && (
        <p role="alert" className="text-sm text-destructive">
          {t("error.other")}
        </p>
      )}
    </li>
  );
}

function InboxPage() {
  const t = mod.useT();
  return (
    <div className="mx-auto max-w-2xl space-y-6 p-4">
      <h1 className="text-xl font-semibold">{t("title")}</h1>
      <CaptureBox />
      <CaptureInbox />
    </div>
  );
}

/** The capture web module: the inbox page and its nav entry, `CaptureBox`, `CaptureInbox`. */
export const captureWeb = mod.define({
  pages: { inbox: InboxPage },
  nav: [{ label: (t) => t("nav"), to: captureContract.pages.inbox, order: 15 }],
  components: { CaptureBox, CaptureInbox },
});
export default captureWeb;
