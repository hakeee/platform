/**
 * The files web part: `FilesPanel`, shown by other modules' pages for one of
 * their records. Install `filesWeb` with the app's web modules; pages show it
 * through the contract:
 *
 * ```tsx
 * <mod.Component of={filesContract.components.FilesPanel} target={`client:${id}`} />
 * ```
 */
import { formatDateTime, formatNumber } from "@hakeee/i18n";
import { useLanguage } from "@hakeee/i18n/react";
import { ModuleRpcError, useCan, useMe, usePersonName, useWebHost, webModule, type WebHost } from "@hakeee/module-host/web";
import { Alert, AlertDescription, Badge, Button, Checkbox } from "@hakeee/ui";
import { useRef, useState, type DragEvent } from "react";
import { filesContract, type FileInfo, type FilesPanelProps } from "./contract.js";
import { filesStrings } from "./strings.js";

export { filesStrings } from "./strings.js";

const mod = webModule({ contract: filesContract, strings: filesStrings });
type T = ReturnType<typeof mod.useT>;

function problemText(t: T, error: unknown, name = ""): string {
  if (error instanceof ModuleRpcError) {
    if (error.status === 415) return t("error.type", { name });
    if (error.status === 413) return t("error.size", { name });
    if (error.status === 400 && /empty/.test(error.message)) return t("error.empty", { name });
    if (error.status === 403) return t("error.forbidden");
    if (error.status === 404) return t("error.notFound");
  }
  return t("error.other");
}

/** 1 234 B, 12,5 kB, 3,4 MB, as the language writes numbers. */
export function formatSize(bytes: number, language: string): string {
  const units = [
    ["byte", 1],
    ["kilobyte", 1024],
    ["megabyte", 1024 ** 2],
    ["gigabyte", 1024 ** 3],
  ] as const;
  const [unit, size] = [...units].reverse().find(([, s]) => bytes >= s) ?? units[0];
  return formatNumber(bytes / size, language, { style: "unit", unit, unitDisplay: "short", maximumFractionDigits: unit === "byte" ? 0 : 1 });
}

/** Sends a file's bytes to the upload route as they're read (no base64, nothing held in memory) and returns the stored file. */
async function send(host: WebHost, target: string, file: File): Promise<FileInfo> {
  const query = new URLSearchParams({ ref: target, name: file.name });
  const typed = file.type ? file : new File([file], file.name, { type: "application/octet-stream" });
  const response = await host.post(`/files/upload?${query}`, typed);
  const body = (await response.json().catch(() => ({}))) as FileInfo & { error?: string };
  if (!response.ok) throw new ModuleRpcError(response.status, body.error ?? response.statusText);
  return body;
}

/** Lists, uploads and manages the files attached to one record. */
export function FilesPanel({ target, title, accept, share = false }: FilesPanelProps) {
  const t = mod.useT();
  const files = mod.useModule(filesContract);
  const host = useWebHost();
  const [includeArchived, setIncludeArchived] = useState(false);
  const list = files.queries.list.useQuery({ ref: target, includeArchived });
  const [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const picker = useRef<HTMLInputElement>(null);

  const refresh = () => Promise.all([files.queries.list.invalidate(), files.queries.usage.invalidate()]);
  const run = async (action: () => Promise<unknown>) => {
    setProblems([]);
    try {
      await action();
      return true;
    } catch (error) {
      setProblems([problemText(t, error)]);
      return false;
    } finally {
      await refresh();
    }
  };
  const upload = async (chosen: readonly File[]) => {
    const failed: string[] = [];
    setProblems([]);
    setDone(null);
    for (const file of chosen) {
      setBusy(file.name);
      try {
        await send(host, target, file);
        setDone(file.name);
      } catch (error) {
        failed.push(problemText(t, error, file.name));
      }
    }
    setBusy(null);
    setProblems(failed);
    await refresh();
  };
  const drop = (event: DragEvent) => {
    event.preventDefault();
    setOver(false);
    void upload(Array.from(event.dataTransfer.files));
  };

  const items = list.data ?? [];
  return (
    <section className="space-y-4" aria-label={title ?? t("title")}>
      <header className="flex items-baseline justify-between gap-2">
        <h2 className="text-lg font-semibold">{title ?? t("title")}</h2>
        {items.length > 0 && <span className="text-sm text-muted-foreground">{t.plural("count", items.length)}</span>}
      </header>

      <div
        className={`flex flex-wrap items-center gap-2 rounded-lg border border-dashed p-4 text-sm ${over ? "border-ring bg-muted" : ""}`}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={drop}
      >
        <input
          ref={picker}
          type="file"
          multiple
          accept={accept}
          aria-label={t("choose")}
          className="sr-only"
          onChange={(e) => {
            const chosen = Array.from(e.target.files ?? []);
            e.target.value = "";
            if (chosen.length) void upload(chosen);
          }}
        />
        <Button type="button" size="sm" variant="secondary" disabled={busy !== null} onClick={() => picker.current?.click()}>
          {t("choose")}
        </Button>
        <span className="text-muted-foreground">{t("drop")}</span>
        {busy !== null && <span role="status">{t("uploading", { name: busy })}</span>}
        {busy === null && done !== null && problems.length === 0 && <span role="status">{t("uploaded", { name: done })}</span>}
      </div>

      {problems.length > 0 && (
        <Alert variant="destructive">
          <AlertDescription>
            {problems.map((p) => (
              <p key={p}>{p}</p>
            ))}
          </AlertDescription>
        </Alert>
      )}

      <label className="flex items-center gap-2 text-sm">
        <Checkbox aria-label={t("showArchived")} checked={includeArchived} onCheckedChange={(v) => setIncludeArchived(v === true)} />
        {t("showArchived")}
      </label>

      {list.isPending ? (
        <p className="text-sm text-muted-foreground">{t("loading")}</p>
      ) : list.isError ? (
        <Alert variant="destructive">
          <AlertDescription>{problemText(t, list.error)}</AlertDescription>
        </Alert>
      ) : items.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("empty")}</p>
      ) : (
        <ul className="divide-y rounded-lg border">
          {items.map((file) => (
            <FileItem key={file.id} file={file} target={target} run={run} share={share} />
          ))}
        </ul>
      )}
    </section>
  );
}

function FileItem({ file, target, run, share }: { file: FileInfo; target: string; run: (action: () => Promise<unknown>) => Promise<boolean>; share: boolean }) {
  const t = mod.useT();
  const language = useLanguage();
  const host = useWebHost();
  const files = mod.useModule(filesContract);
  const me = useMe();
  const manager = useCan("files:manageAll");
  const uploader = usePersonName(file.uploadedBy);
  const [confirming, setConfirming] = useState(false);
  const who = file.uploadedBy === null ? t("formerUser") : file.uploadedBy === me ? t("you") : (uploader ?? `#${file.uploadedBy}`);
  const mayArchive = me === undefined || file.uploadedBy === me || manager;

  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 p-3 text-sm" data-file={file.id}>
      <a href={host.url(`/files/download/${file.id}`)} download={file.name} className="font-medium hover:underline" title={t("download", { name: file.name })}>
        {file.name}
      </a>
      {file.archived && <Badge variant="outline">{t("archived")}</Badge>}
      {file.shared.includes(target) && <Badge variant="secondary">{t("shared")}</Badge>}
      <span className="text-muted-foreground">{formatSize(file.size, language)}</span>
      <span className="text-muted-foreground">
        {formatDateTime(file.createdAt, language, Intl.DateTimeFormat().resolvedOptions().timeZone)} · {t("uploadedBy", { name: who })}
      </span>
      <span className="ml-auto flex gap-1">
        {confirming ? (
          <>
            <span className="self-center">{t("confirmUnlink", { name: file.name })}</span>
            <Button size="sm" variant="destructive" onClick={() => void run(() => files.commands.unlink.call({ id: file.id, ref: target }))}>
              {t("confirmYes")}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>
              {t("cancel")}
            </Button>
          </>
        ) : (
          <>
            {share && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void run(() => files.commands.setShared.call({ id: file.id, ref: target, shared: !file.shared.includes(target) }))}
              >
                {file.shared.includes(target) ? t("unshare") : t("share")}
              </Button>
            )}
            {mayArchive && (
              <Button size="sm" variant="ghost" onClick={() => void run(() => files.commands.setArchived.call({ id: file.id, archived: !file.archived }))}>
                {file.archived ? t("restore") : t("archive")}
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={() => setConfirming(true)}>
              {t("unlink")}
            </Button>
          </>
        )}
      </span>
    </li>
  );
}

/** The files web module: install it in `createWebHost({ modules })` so `filesContract.components.FilesPanel` renders. */
export const filesWeb = mod.define({ components: { FilesPanel } });
export default filesWeb;
