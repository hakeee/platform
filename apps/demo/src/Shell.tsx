import { languages as languageInfo } from "@hakeee/i18n";
import { approvalsContract } from "@hakeee/module-approvals/contract";
import { orgsContract } from "@hakeee/module-orgs/contract";
import { pushContract } from "@hakeee/module-push/contract";
import { searchContract } from "@hakeee/module-search/contract";
import { useAttunedNav } from "@hakeee/module-attune/web";
import { RouterOutlet, useMe, useNavigateHref } from "@hakeee/module-host/web";
import { telemetryState } from "@hakeee/otel/web";
import { cn, PaletteSelect, ThemeToggle } from "@hakeee/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { demo } from "./demo.js";

export interface DemoPerson {
  id: number;
  name: string;
  title: string;
  orgs: number[];
}

const readCookie = (name: string) =>
  document.cookie
    .split("; ")
    .find((c) => c.startsWith(`${name}=`))
    ?.split("=")[1];
const writeCookie = (name: string, value: string | number) => (document.cookie = `${name}=${value}; path=/; SameSite=Lax`);

export function usePeopleOfDemo() {
  return useQuery({ queryKey: ["demo", "people"], queryFn: async () => (await (await fetch("/demo-api/people")).json()) as DemoPerson[], staleTime: Infinity });
}

/** The demo's stand-in for a login: pick who you are, and the org you act in. */
function useIdentity() {
  const queryClient = useQueryClient();
  const people = usePeopleOfDemo().data ?? [];
  const [userId, setUserId] = useState(() => Number(readCookie("demo_user") ?? 1));
  const [orgId, setOrgId] = useState<number | undefined>(() => (readCookie("demo_org") ? Number(readCookie("demo_org")) : undefined));
  const person = people.find((p) => p.id === userId);
  // Act in the person's first org until they pick one.
  const currentOrg = orgId !== undefined && person?.orgs.includes(orgId) ? orgId : person?.orgs[0];
  if (currentOrg !== undefined && readCookie("demo_org") !== String(currentOrg)) writeCookie("demo_org", currentOrg);
  const refresh = () => void queryClient.resetQueries({ predicate: (q) => q.queryKey[0] !== "demo" });
  return {
    people,
    person,
    orgId: currentOrg,
    switchUser(id: number) {
      writeCookie("demo_user", id);
      const first = people.find((p) => p.id === id)?.orgs[0];
      if (first !== undefined) writeCookie("demo_org", first);
      setUserId(id);
      setOrgId(first);
      refresh();
    },
    switchOrg(id: number) {
      writeCookie("demo_org", id);
      setOrgId(id);
      refresh();
    },
  };
}

/** Where the search palette opens a record: the demo's own client pages and the modules' pages. */
const hrefOf = (ref: string) => {
  const [type, id] = ref.split(":");
  return type === "client"
    ? `/demo/clients/${id}`
    : type === "project"
      ? `/tasks/projects/${id}`
      : type === "snippet"
        ? `/snippets/${id}`
        : type === "invoice"
          ? `/billing/invoices/${id}`
          : type === "form"
            ? `/forms/${id}`
            : type === "booking"
              ? "/bookings"
              : type === "resource"
                ? "/bookings/resources"
                : type === "approval"
                  ? "/approvals"
                  : null;
};

const selectClass = "h-9 rounded-md border border-input bg-background px-2 text-sm";

export function Shell({ language, languages, onLanguage }: { language: string; languages: readonly string[]; onLanguage: (language: string) => void }) {
  const identity = useIdentity();
  // Without what the person chose to hide (attune suggests it for entries they never open).
  const nav = useAttunedNav().visible;
  const go = useNavigateHref();
  const me = useMe();
  // The tab's state on every span, and as baggage on the server's (`client.app.*`): coarse values only, never who.
  useEffect(() => telemetryState.set({ "session.logged_in": me !== undefined, "ui.language": language }), [me, language]);
  const [menuOpen, setMenuOpen] = useState(false);
  const groups = [
    { title: "Demo", entries: nav.filter((n) => n.module === "demo") },
    { title: "Modules", entries: nav.filter((n) => n.module !== "demo") },
  ];

  return (
    <div className="flex min-h-screen flex-col">
      <header className="sticky top-0 z-30 flex flex-wrap items-center gap-3 border-b bg-background/95 px-4 py-2 backdrop-blur">
        <button type="button" className="rounded-md border px-2 py-1 text-sm md:hidden" onClick={() => setMenuOpen(!menuOpen)} aria-expanded={menuOpen}>
          Menu
        </button>
        <a href="/" onClick={go("/")} className="font-semibold">
          Platform demo
        </a>
        {me !== undefined && <demo.Component of={searchContract.components.CommandPalette} hrefOf={hrefOf} />}
        <span className="ml-auto flex flex-wrap items-center gap-2 text-sm">
          <label className="flex items-center gap-1">
            <span className="text-muted-foreground">You are</span>
            <select aria-label="You are" className={selectClass} value={identity.person?.id ?? 1} onChange={(e) => identity.switchUser(Number(e.target.value))}>
              {identity.people.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          {me !== undefined && <demo.Component of={orgsContract.components.OrgSwitcher} current={identity.orgId} onSwitch={identity.switchOrg} />}
          {me !== undefined && <demo.Component of={approvalsContract.components.ApprovalsBadge} />}
          {me !== undefined && <demo.Component of={pushContract.components.NotificationBell} />}
          <select aria-label="Language" className={selectClass} value={language} onChange={(e) => onLanguage(e.target.value)}>
            {languageInfo(languages).map((l) => (
              <option key={l.code} value={l.code}>
                {l.name}
              </option>
            ))}
          </select>
          <PaletteSelect />
          <ThemeToggle />
        </span>
        {identity.person && <p className="w-full text-xs text-muted-foreground">{identity.person.title}</p>}
      </header>
      <div className="flex flex-1">
        <nav className={cn("w-56 shrink-0 space-y-6 border-r p-4 text-sm md:block", menuOpen ? "block" : "hidden")}>
          {groups.map((g) => (
            <div key={g.title} className="space-y-1">
              <p className="px-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{g.title}</p>
              {g.entries.map((entry) => (
                <a
                  key={entry.href}
                  href={entry.href}
                  onClick={(e) => {
                    setMenuOpen(false);
                    go(entry.href)(e);
                  }}
                  className={cn("block rounded-md px-2 py-1.5 hover:bg-muted", entry.active && "bg-muted font-medium")}
                >
                  {entry.label}
                </a>
              ))}
            </div>
          ))}
        </nav>
        <div className="min-w-0 flex-1 p-4 md:p-8">
          <div className="mx-auto max-w-5xl">
            <RouterOutlet
              notFound={<p>This page doesn't exist in the demo.</p>}
              forbidden={<p className="text-muted-foreground">You (as this person) may not open this page. Switch person at the top.</p>}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
