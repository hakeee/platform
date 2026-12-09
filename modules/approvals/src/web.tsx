/**
 * The approvals web part: the page (what waits for the caller, what they were
 * asked, their own requests, and all of them for `approvals:manage`),
 * `RecordApprovals` for a record's page and `ApprovalsBadge` for a header:
 *
 * ```tsx
 * <mod.Component of={approvalsContract.components.RecordApprovals} about={`client:${id}`} />
 * ```
 */
import { formatDate } from "@hakeee/i18n";
import { useLanguage } from "@hakeee/i18n/react";
import { Link, ModuleRpcError, PersonName, useCan, useMe, usePeople, webModule } from "@hakeee/module-host/web";
import { Alert, AlertDescription, Badge, Button, Checkbox, Field, Input, SegmentedControl, StatusBadge, Textarea, type StatusTone } from "@hakeee/ui";
import { useState } from "react";
import { approvalsContract, type RecordApprovalsProps, type Request, type Status } from "./contract.js";
import { approvalsStrings } from "./strings.js";

export { approvalsStrings } from "./strings.js";

const mod = webModule({ contract: approvalsContract, strings: approvalsStrings });
type T = ReturnType<typeof mod.useT>;

const problemText = (t: T, error: unknown) =>
  error instanceof ModuleRpcError && error.status === 403
    ? t("error.forbidden")
    : error instanceof ModuleRpcError && error.status === 409
      ? t("error.conflict")
      : t("error.other");
const TONE: Record<Status, StatusTone> = { pending: "warn", approved: "ok", rejected: "error", cancelled: "idle" };

function Problem({ text }: { text: string | null }) {
  return text ? (
    <Alert variant="destructive">
      <AlertDescription>{text}</AlertDescription>
    </Alert>
  ) : null;
}

/** One request: what, who asked, who's asked and what they decided; deciding it, or withdrawing it. */
function RequestCard({ request: r }: { request: Request }) {
  const t = mod.useT();
  const language = useLanguage();
  const api = mod.useModule(approvalsContract);
  const me = useMe();
  const manager = useCan("approvals:manage");
  const [comment, setComment] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const run = async (what: () => Promise<unknown>) => {
    setProblem(null);
    try {
      await what();
      await api.invalidateAll();
      setComment("");
    } catch (error) {
      setProblem(problemText(t, error));
    }
  };
  return (
    <article className="space-y-3 rounded-lg border p-4" aria-label={r.title}>
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-semibold">{r.title}</h3>
        {r.kindLabel && <Badge variant="secondary">{r.kindLabel}</Badge>}
        <StatusBadge tone={TONE[r.status]} className="ml-auto">
          {t(`status.${r.status}`)}
        </StatusBadge>
      </div>
      <p className="text-sm text-muted-foreground">
        {t("askedBy")} <PersonName id={r.requestedBy} className="text-foreground" /> · {formatDate(r.createdAt.slice(0, 10), language)}
        {r.about && <> · {r.about}</>} · {t(`mode.${r.mode}`)}
      </p>
      {r.details && <p className="whitespace-pre-wrap text-sm">{r.details}</p>}
      <ul className="space-y-1 text-sm">
        {r.steps.map((s) => (
          <li key={s.userId} className="flex flex-wrap items-baseline gap-2">
            <PersonName id={s.userId} />
            <span className="text-muted-foreground">{s.decision ? t(`status.${s.decision}`) : t("status.pending")}</span>
            {s.comment && <span className="italic">“{s.comment}”</span>}
          </li>
        ))}
      </ul>
      {r.mine && (
        <div className="flex flex-wrap items-end gap-2">
          <Field label={t("comment")} className="min-w-48 flex-1">
            <Input value={comment} maxLength={1000} onChange={(e) => setComment(e.target.value)} />
          </Field>
          <Button size="sm" onClick={() => void run(() => api.commands.decide.call({ id: r.id, approve: true, comment }))}>
            {t("approve")}
          </Button>
          <Button size="sm" variant="destructive" onClick={() => void run(() => api.commands.decide.call({ id: r.id, approve: false, comment }))}>
            {t("reject")}
          </Button>
        </div>
      )}
      {r.status === "pending" && (r.requestedBy === me || manager) && (
        <Button size="sm" variant="ghost" onClick={() => void run(() => api.commands.cancel.call({ id: r.id }))}>
          {t("withdraw")}
        </Button>
      )}
      <Problem text={problem} />
    </article>
  );
}

/** Asking for an approval: what, details, kind, whom, and whether any or all decide. */
function AskForm({ about, kind: fixedKind, onDone }: { about?: string; kind?: string; onDone(): void }) {
  const t = mod.useT();
  const language = useLanguage();
  const api = mod.useModule(approvalsContract);
  const kinds = api.queries.kinds.useQuery({ language });
  const people = usePeople();
  const me = useMe();
  const [title, setTitle] = useState("");
  const [details, setDetails] = useState("");
  const [kind, setKind] = useState(fixedKind ?? "");
  const [who, setWho] = useState<number[]>([]);
  const [mode, setMode] = useState<"any" | "all">("any");
  const [problem, setProblem] = useState<string | null>(null);
  const submit = async () => {
    // Without people picked, the kind's approvers are asked; without a kind, someone must be picked.
    if (!who.length && !kind) return setProblem(t("pickSomeone"));
    setProblem(null);
    try {
      await api.commands.ask.call({
        title,
        details,
        ...(kind && { kind }),
        ...(about && { about }),
        ...(who.length && { approvers: who, mode }),
      });
      await api.invalidateAll();
      onDone();
    } catch (error) {
      setProblem(problemText(t, error));
    }
  };
  return (
    <form
      className="max-w-xl space-y-3 rounded-lg border p-4"
      aria-label={t("newRequest")}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <Field label={t("what")}>
        <Input required value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
      </Field>
      <Field label={t("details")}>
        <Textarea value={details} maxLength={5000} onChange={(e) => setDetails(e.target.value)} />
      </Field>
      {!fixedKind && !!kinds.data?.length && (
        <Field label={t("kind")}>
          <select className="h-9 rounded-md border bg-background px-2 text-sm" value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="">{t("noKind")}</option>
            {kinds.data.map((k) => (
              <option key={k.value} value={k.value}>
                {k.label}
              </option>
            ))}
          </select>
        </Field>
      )}
      {people && (
        <fieldset className="space-y-1">
          <legend className="text-sm font-medium">{t("ask")}</legend>
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            {people
              .filter((p) => p.id !== me)
              .map((p) => (
                <label key={p.id} className="flex items-center gap-2 text-sm">
                  <Checkbox checked={who.includes(p.id)} onCheckedChange={(v) => setWho(v === true ? [...who, p.id] : who.filter((x) => x !== p.id))} />
                  {p.name}
                </label>
              ))}
          </div>
        </fieldset>
      )}
      {who.length > 1 && (
        <SegmentedControl
          aria-label={t("mode")}
          value={mode}
          onValueChange={setMode}
          options={[
            { value: "any", label: t("mode.any") },
            { value: "all", label: t("mode.all") },
          ]}
        />
      )}
      <Problem text={problem} />
      <div className="flex gap-2">
        <Button type="submit">{t("send")}</Button>
        <Button type="button" variant="ghost" onClick={onDone}>
          {t("cancel")}
        </Button>
      </div>
    </form>
  );
}

function List({ requests }: { requests: readonly Request[] | undefined }) {
  const t = mod.useT();
  if (!requests) return null;
  if (!requests.length) return <p className="text-sm text-muted-foreground">{t("nothing")}</p>;
  return (
    <div className="space-y-3">
      {requests.map((r) => (
        <RequestCard key={r.id} request={r} />
      ))}
    </div>
  );
}

type View = "toDecide" | "asked" | "mine" | "all";

function ApprovalsPage() {
  const t = mod.useT();
  const language = useLanguage();
  const api = mod.useModule(approvalsContract);
  const manager = useCan("approvals:manage");
  const [view, setView] = useState<View>("toDecide");
  const [asking, setAsking] = useState(false);
  const requests = api.queries.requests.useQuery({ view, language });
  const views: View[] = manager ? ["toDecide", "asked", "mine", "all"] : ["toDecide", "asked", "mine"];
  return (
    <main className="space-y-6">
      <header className="flex flex-wrap items-center gap-4">
        <h1 className="text-2xl font-semibold">{t("title")}</h1>
        {!asking && (
          <Button className="ml-auto" size="sm" onClick={() => setAsking(true)}>
            {t("newRequest")}
          </Button>
        )}
      </header>
      {asking && <AskForm onDone={() => setAsking(false)} />}
      <SegmentedControl aria-label={t("title")} value={view} onValueChange={setView} options={views.map((v) => ({ value: v, label: t(`view.${v}`) }))} />
      <List requests={requests.data} />
    </main>
  );
}

/** A record's approvals: its requests, deciding them, and asking for a new one about it. */
export function RecordApprovals({ about, title, kind }: RecordApprovalsProps) {
  const t = mod.useT();
  const language = useLanguage();
  const api = mod.useModule(approvalsContract);
  const requests = api.queries.requests.useQuery({ about, language });
  const [asking, setAsking] = useState(false);
  return (
    <section className="space-y-3" aria-label={title ?? t("title")}>
      <div className="flex items-center gap-3">
        <h2 className="text-lg font-semibold">{title ?? t("title")}</h2>
        {!asking && (
          <Button size="sm" variant="secondary" className="ml-auto" onClick={() => setAsking(true)}>
            {t("newRequest")}
          </Button>
        )}
      </div>
      {asking && <AskForm about={about} {...(kind && { kind })} onDone={() => setAsking(false)} />}
      <List requests={requests.data} />
    </section>
  );
}

/** How many requests wait for the caller's decision, linking to the page; nothing when none. */
export function ApprovalsBadge() {
  const t = mod.useT();
  const api = mod.useModule(approvalsContract);
  const waiting = api.queries.waiting.useQuery({});
  const count = waiting.data?.count ?? 0;
  if (!count) return null;
  return (
    <Link to={approvalsContract.pages.approvals} className="inline-flex items-center gap-1 text-sm hover:underline" title={`${t("waiting")}: ${count}`}>
      {t("nav")} <Badge>{count}</Badge>
    </Link>
  );
}

/** The approvals web module: the page, a nav entry, `RecordApprovals` and `ApprovalsBadge`. */
export const approvalsWeb = mod.define({
  pages: { approvals: ApprovalsPage },
  components: { RecordApprovals, ApprovalsBadge },
  nav: [{ label: (t) => t("nav"), to: approvalsContract.pages.approvals, order: 45 }],
});
export default approvalsWeb;
