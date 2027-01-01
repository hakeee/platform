/**
 * The prototypes web part, made for the app's collections module (lists, quick adds, charts):
 *
 * ```tsx
 * const prototypesWeb = createPrototypesWeb({ collections: collectionsContract });
 * createWebHost({ modules: [prototypesWeb, collectionsWeb, attuneWeb, …] });
 * <mod.Component of={prototypesContract.components.DueReminders} />                         // a home page
 * <mod.Component of={prototypesContract.components.SketchButton} text={idea.text} ideaIds={[idea.id]} />
 * ```
 *
 * Pages: the list (sketch something, sketches, in use, from others), a prototype (a preview on sample data
 * before installing; in use, its pieces for real, what its code may do and did), sharing one, the person's model
 * and budget, and the owner's reviews. Generated code runs in `PrototypeFrame`: a sandboxed frame whose only way
 * out is `window.app`, answered here (preview: sample data; installed: `bridge`, as the person).
 */
import { formatDate, formatDateTime, deviceTimeZone } from "@hakeee/i18n";
import { useLanguage } from "@hakeee/i18n/react";
import type { AnyContract } from "@hakeee/module-host";
import { Link, PersonName, useCan, useNavigate, useVaultUnlocked, webModule, type ModuleRpcError, type PageProps } from "@hakeee/module-host/web";
import { answerText, checkAnswers, type FormField } from "@hakeee/module-kit/forms";
import { Badge, Button, Card, CardContent, Checkbox, CopyField, FormFields, Input, Label, Textarea, useConfirm, type FormValues } from "@hakeee/ui";
import type { UseQueryResult } from "@tanstack/react-query";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { CONFIRM_OPS, appOf, sampleEntries, type Bundle, type BridgeOp, type Grant, type Piece } from "./bundle.js";
import { prototypesContract, type DueRemindersProps, type Prototype, type Share, type SketchButtonProps } from "./contract.js";
import { SANDBOX, frameDocument, isFrameMessage, type PageMessage } from "./frame.js";
import { prototypesStrings } from "./strings.js";

export { prototypesStrings } from "./strings.js";

export interface PrototypesWebOptions {
  /** The collections module's contract: lists, quick adds and charts on prototypes' pages. */
  collections?: AnyContract;
}

interface ListInfo {
  id: number;
  name: string;
  fields: FormField[];
  entries: number;
}
interface EntryInfo {
  id: number;
  values: Record<string, unknown>;
  createdAt: string;
}
type Hooks<I, O> = { useQuery(input: I, options?: { enabled?: boolean }): UseQueryResult<O, ModuleRpcError> };
interface ListsHooks {
  queries: {
    list: Hooks<Record<string, never>, ListInfo[]>;
    get: Hooks<{ id: number }, ListInfo>;
    entries: Hooks<{ collectionId: number; limit?: number }, EntryInfo[]>;
    measure: Hooks<{ metric: string; from: string; to: string; by?: "day" | "week" | "month" }, { total: number; series: { key: string; value: number }[] }>;
  };
}

const pad = (n: number) => String(n).padStart(2, "0");
const localDay = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** The prototypes web module, with the app's collections contract (lists on prototypes' pages need it). */
export function createPrototypesWeb(options: PrototypesWebOptions = {}) {
  const mod = webModule({ contract: prototypesContract, strings: prototypesStrings, requires: options.collections ? [options.collections] : [] });
  type T = ReturnType<typeof mod.useT>;
  const useApi = () => mod.useModule(prototypesContract);
  const useLists = () => (options.collections ? (mod.useModule(options.collections) as unknown as ListsHooks) : undefined);

  const weekdaysText = (t: T, days: readonly number[]) => (days.length === 7 ? t("everyDay") : days.map((d) => t(`weekday.${d}` as never)).join(", "));
  const listName = (t: T, bundle: Bundle, ref: string | number, names: ReadonlyMap<number, string>) => {
    if (typeof ref === "number") return names.get(ref) ?? `#${ref}`;
    const piece = bundle.pieces.find((p) => p.kind === "collection" && `$${p.key}` === ref);
    return piece && piece.kind === "collection" ? t("newList", { name: piece.name }) : ref;
  };

  /**
   * The button that starts a model call I asked for. With a cloud model it first shows what goes along, off this
   * machine, with a tick box for each idea and each list; with a local one it just sends.
   */
  function GoingAlong({
    purpose,
    prototypeId,
    ideas,
    label,
    title,
    size,
    variant = "secondary",
    disabled,
    onSend,
  }: {
    purpose: "bundle" | "code";
    prototypeId?: number;
    ideas: readonly { key: string; text: string }[];
    label: string;
    title?: string;
    size?: "sm";
    variant?: "secondary" | "default";
    disabled?: boolean;
    /** `cloud`: sent from the list of what goes along, to a model off this machine (the request says so). */
    onSend(choice: { ideas: string[]; lists?: string[]; cloud: boolean }): void;
  }) {
    const t = mod.useT();
    const api = useApi();
    const [open, setOpen] = useState(false);
    const model = api.queries.modelOf.useQuery(prototypeId === undefined ? { purpose } : { purpose, prototypeId });
    const lists = useLists()?.queries.list.useQuery({}, { enabled: open });
    const [offIdeas, setOffIdeas] = useState<string[]>([]);
    const [offLists, setOffLists] = useState<string[]>([]);
    const [checking, setChecking] = useState(false);
    const names = (lists?.data ?? []).map((l) => l.name);
    const toggle = (list: string[], set: (v: string[]) => void, key: string) => set(list.includes(key) ? list.filter((k) => k !== key) : [...list, key]);
    const modelName = model.data?.name ?? t("unknownModel");
    // Shown once it's known which model it would be: sending first and checking after would be too late.
    if (model.isPending) return null;
    if (!open)
      return (
        <Button
          type="button"
          size={size}
          variant={variant}
          title={title}
          disabled={disabled || checking}
          onClick={async () => {
            // Asked again now, not from an answer that may be stale (the route may have changed since). Only a model
            // known to be local skips the list: one that couldn't be told is treated as off this machine.
            setChecking(true);
            const fresh = await model.refetch().finally(() => setChecking(false));
            if (!fresh.isError && fresh.data?.kind === "local") onSend({ ideas: ideas.map((i) => i.key), cloud: false });
            else setOpen(true);
          }}
        >
          {label}
        </Button>
      );
    return (
      <div role="group" aria-label={t("goingAlong", { model: modelName })} className="space-y-2 rounded-md border px-3 py-2 text-sm">
        <p>{t("goingAlong", { model: modelName })}</p>
        {ideas.map((i) => (
          <label key={i.key} className="flex items-start gap-2">
            <input type="checkbox" checked={!offIdeas.includes(i.key)} onChange={() => toggle(offIdeas, setOffIdeas, i.key)} />
            <span>{i.text}</span>
          </label>
        ))}
        {names.length > 0 && <p className="text-xs text-muted-foreground">{t("goingAlongLists")}</p>}
        {names.map((n) => (
          <label key={n} className="flex items-center gap-2">
            <input type="checkbox" checked={!offLists.includes(n)} onChange={() => toggle(offLists, setOffLists, n)} />
            <span>{n}</span>
          </label>
        ))}
        <p className="text-xs text-muted-foreground">{t(purpose === "bundle" ? "goingAlongHabits" : "goingAlongSketch")}</p>
        <div className="flex gap-2">
          {/* type="button": the panel may sit in a form (SketchBox), which must not send a second time. */}
          <Button
            type="button"
            size="sm"
            disabled={disabled || (lists !== undefined && lists.isPending)}
            onClick={() => {
              setOpen(false);
              onSend({ ideas: ideas.map((i) => i.key).filter((k) => !offIdeas.includes(k)), lists: names.filter((n) => !offLists.includes(n)), cloud: true });
            }}
          >
            {t("send")}
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>
            {t("cancel")}
          </Button>
        </div>
      </div>
    );
  }

  function ErrorLine({ show }: { show: boolean }) {
    const t = mod.useT();
    return show ? (
      <p role="alert" className="text-sm text-destructive">
        {t("error.other")}
      </p>
    ) : null;
  }

  // --- the list ------------------------------------------------------------------------------

  function ListPage() {
    const t = mod.useT();
    const api = useApi();
    const unlocked = useVaultUnlocked();
    const list = api.queries.list.useQuery({}, { enabled: unlocked });
    const templates = api.queries.templates.useQuery({});
    const shares = api.queries.shares.useQuery({});
    const canReview = useCan("prototypes:reviews");
    const items = list.data ?? [];
    const sketches = items.filter((p) => p.status === "generating" || p.status === "draft" || p.status === "failed");
    const inUse = items.filter((p) => p.status === "installed");
    return (
      <div className="mx-auto max-w-2xl space-y-6 p-4">
        <header className="space-y-1">
          <h1 className="text-xl font-semibold">{t("title")}</h1>
          <p className="text-sm text-muted-foreground">{t("intro")}</p>
          <p className="flex flex-wrap gap-3 text-sm">
            <Link to={prototypesContract.pages.settings} className="underline">
              {t("settings")}
            </Link>
            {canReview && (
              <Link to={prototypesContract.pages.reviews} className="underline">
                {t("reviews")}
              </Link>
            )}
          </p>
        </header>
        {!unlocked && <p className="text-sm text-muted-foreground">{t("locked")}</p>}
        <SketchBox />
        {sketches.length > 0 && (
          <section aria-label={t("waiting")} className="space-y-2">
            <h2 className="font-medium">{t("waiting")}</h2>
            <ul className="space-y-2">
              {sketches.map((p) => (
                <SummaryRow key={p.id} p={p} />
              ))}
            </ul>
          </section>
        )}
        <section aria-label={t("inUse")} className="space-y-2">
          <h2 className="font-medium">{t("inUse")}</h2>
          {inUse.length ? (
            <ul className="space-y-2">
              {inUse.map((p) => (
                <SummaryRow key={p.id} p={p} />
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">{t("noneInUse")}</p>
          )}
        </section>
        <section aria-label={t("fromOthers")} className="space-y-2">
          <h2 className="font-medium">{t("fromOthers")}</h2>
          {templates.data?.length ? (
            <ul className="space-y-2">
              {templates.data.map((tpl) => (
                <TemplateRow key={tpl.id} id={tpl.id} title={tpl.title} description={tpl.description} tier={tpl.tier} credit={tpl.creditUserId} />
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">{t("noTemplates")}</p>
          )}
        </section>
        {(shares.data?.length ?? 0) > 0 && (
          <section aria-label={t("yourShares")} className="space-y-2">
            <h2 className="font-medium">{t("yourShares")}</h2>
            <ul className="space-y-1 text-sm">
              {shares.data!.map((s) => (
                <li key={s.id} className="flex justify-between gap-2">
                  <span>{s.title}</span>
                  <span className="text-muted-foreground">{t(`share.${s.status}`)}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    );
  }

  function SketchBox() {
    const t = mod.useT();
    const id = useId();
    const api = useApi();
    const go = useNavigate();
    const language = useLanguage();
    const [text, setText] = useState("");
    const sketch = api.commands.sketch.useMutation({
      onSuccess: (s) => {
        setText("");
        void api.queries.list.invalidate();
        go(prototypesContract.pages.detail, { id: s.id });
      },
    });
    return (
      <form
        className="space-y-2"
        // Sending goes through GoingAlong (what goes along first, with a cloud model), never a plain submit.
        onSubmit={(e) => e.preventDefault()}
      >
        <Label htmlFor={id}>{t("sketchLabel")}</Label>
        <Textarea id={id} rows={3} value={text} placeholder={t("sketchPlaceholder")} onChange={(e) => setText(e.target.value)} />
        <GoingAlong
          purpose="bundle"
          ideas={text.trim() ? [{ key: "text", text: text.trim() }] : []}
          label={t("sketch")}
          size="sm"
          variant="default"
          disabled={!text.trim() || sketch.isPending}
          onSend={(c) => {
            // Unticking what I wrote leaves nothing to sketch from.
            if (!c.ideas.length) return;
            sketch.mutate({ text: text.trim(), language, ...(c.lists ? { lists: c.lists } : {}), ...(c.cloud ? { cloud: true } : {}) });
          }}
        />
        <ErrorLine show={sketch.isError} />
      </form>
    );
  }

  function SummaryRow({
    p,
  }: {
    p: { id: number; title: string; description: string; status: Prototype["status"]; tier: Prototype["tier"]; origin: Prototype["origin"] };
  }) {
    const t = mod.useT();
    return (
      <li className="flex flex-wrap items-baseline justify-between gap-2 rounded-md border bg-card px-3 py-2">
        <div className="space-y-0.5">
          <Link to={prototypesContract.pages.detail} params={{ id: p.id }} className="font-medium hover:underline">
            {p.title || t("status.generating")}
          </Link>
          {p.description && <p className="text-sm text-muted-foreground">{p.description}</p>}
        </div>
        <div className="flex gap-1">
          <Badge variant="secondary">{t(`status.${p.status}`)}</Badge>
          {p.tier === "code" && <Badge variant="outline">{t("tier.code")}</Badge>}
        </div>
      </li>
    );
  }

  function TemplateRow({
    id,
    title,
    description,
    tier,
    credit,
  }: {
    id: number;
    title: string;
    description: string;
    tier: "bundle" | "code";
    credit: number | null;
  }) {
    const t = mod.useT();
    const api = useApi();
    const go = useNavigate();
    const install = api.commands.installTemplate.useMutation({ onSuccess: (s) => go(prototypesContract.pages.detail, { id: s.id }) });
    return (
      <li className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-card px-3 py-2">
        <div className="space-y-0.5">
          <p className="font-medium">
            {title} {tier === "code" && <Badge variant="outline">{t("tier.code")}</Badge>}
          </p>
          {description && <p className="text-sm text-muted-foreground">{description}</p>}
          {credit !== null && (
            <p className="text-xs text-muted-foreground">
              {t("byAuthor", { name: "" })}
              <PersonName id={credit} />
            </p>
          )}
        </div>
        <Button size="sm" variant="secondary" disabled={install.isPending} onClick={() => install.mutate({ id })}>
          {t("tryTemplate")}
        </Button>
      </li>
    );
  }

  // --- one prototype ---------------------------------------------------------------------------

  function DetailPage({ params }: PageProps<typeof prototypesContract.pages.detail>) {
    const t = mod.useT();
    const api = useApi();
    const unlocked = useVaultUnlocked();
    const proto = api.queries.get.useQuery({ id: params.id }, { enabled: unlocked });
    const p = proto.data;
    const status = p?.status;
    useEffect(() => {
      if (status === "installed") void api.commands.touch.call({ id: params.id }).catch(() => undefined);
    }, [status, params.id, api]);
    if (!unlocked) return <p className="p-4 text-sm text-muted-foreground">{t("locked")}</p>;
    if (!p) return <ErrorLine show={proto.isError} />;
    return (
      <div className="mx-auto max-w-2xl space-y-6 p-4">
        <header className="space-y-2">
          <h1 className="text-xl font-semibold">{p.title || t("status.generating")}</h1>
          {p.description && <p className="text-sm text-muted-foreground">{p.description}</p>}
          <div className="flex flex-wrap gap-1">
            <Badge variant="secondary">{t(`status.${p.status}`)}</Badge>
            <Badge variant="outline">{t(`tier.${p.tier}`)}</Badge>
            <Badge variant="outline">{t(`origin.${p.origin}`)}</Badge>
          </div>
        </header>
        {p.status === "generating" && (
          <p role="status" className="text-sm">
            {t("sketching")}
          </p>
        )}
        {p.status === "failed" && <Failed p={p} />}
        {p.status === "draft" && <Draft p={p} />}
        {p.status === "installed" && <InUse p={p} />}
        {p.status === "removed" && <p className="text-sm text-muted-foreground">{t("removedNote")}</p>}
        {p.ideas.length > 0 && (
          <section aria-label={t("fromIdeas")} className="space-y-1">
            <h2 className="text-sm font-medium text-muted-foreground">{t("fromIdeas")}</h2>
            <ul className="list-disc space-y-1 pl-5 text-sm">
              {p.ideas.map((idea, i) => (
                <li key={i}>{idea}</li>
              ))}
            </ul>
          </section>
        )}
      </div>
    );
  }

  function Failed({ p }: { p: Prototype }) {
    const t = mod.useT();
    const api = useApi();
    const language = useLanguage();
    const retry = api.commands.sketch.useMutation();
    const discard = api.commands.discard.useMutation();
    const go = useNavigate();
    return (
      <div className="space-y-3">
        <p role="alert" className="text-sm text-destructive">
          {p.error}
        </p>
        <div className="flex gap-2">
          {p.ideas.length > 0 && (
            <GoingAlong
              purpose="bundle"
              ideas={[{ key: "text", text: p.ideas.join("\n") }]}
              label={t("tryAgain")}
              size="sm"
              variant="default"
              disabled={retry.isPending}
              onSend={(c) => {
                if (!c.ideas.length) return;
                retry.mutate(
                  { text: p.ideas.join("\n"), language, ...(c.lists ? { lists: c.lists } : {}), ...(c.cloud ? { cloud: true } : {}) },
                  { onSuccess: (s) => go(prototypesContract.pages.detail, { id: s.id }) },
                );
              }}
            />
          )}
          <Button
            size="sm"
            variant="ghost"
            disabled={discard.isPending}
            onClick={() => discard.mutate({ id: p.id }, { onSuccess: () => go(prototypesContract.pages.list) })}
          >
            {t("discard")}
          </Button>
        </div>
      </div>
    );
  }

  function Draft({ p }: { p: Prototype }) {
    const t = mod.useT();
    const api = useApi();
    const confirm = useConfirm();
    const go = useNavigate();
    const language = useLanguage();
    const install = api.commands.install.useMutation({ onSettled: () => api.invalidateAll() });
    const code = api.commands.buildCode.useMutation({ onSettled: () => api.invalidateAll() });
    const discard = api.commands.discard.useMutation({ onSuccess: () => go(prototypesContract.pages.list) });
    const bundle = p.bundle!;
    const app = appOf(bundle);
    return (
      <div className="space-y-4">
        <p className="rounded-md border border-dashed px-3 py-2 text-sm">{t("preview")}</p>
        {p.replacesId !== null && <p className="text-sm">{t("revisionOf")}</p>}
        <Pieces p={p} live={false} />
        {app && <Capabilities bundle={bundle} grants={null} />}
        <div className="flex flex-wrap items-center gap-2">
          <Button disabled={install.isPending} onClick={() => install.mutate({ id: p.id, timeZone: deviceTimeZone() })}>
            {t("install")}
          </Button>
          {!app && (
            <GoingAlong
              purpose="code"
              prototypeId={p.id}
              ideas={p.ideas.length ? [{ key: "ideas", text: p.ideas.join(" · ") }] : []}
              label={t("buildCode")}
              title={t("buildCodeHint")}
              disabled={code.isPending}
              onSend={(c) =>
                code.mutate({
                  id: p.id,
                  language,
                  ...(c.lists ? { lists: c.lists } : {}),
                  ...(p.ideas.length && !c.ideas.length ? { ideas: false } : {}),
                  ...(c.cloud ? { cloud: true } : {}),
                })
              }
            />
          )}
          <Button
            variant="ghost"
            disabled={discard.isPending}
            onClick={async () => {
              if (await confirm({ title: t("confirmDiscard"), confirmLabel: t("discard"), destructive: true })) discard.mutate({ id: p.id });
            }}
          >
            {t("discard")}
          </Button>
        </div>
        {!app && <p className="text-xs text-muted-foreground">{t("buildCodeHint")}</p>}
        <ErrorLine show={install.isError || code.isError || discard.isError} />
      </div>
    );
  }

  function InUse({ p }: { p: Prototype }) {
    const t = mod.useT();
    const api = useApi();
    const confirm = useConfirm();
    const language = useLanguage();
    const go = useNavigate();
    const uninstall = api.commands.uninstall.useMutation({ onSettled: () => api.invalidateAll() });
    const code = api.commands.buildCode.useMutation({ onSuccess: (s) => go(prototypesContract.pages.detail, { id: s.id }) });
    const ask = async (keepData: boolean) => {
      const ok = await confirm({
        title: t(keepData ? "confirmRemove" : "confirmRemoveAll", { title: p.title }),
        ...(keepData ? { description: t("confirmRemoveHint") } : {}),
        confirmLabel: t("remove"),
        destructive: true,
      });
      if (ok) uninstall.mutate({ id: p.id, keepData });
    };
    return (
      <div className="space-y-6">
        <Pieces p={p} live />
        {appOf(p.bundle!) && (
          <>
            <Capabilities bundle={p.bundle!} grants={p.grants} id={p.id} />
            <Activity id={p.id} />
          </>
        )}
        <div className="flex flex-wrap gap-2 border-t pt-4">
          <GoingAlong
            purpose="code"
            prototypeId={p.id}
            ideas={p.ideas.length ? [{ key: "ideas", text: p.ideas.join(" · ") }] : []}
            label={t("newVersion")}
            size="sm"
            disabled={code.isPending}
            onSend={(c) =>
              code.mutate({
                id: p.id,
                language,
                ...(c.lists ? { lists: c.lists } : {}),
                ...(p.ideas.length && !c.ideas.length ? { ideas: false } : {}),
                ...(c.cloud ? { cloud: true } : {}),
              })
            }
          />
          {!p.share || p.share.status === "withdrawn" || p.share.status === "declined" ? (
            <Link to={prototypesContract.pages.share} params={{ id: p.id }} className="inline-flex items-center text-sm underline">
              {t("share")}
            </Link>
          ) : (
            <Badge variant="secondary">{t(`share.${p.share.status}`)}</Badge>
          )}
          <Button size="sm" variant="ghost" disabled={uninstall.isPending} onClick={() => void ask(true)}>
            {t("remove")}
          </Button>
          <Button size="sm" variant="ghost" disabled={uninstall.isPending} onClick={() => void ask(false)}>
            {t("removeAll")}
          </Button>
        </div>
        <ErrorLine show={uninstall.isError || code.isError} />
      </div>
    );
  }

  /** What code may do, in plain words; with `grants`, as granted (and each can be taken back). */
  function Capabilities({ bundle, grants, id }: { bundle: Bundle; grants: readonly Grant[] | null; id?: number }) {
    const t = mod.useT();
    const api = useApi();
    const settings = api.queries.settings.useQuery({});
    const revoke = api.commands.revoke.useMutation({ onSettled: () => api.queries.get.invalidate() });
    const names = useListNames(grants?.flatMap((g) => ("collectionId" in g ? [g.collectionId] : [])) ?? []);
    const model = settings.data?.own && settings.data.ownFor === "everything" ? settings.data.own.model : (settings.data?.appModel?.name ?? "");
    const say = (kind: Grant["kind"], list: string) => t(`cap.${kind}`, { list, model });
    const rows: { key: string; text: string; grant?: Grant }[] = grants
      ? grants.map((g) => ({
          key: JSON.stringify(g),
          text: say(g.kind, "collectionId" in g ? (names.get(g.collectionId) ?? `#${g.collectionId}`) : ""),
          grant: g,
        }))
      : (appOf(bundle)?.capabilities ?? []).map((c) => ({
          key: JSON.stringify(c),
          text: say(c.kind, "collection" in c ? listName(t, bundle, c.collection, names) : ""),
        }));
    return (
      <section aria-label={grants ? t("mayDo") : t("willBeAble")} className="space-y-2">
        <h2 className="font-medium">{grants ? t("mayDo") : t("willBeAble")}</h2>
        {rows.length ? (
          <ul className="space-y-1 text-sm">
            {rows.map((r) => (
              <li key={r.key} className="flex items-center justify-between gap-2">
                <span>{r.text}</span>
                {r.grant && id !== undefined && (
                  <Button size="sm" variant="ghost" disabled={revoke.isPending} onClick={() => revoke.mutate({ id, grant: r.grant! })}>
                    {t("revoke")}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">{t("nothingGranted")}</p>
        )}
      </section>
    );
  }

  /** Names of the person's lists, by id (for grants on lists that existed before). */
  function useListNames(ids: readonly number[]): Map<number, string> {
    const lists = useLists();
    const first = lists?.queries.get.useQuery({ id: ids[0] ?? 0 }, { enabled: ids.length > 0 });
    const second = lists?.queries.get.useQuery({ id: ids[1] ?? 0 }, { enabled: ids.length > 1 });
    const out = new Map<number, string>();
    for (const q of [first, second]) if (q?.data) out.set(q.data.id, q.data.name);
    return out;
  }

  function Activity({ id }: { id: number }) {
    const t = mod.useT();
    const language = useLanguage();
    const log = useApi().queries.activity.useQuery({ id });
    return (
      <section aria-label={t("activity")} className="space-y-2">
        <h2 className="font-medium">{t("activity")}</h2>
        {log.data?.length ? (
          <ul className="space-y-0.5 text-xs text-muted-foreground">
            {log.data.slice(0, 15).map((a, i) => (
              <li key={i}>
                {formatDateTime(a.at, language, deviceTimeZone())} · {a.op} · {t(`outcome.${a.outcome}`)}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">{t("noActivity")}</p>
        )}
      </section>
    );
  }

  // --- pieces ------------------------------------------------------------------------------------

  /** A bundle's pieces, for real (`live`) or as a preview on sample data. */
  function Pieces({ p, live }: { p: Prototype; live: boolean }) {
    const bundle = p.bundle!;
    const data = useApi().queries.data.useQuery({ id: p.id }, { enabled: live }).data ?? {};
    // A preview keeps what's added to it in memory only.
    const [samples, setSamples] = useState<Record<string, Record<string, unknown>[]>>({});
    const sampleOf = (key: string, fields: readonly FormField[]) => samples[key] ?? sampleEntries(fields);
    const ctx: PieceCtx = {
      p,
      bundle,
      live,
      data,
      listOf: (ref) => (typeof ref === "number" ? ref : p.lists[ref.slice(1)]),
      pieceOf: (ref) =>
        typeof ref === "string"
          ? bundle.pieces.find((x): x is Extract<Piece, { kind: "collection" }> => x.kind === "collection" && `$${x.key}` === ref)
          : undefined,
      samples: (ref) => {
        const piece = typeof ref === "string" ? bundle.pieces.find((x) => x.kind === "collection" && `$${x.key}` === ref) : undefined;
        return piece && piece.kind === "collection" ? sampleOf(piece.key, piece.fields) : [];
      },
      addSample: (ref, values) => {
        const piece = typeof ref === "string" ? bundle.pieces.find((x) => x.kind === "collection" && `$${x.key}` === ref) : undefined;
        if (piece && piece.kind === "collection") setSamples((s) => ({ ...s, [piece.key]: [values, ...sampleOf(piece.key, piece.fields)] }));
      },
    };
    return (
      <div className="space-y-4">
        {bundle.pieces.map((piece, i) => (
          <PieceView key={i} piece={piece} ctx={ctx} />
        ))}
      </div>
    );
  }
  interface PieceCtx {
    p: Prototype;
    bundle: Bundle;
    live: boolean;
    data: Record<string, string>;
    listOf(ref: string | number): number | undefined;
    pieceOf(ref: string | number): Extract<Piece, { kind: "collection" }> | undefined;
    samples(ref: string | number): Record<string, unknown>[];
    addSample(ref: string | number, values: Record<string, unknown>): void;
  }

  function PieceView({ piece, ctx }: { piece: Piece; ctx: PieceCtx }) {
    const t = mod.useT();
    switch (piece.kind) {
      case "collection":
        return <ListPiece piece={piece} ctx={ctx} />;
      case "quickAdd":
        return <QuickAddPiece piece={piece} ctx={ctx} />;
      case "list":
        return <EntriesPiece piece={piece} ctx={ctx} />;
      case "chart":
        return <ChartPiece piece={piece} ctx={ctx} />;
      case "prompt":
        return <PromptPiece piece={piece} ctx={ctx} />;
      case "note":
        return <NotePiece piece={piece} ctx={ctx} />;
      case "reminder":
        return <p className="text-sm">{t("remindsYou", { text: piece.text, days: weekdaysText(t, piece.weekdays), time: piece.time })}</p>;
      case "pin":
        return (
          <p className="text-sm text-muted-foreground">
            {piece.when ? t("pinnedWhen", { weekday: t(`weekday.${piece.when.weekday}` as never), part: t(`part.${piece.when.part}` as never) }) : t("pinned")}
          </p>
        );
      case "app":
        return <AppPiece ctx={ctx} />;
    }
  }

  function ListPiece({ piece, ctx }: { piece: Extract<Piece, { kind: "collection" }>; ctx: PieceCtx }) {
    const t = mod.useT();
    const id = ctx.live ? ctx.p.lists[piece.key] : undefined;
    return (
      <Card>
        <CardContent className="space-y-1 pt-4 text-sm">
          <p className="font-medium">{t("piece.list", { name: piece.name })}</p>
          <p className="text-muted-foreground">{t("piece.listFields", { fields: piece.fields.map((f) => f.label).join(", ") })}</p>
          {id !== undefined && (
            <a href={`/collections/${id}`} className="underline">
              {t("openList")}
            </a>
          )}
        </CardContent>
      </Card>
    );
  }

  function QuickAddPiece({ piece, ctx }: { piece: Extract<Piece, { kind: "quickAdd" }>; ctx: PieceCtx }) {
    const t = mod.useT();
    const id = ctx.listOf(piece.collection);
    const [values, setValues] = useState<FormValues>({});
    const [done, setDone] = useState(false);
    const fields = ctx.pieceOf(piece.collection)?.fields;
    if (ctx.live && id !== undefined && options.collections)
      return <mod.Component of={(options.collections.components as Record<string, never>)["QuickAdd"]!} collectionId={id} />;
    if (!fields) return null;
    return (
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          const { answers, problems } = checkAnswers(fields, values);
          if (problems.length) return;
          ctx.addSample(piece.collection, answers);
          setValues({});
          setDone(true);
        }}
      >
        <FormFields fields={fields} values={values} onChange={setValues} />
        <div className="flex items-center gap-2">
          <Button type="submit" size="sm">
            {t("add")}
          </Button>
          {done && <span className="text-sm text-muted-foreground">{t("added")}</span>}
        </div>
      </form>
    );
  }

  function useEntries(ref: string | number, ctx: PieceCtx, limit: number) {
    const lists = useLists();
    const id = ctx.listOf(ref);
    const live = ctx.live && id !== undefined;
    const list = lists?.queries.get.useQuery({ id: id ?? 0 }, { enabled: live });
    const entries = lists?.queries.entries.useQuery({ collectionId: id ?? 0, limit }, { enabled: live });
    if (live) return { fields: list?.data?.fields ?? [], name: list?.data?.name ?? "", entries: (entries?.data ?? []).map((e) => e.values) };
    const piece = ctx.pieceOf(ref);
    return { fields: piece?.fields ?? [], name: piece?.name ?? "", entries: ctx.samples(ref).slice(0, limit) };
  }

  function EntriesPiece({ piece, ctx }: { piece: Extract<Piece, { kind: "list" }>; ctx: PieceCtx }) {
    const t = mod.useT();
    const { fields, entries } = useEntries(piece.collection, ctx, piece.limit);
    const shown = fields.filter((f) => f.kind !== "info").slice(0, 4);
    return (
      <section aria-label={piece.label} className="space-y-2">
        <h2 className="font-medium">{piece.label}</h2>
        {entries.length ? (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-muted-foreground">
                {shown.map((f) => (
                  <th key={f.key} className="font-normal">
                    {f.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {entries.map((e, i) => (
                <tr key={i} className="border-t">
                  {shown.map((f) => (
                    <td key={f.key} className="py-1 pr-2">
                      {answerText(f, e[f.key] as never)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="text-sm text-muted-foreground">{t("noEntries")}</p>
        )}
      </section>
    );
  }

  /** The period a chart covers: the last `span` days, weeks (from Monday) or months, to today. */
  const periodOf = (by: "day" | "week" | "month", span: number) => {
    const today = new Date();
    const from = new Date(today);
    if (by === "day") from.setDate(from.getDate() - (span - 1));
    else if (by === "week") from.setDate(from.getDate() - ((from.getDay() + 6) % 7) - 7 * (span - 1));
    else from.setMonth(from.getMonth() - (span - 1), 1);
    return { from: localDay(from), to: localDay(today) };
  };

  function ChartPiece({ piece, ctx }: { piece: Extract<Piece, { kind: "chart" }>; ctx: PieceCtx }) {
    const t = mod.useT();
    const lists = useLists();
    const id = ctx.listOf(piece.collection);
    const live = ctx.live && id !== undefined;
    const { from, to } = periodOf(piece.by, piece.span);
    const measured = lists?.queries.measure.useQuery({ metric: `added.${id ?? 0}`, from, to, by: piece.by }, { enabled: live });
    const series = live
      ? (measured?.data?.series ?? [])
      : Array.from({ length: piece.span }, (_, i) => ({ key: String(i), value: [1, 3, 2, 4, 2, 5, 3, 4][i % 8]! }));
    const max = Math.max(1, ...series.map((s) => s.value));
    const total = series.reduce((n, s) => n + s.value, 0);
    return (
      <section aria-label={piece.label} className="space-y-2">
        <div className="flex items-baseline justify-between">
          <h2 className="font-medium">{piece.label}</h2>
          <span className="text-sm text-muted-foreground">{t("total", { count: total })}</span>
        </div>
        <div className="flex h-24 items-end gap-1" role="img" aria-label={`${piece.label}: ${series.map((s) => s.value).join(", ")}`}>
          {series.map((s) => (
            <div
              key={s.key}
              title={`${s.key}: ${s.value}`}
              className="flex-1 rounded-t bg-primary/70"
              style={{ height: `${Math.max(4, (s.value / max) * 100)}%` }}
            />
          ))}
        </div>
      </section>
    );
  }

  function PromptPiece({ piece, ctx }: { piece: Extract<Piece, { kind: "prompt" }>; ctx: PieceCtx }) {
    const t = mod.useT();
    const api = useApi();
    const language = useLanguage();
    const settings = api.queries.settings.useQuery({}, { enabled: ctx.live });
    const ask = api.commands.ask.useMutation({ onSettled: () => api.queries.data.invalidate() });
    const s = settings.data;
    const own = s?.own && s.ownFor === "everything";
    const model = own ? s!.own!.model : (s?.appModel?.name ?? "");
    const cloud = own || s?.appModel?.kind === "cloud";
    const answer = ctx.data[`answer:${piece.key}`];
    const list = piece.collection !== undefined ? listName(t, ctx.bundle, piece.collection, new Map()) : null;
    return (
      <Card>
        <CardContent className="space-y-2 pt-4">
          <p className="text-sm">{piece.text}</p>
          {ctx.live ? (
            <>
              <Button size="sm" disabled={ask.isPending} onClick={() => ask.mutate({ id: ctx.p.id, key: piece.key, language })}>
                {ask.isPending ? t("asking") : piece.label}
              </Button>
              {list && model && <p className="text-xs text-muted-foreground">{t(cloud ? "askSendsCloud" : "askSends", { list, model })}</p>}
              {answer && (
                <div className="space-y-1">
                  <p className="text-xs font-medium text-muted-foreground">{t("answer")}</p>
                  <p className="whitespace-pre-wrap text-sm">{answer}</p>
                </div>
              )}
              <ErrorLine show={ask.isError} />
            </>
          ) : (
            <p className="text-xs text-muted-foreground">
              {piece.label}: {t("askPreview")}
            </p>
          )}
        </CardContent>
      </Card>
    );
  }

  function NotePiece({ piece, ctx }: { piece: Extract<Piece, { kind: "note" }>; ctx: PieceCtx }) {
    const t = mod.useT();
    const id = useId();
    const api = useApi();
    const stored = ctx.data[`note:${piece.key}`];
    const [text, setText] = useState<string | null>(null);
    const save = api.commands.saveNote.useMutation({ onSuccess: () => setText(null), onSettled: () => api.queries.data.invalidate() });
    const value = text ?? stored ?? piece.text;
    return (
      <section className="space-y-2">
        <Label htmlFor={id}>{piece.label}</Label>
        <Textarea id={id} rows={4} value={value} readOnly={!ctx.live} onChange={(e) => setText(e.target.value)} />
        {ctx.live && text !== null && (
          <Button size="sm" variant="secondary" disabled={save.isPending} onClick={() => save.mutate({ id: ctx.p.id, key: piece.key, text })}>
            {t("save")}
          </Button>
        )}
        <ErrorLine show={save.isError} />
      </section>
    );
  }

  function AppPiece({ ctx }: { ctx: PieceCtx }) {
    const code = useApi().queries.code.useQuery({ id: ctx.p.id });
    if (!code.data) return <ErrorLine show={code.isError} />;
    return <PrototypeFrame id={ctx.p.id} title={ctx.p.title} html={code.data.html} bundle={ctx.bundle} preview={!ctx.live} />;
  }

  /**
   * Generated code in its sandbox. Its only way out is `window.app`: each call arrives here as a message from
   * that frame, and is answered from sample data (a preview) or made as the person through `bridge` (which checks
   * its grants on the server). Real data goes only to a frame that could block navigation; a frame that loads a
   * second time (it navigated) is stopped.
   */
  function PrototypeFrame({ id, title, html, bundle, preview }: { id: number; title: string; html: string; bundle: Bundle; preview: boolean }) {
    const t = mod.useT();
    const api = useApi();
    const confirm = useConfirm();
    const language = useLanguage();
    const ref = useRef<HTMLIFrameElement>(null);
    const [height, setHeight] = useState(320);
    const [problem, setProblem] = useState<"unguarded" | "left" | null>(null);
    const doc = useMemo(() => frameDocument(html), [html]);
    // A preview's data: sample entries per list, its notes, all in memory.
    const sample = useRef(new Map<string, EntryInfo[]>());
    const store = useRef(new Map<string, unknown>());

    useEffect(() => {
      const frame = ref.current;
      if (!frame) return;
      let guarded: boolean | null = null;
      let loads = 0;
      const onLoad = () => {
        if (++loads > 1) setProblem("left");
      };
      const listPiece = (raw: unknown) => {
        const key = typeof raw === "string" ? raw.replace(/^\$/, "") : undefined;
        return bundle.pieces.find((p): p is Extract<Piece, { kind: "collection" }> => p.kind === "collection" && p.key === key);
      };
      const samplesOf = (raw: unknown) => {
        const piece = listPiece(raw);
        const key = piece?.key ?? String(raw);
        if (!sample.current.has(key))
          sample.current.set(
            key,
            sampleEntries(piece?.fields ?? []).map((values, i) => ({ id: -(i + 1), values, createdAt: new Date(Date.now() - i * 86_400_000).toISOString() })),
          );
        return sample.current.get(key)!;
      };
      const previewAnswer = (op: BridgeOp, input: Record<string, unknown>): unknown => {
        switch (op) {
          case "collection": {
            const piece = listPiece(input.collection);
            return { id: 0, name: piece?.name ?? "", fields: piece?.fields ?? [] };
          }
          case "entries":
            return samplesOf(input.collection).slice(0, typeof input.limit === "number" ? input.limit : 100);
          case "add": {
            const entry = { id: -Date.now(), values: (input.values ?? {}) as Record<string, unknown>, createdAt: new Date().toISOString() };
            samplesOf(input.collection).unshift(entry);
            return entry;
          }
          case "edit":
          case "remove": {
            for (const entries of sample.current.values()) {
              const i = entries.findIndex((e) => e.id === input.id);
              if (i < 0) continue;
              if (op === "remove") return (entries.splice(i, 1), { removed: true });
              entries[i] = { ...entries[i]!, values: (input.values ?? {}) as Record<string, unknown> };
              return entries[i];
            }
            return op === "remove" ? { removed: false } : null;
          }
          case "ask":
            return { text: t("askPreview") };
          case "load":
            return store.current.get(String(input.key)) ?? null;
          case "save":
            store.current.set(String(input.key), input.value ?? null);
            return { ok: true };
        }
      };
      const real = async (op: BridgeOp, input: Record<string, unknown>) => {
        if (guarded !== true) throw new Error("this browser can't contain it");
        if (CONFIRM_OPS.includes(op)) {
          const ok = await confirm({
            title: t("confirmOp", { title }),
            description: t(`confirmOp.${op as "edit" | "remove"}`),
            confirmLabel: t("allow"),
            destructive: op === "remove",
          });
          if (!ok) throw new Error("not allowed this time");
        }
        return (await api.commands.bridge.call({ id, op, input, language })).value;
      };
      const onMessage = async (event: MessageEvent) => {
        if (event.source !== frame.contentWindow || !isFrameMessage(event.data)) return;
        const m = event.data;
        if ("hello" in m) {
          // The first hello is the bootstrap's, sent before the generated code runs.
          if (guarded === null) guarded = m.guarded;
          if (!preview && !guarded) setProblem("unguarded");
          return;
        }
        if ("height" in m) return setHeight(Math.min(Math.max(Math.ceil(m.height), 120), 2400));
        const reply = (message: PageMessage) => frame.contentWindow?.postMessage(message, "*");
        try {
          const value = preview ? previewAnswer(m.op, m.input) : await real(m.op, m.input);
          reply({ __prototype: 1, id: m.id, ok: true, value: value ?? null });
        } catch (error) {
          reply({ __prototype: 1, id: m.id, ok: false, error: error instanceof Error ? error.message : "refused" });
        }
      };
      frame.addEventListener("load", onLoad);
      window.addEventListener("message", onMessage);
      return () => {
        frame.removeEventListener("load", onLoad);
        window.removeEventListener("message", onMessage);
      };
    }, [doc, preview, id, title, bundle, api, confirm, language, t]);

    if (problem)
      return (
        <p role="alert" className="rounded-md border px-3 py-2 text-sm text-destructive">
          {t(problem === "left" ? "frameLeft" : "frameUnguarded")}
        </p>
      );
    return (
      <iframe
        ref={ref}
        title={t("frameTitle", { title })}
        sandbox={SANDBOX}
        srcDoc={doc}
        referrerPolicy="no-referrer"
        className="w-full rounded-md border bg-card"
        style={{ height }}
      />
    );
  }

  // --- sharing -----------------------------------------------------------------------------------

  function SharePage({ params }: PageProps<typeof prototypesContract.pages.share>) {
    const t = mod.useT();
    const api = useApi();
    const unlocked = useVaultUnlocked();
    const go = useNavigate();
    const p = api.queries.get.useQuery({ id: params.id }, { enabled: unlocked }).data;
    const [includeIdea, setIncludeIdea] = useState(false);
    const [credit, setCredit] = useState(false);
    const share = api.commands.share.useMutation({ onSettled: () => api.invalidateAll() });
    const withdraw = api.commands.withdrawShare.useMutation({ onSettled: () => api.invalidateAll() });
    if (!unlocked) return <p className="p-4 text-sm text-muted-foreground">{t("locked")}</p>;
    if (!p?.bundle) return null;
    const open = p.share && (p.share.status === "pending" || p.share.status === "published" || p.share.status === "graduated");
    return (
      <div className="mx-auto max-w-2xl space-y-6 p-4">
        <header className="space-y-2">
          <h1 className="text-xl font-semibold">{t("shareTitle", { title: p.title })}</h1>
          <p className="text-sm text-muted-foreground">{t("shareIntro")}</p>
        </header>
        <section aria-label={t("shareWhat")} className="space-y-2">
          <h2 className="font-medium">{t("shareWhat")}</h2>
          <PiecesInWords bundle={p.bundle} />
        </section>
        {open ? (
          <div className="flex items-center gap-2">
            <Badge variant="secondary">{t(`share.${p.share!.status}`)}</Badge>
            {p.share!.note && <span className="text-sm">{p.share!.note}</span>}
            {p.share!.status === "pending" && (
              <Button size="sm" variant="ghost" disabled={withdraw.isPending} onClick={() => withdraw.mutate({ id: p.share!.id })}>
                {t("withdraw")}
              </Button>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            {p.ideas.length > 0 && (
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={includeIdea} onCheckedChange={(v) => setIncludeIdea(v === true)} />
                {t("includeIdea")}
              </label>
            )}
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={credit} onCheckedChange={(v) => setCredit(v === true)} />
              {t("credit")}
            </label>
            <div className="flex gap-2">
              <Button disabled={share.isPending} onClick={() => share.mutate({ id: p.id, includeIdea, credit })}>
                {t("shareIt")}
              </Button>
              <Button variant="ghost" onClick={() => go(prototypesContract.pages.detail, { id: p.id })}>
                {p.title}
              </Button>
            </div>
            {share.isSuccess && (
              <p role="status" className="text-sm">
                {t("shared")}
              </p>
            )}
          </div>
        )}
        <ErrorLine show={share.isError || withdraw.isError} />
      </div>
    );
  }

  /** A bundle described in words, as the owner and the sharer see it. */
  function PiecesInWords({ bundle }: { bundle: Bundle }) {
    const t = mod.useT();
    const names = new Map<number, string>();
    return (
      <ul className="list-disc space-y-1 pl-5 text-sm">
        {bundle.pieces.map((piece, i) => {
          let text: ReactNode;
          switch (piece.kind) {
            case "collection":
              text = `${t("piece.list", { name: piece.name })}. ${t("piece.listFields", { fields: piece.fields.map((f) => f.label).join(", ") })}`;
              break;
            case "quickAdd":
              text = `${t("add")}: ${listName(t, bundle, piece.collection, names)}`;
              break;
            case "list":
            case "chart":
              text = `${piece.label} (${listName(t, bundle, piece.collection, names)})`;
              break;
            case "prompt":
              text = `${piece.label}: ${piece.text}`;
              break;
            case "note":
              text = piece.label;
              break;
            case "reminder":
              text = t("remindsYou", { text: piece.text, days: weekdaysText(t, piece.weekdays), time: piece.time });
              break;
            case "pin":
              text = t("pinned");
              break;
            case "app":
              text = (
                <details>
                  <summary>{t("shareCode", { size: piece.html.length })}</summary>
                  <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap rounded bg-muted p-2 text-xs">{piece.html}</pre>
                </details>
              );
              break;
          }
          return <li key={i}>{text}</li>;
        })}
      </ul>
    );
  }

  function ReviewsPage() {
    const t = mod.useT();
    const reviews = useApi().queries.reviews.useQuery({});
    return (
      <div className="mx-auto max-w-2xl space-y-6 p-4">
        <header className="space-y-1">
          <h1 className="text-xl font-semibold">{t("reviews")}</h1>
          <p className="text-sm text-muted-foreground">{t("reviewsIntro")}</p>
        </header>
        {reviews.data?.length ? (
          <ul className="space-y-4">
            {reviews.data.map((s) => (
              <Review key={s.id} share={s} />
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">{t("noReviews")}</p>
        )}
      </div>
    );
  }

  function Review({ share }: { share: Share }) {
    const t = mod.useT();
    const id = useId();
    const language = useLanguage();
    const api = useApi();
    const [note, setNote] = useState("");
    const [brief, setBrief] = useState(false);
    const decide = api.commands.decideShare.useMutation({ onSettled: () => api.invalidateAll() });
    const markdown = api.queries.brief.useQuery({ shareId: share.id }, { enabled: brief });
    const go = (decision: "publish" | "graduate" | "decline") => decide.mutate({ id: share.id, decision, ...(note.trim() ? { note: note.trim() } : {}) });
    return (
      <li>
        <Card>
          <CardContent className="space-y-3 pt-4">
            <div className="space-y-0.5">
              <p className="font-medium">
                {share.title} {share.tier === "code" && <Badge variant="outline">{t("tier.code")}</Badge>}
              </p>
              {share.description && <p className="text-sm text-muted-foreground">{share.description}</p>}
              <p className="text-xs text-muted-foreground">
                {t("by")}: {share.creditUserId !== null ? <PersonName id={share.creditUserId} /> : t("anonymous")} ·{" "}
                {formatDate(share.createdAt.slice(0, 10), language)}
              </p>
            </div>
            <PiecesInWords bundle={share.bundle} />
            {share.idea && (
              <div className="space-y-1">
                <p className="text-xs font-medium text-muted-foreground">{t("ideaShared")}</p>
                <p className="whitespace-pre-wrap text-sm">{share.idea}</p>
              </div>
            )}
            <div className="space-y-1">
              <Label htmlFor={id}>{t("note")}</Label>
              <Input id={id} value={note} onChange={(e) => setNote(e.target.value)} />
            </div>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" disabled={decide.isPending} onClick={() => go("publish")}>
                {t("publish")}
              </Button>
              <Button size="sm" variant="secondary" disabled={decide.isPending} onClick={() => go("graduate")}>
                {t("graduate")}
              </Button>
              <Button size="sm" variant="ghost" disabled={decide.isPending} onClick={() => go("decline")}>
                {t("decline")}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setBrief((b) => !b)}>
                {t("brief")}
              </Button>
            </div>
            {brief && markdown.data && (
              <div className="space-y-2">
                <CopyField value={markdown.data.markdown} label={t("copy")} />
                <pre className="max-h-80 overflow-auto whitespace-pre-wrap rounded bg-muted p-2 text-xs">{markdown.data.markdown}</pre>
              </div>
            )}
            <ErrorLine show={decide.isError} />
          </CardContent>
        </Card>
      </li>
    );
  }

  // --- settings ------------------------------------------------------------------------------------

  function SettingsPage() {
    const t = mod.useT();
    const ids = { url: useId(), model: useId(), key: useId(), budget: useId(), ownFor: useId() };
    const api = useApi();
    const unlocked = useVaultUnlocked();
    const settings = api.queries.settings.useQuery({}, { enabled: unlocked });
    const save = api.commands.saveSettings.useMutation({ onSettled: () => api.queries.settings.invalidate() });
    const s = settings.data;
    const [form, setForm] = useState<{ baseUrl: string; model: string; apiKey: string; ownFor: "code" | "everything"; budget: string } | null>(null);
    useEffect(() => {
      if (s && !form)
        setForm({
          baseUrl: s.own?.baseUrl ?? "",
          model: s.own?.model ?? "",
          apiKey: "",
          ownFor: s.ownFor,
          budget: s.monthlyTokens === null ? "" : String(s.monthlyTokens),
        });
    }, [s, form]);
    if (!unlocked) return <p className="p-4 text-sm text-muted-foreground">{t("locked")}</p>;
    if (!s || !form) return null;
    const set = (patch: Partial<typeof form>) => setForm({ ...form, ...patch });
    const submit = () =>
      save.mutate({
        ...(form.baseUrl.trim() && form.model.trim()
          ? { own: { baseUrl: form.baseUrl.trim(), model: form.model.trim(), ...(form.apiKey ? { apiKey: form.apiKey } : {}) } }
          : {}),
        ownFor: form.ownFor,
        monthlyTokens: form.budget.trim() ? Math.max(0, Math.floor(Number(form.budget))) : null,
      });
    return (
      <div className="mx-auto max-w-2xl space-y-6 p-4">
        <header className="space-y-1">
          <h1 className="text-xl font-semibold">{t("settings")}</h1>
          <p className="text-sm text-muted-foreground">{t("settingsIntro")}</p>
        </header>
        <p className="text-sm">{s.appModel ? t("appModel", { name: s.appModel.name }) : t("noAppModel")}</p>
        <p className="text-sm text-muted-foreground">{t("usage", { tokens: s.usage.tokens, own: s.usage.ownTokens })}</p>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <h2 className="font-medium">{t("ownModel")}</h2>
          <div className="space-y-1">
            <Label htmlFor={ids.url}>{t("baseUrl")}</Label>
            <Input id={ids.url} type="url" value={form.baseUrl} placeholder="https://api.openai.com" onChange={(e) => set({ baseUrl: e.target.value })} />
          </div>
          <div className="space-y-1">
            <Label htmlFor={ids.model}>{t("modelName")}</Label>
            <Input id={ids.model} value={form.model} onChange={(e) => set({ model: e.target.value })} />
          </div>
          <div className="space-y-1">
            <Label htmlFor={ids.key}>{t("apiKey")}</Label>
            <Input id={ids.key} type="password" autoComplete="off" value={form.apiKey} onChange={(e) => set({ apiKey: e.target.value })} />
            {s.own?.hasKey && <p className="text-xs text-muted-foreground">{t("keySaved")}</p>}
          </div>
          <div className="space-y-1">
            <Label htmlFor={ids.ownFor}>{t("ownFor")}</Label>
            <select
              id={ids.ownFor}
              className="block rounded-md border bg-background px-2 py-1 text-sm"
              value={form.ownFor}
              onChange={(e) => set({ ownFor: e.target.value as "code" | "everything" })}
            >
              <option value="code">{t("ownFor.code")}</option>
              <option value="everything">{t("ownFor.everything")}</option>
            </select>
          </div>
          <div className="space-y-1">
            <Label htmlFor={ids.budget}>{t("budget")}</Label>
            <Input id={ids.budget} inputMode="numeric" value={form.budget} onChange={(e) => set({ budget: e.target.value.replace(/[^\d]/g, "") })} />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" size="sm" disabled={save.isPending}>
              {t("save")}
            </Button>
            {s.own && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={save.isPending}
                onClick={() => {
                  save.mutate({ own: null });
                  set({ baseUrl: "", model: "", apiKey: "" });
                }}
              >
                {t("removeOwn")}
              </Button>
            )}
            {save.isSuccess && (
              <span role="status" className="text-sm text-muted-foreground">
                {t("saved")}
              </span>
            )}
          </div>
          {save.isError && (
            <p role="alert" className="text-sm text-destructive">
              {save.error.message}
            </p>
          )}
        </form>
      </div>
    );
  }

  // --- components for other pages ----------------------------------------------------------------------

  /** Turns some text (an idea) into a sketch, then opens it. */
  function SketchButton({ text, ideaIds, label }: SketchButtonProps) {
    const t = mod.useT();
    const api = useApi();
    const go = useNavigate();
    const language = useLanguage();
    const sketch = api.commands.sketch.useMutation({ onSuccess: (s) => go(prototypesContract.pages.detail, { id: s.id }) });
    return (
      <>
        <GoingAlong
          purpose="bundle"
          ideas={text ? [{ key: "text", text }] : []}
          label={label ?? t("sketchIdea")}
          size="sm"
          disabled={sketch.isPending}
          onSend={(c) => {
            // Unticking the idea leaves only the lists: there's nothing to sketch from then.
            if (text && !c.ideas.length) return;
            sketch.mutate({
              text,
              ...(ideaIds?.length ? { ideaIds: [...ideaIds] } : {}),
              language,
              ...(c.lists ? { lists: c.lists } : {}),
              ...(c.cloud ? { cloud: true } : {}),
            });
          }}
        />
        <ErrorLine show={sketch.isError} />
      </>
    );
  }

  /** Reminders whose time has come, with "done". Nothing when none are due. */
  function DueReminders({ title }: DueRemindersProps) {
    const t = mod.useT();
    const api = useApi();
    const unlocked = useVaultUnlocked();
    const reminders = api.queries.reminders.useQuery({}, { enabled: unlocked });
    const done = api.commands.doneReminder.useMutation({ onSettled: () => api.queries.reminders.invalidate() });
    const due = (reminders.data ?? []).filter((r) => r.due);
    if (!due.length) return null;
    return (
      <section aria-label={title ?? t("remindersTitle")} className="space-y-2">
        <h2 className="text-sm font-medium text-muted-foreground">{title ?? t("remindersTitle")}</h2>
        <ul className="space-y-2">
          {due.map((r) => (
            <li key={r.id} className="flex items-center justify-between gap-2 rounded-md border bg-card px-3 py-2">
              <span className="text-sm">
                <Link to={prototypesContract.pages.detail} params={{ id: r.prototypeId }} className="font-medium hover:underline">
                  {r.title}
                </Link>
                : {r.text}
              </span>
              <Button size="sm" variant="secondary" disabled={done.isPending} onClick={() => done.mutate({ id: r.id })}>
                {t("done")}
              </Button>
            </li>
          ))}
        </ul>
      </section>
    );
  }

  return mod.define({
    pages: { list: ListPage, detail: DetailPage, share: SharePage, settings: SettingsPage, reviews: ReviewsPage },
    nav: [
      {
        label: (t) => t("nav"),
        to: prototypesContract.pages.list,
        activeOn: [prototypesContract.pages.detail, prototypesContract.pages.share, prototypesContract.pages.settings, prototypesContract.pages.reviews],
        order: 800,
      },
    ],
    components: { SketchButton, DueReminders },
  });
}
