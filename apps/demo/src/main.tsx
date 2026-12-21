import "./index.css";
import { LanguageProvider } from "@hakeee/i18n/react";
import { IamAccess } from "@hakeee/module-host/iam/web";
import { createWebHost, LiveConnection, ModuleHostProvider } from "@hakeee/module-host/web";
import { startWebTelemetry } from "@hakeee/otel/web";
import { activityWeb } from "@hakeee/module-activity/web";
import { aiWeb } from "@hakeee/module-ai/web";
import { AttuneProvider, attuneWeb } from "@hakeee/module-attune/web";
import { captureWeb } from "@hakeee/module-capture/web";
import { collectionsWeb } from "@hakeee/module-collections/web";
import { collectionsContract } from "@hakeee/module-collections/contract";
import { createPrototypesWeb } from "@hakeee/module-prototypes/web";
import { approvalsWeb } from "@hakeee/module-approvals/web";
import { billingWeb } from "@hakeee/module-billing/web";
import { bookingsWeb } from "@hakeee/module-bookings/web";
import { calendarWeb } from "@hakeee/module-calendar/web";
import { telemetryWeb } from "@hakeee/module-telemetry/web";
import { fieldsWeb } from "@hakeee/module-fields/web";
import { filesWeb } from "@hakeee/module-files/web";
import { formsWeb } from "@hakeee/module-forms/web";
import { messagingWeb } from "@hakeee/module-messaging/web";
import { notesWeb } from "@hakeee/module-notes/web";
import { orgsWeb } from "@hakeee/module-orgs/web";
import { PortalApp, portalWeb } from "@hakeee/module-portal/web";
import { ProfileLanguage, profileWeb } from "@hakeee/module-profile/web";
import { pushWeb } from "@hakeee/module-push/web";
import { reportsWeb } from "@hakeee/module-reports/web";
import { rulesWeb } from "@hakeee/module-rules/web";
import { searchWeb } from "@hakeee/module-search/web";
import { snippetsWeb } from "@hakeee/module-snippets/web";
import { tasksWeb } from "@hakeee/module-tasks/web";
import { timeWeb } from "@hakeee/module-time/web";
import { ConfirmProvider, ToastProvider } from "@hakeee/ui";
import { accessWeb } from "@hakeee/ui/access";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { demoContract, demoWeb } from "./demo.js";
import { Shell } from "./Shell.js";

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });

// Spans for every call this page makes, when the API has telemetry on (devhost sets it); else nothing loads.
// Awaited (at most 1.5 s) so the first render's calls are traced too.
await Promise.race([startWebTelemetry({ url: "/m/_otel" }), new Promise((resolve) => setTimeout(resolve, 1500))]);

const host = createWebHost({
  modules: [
    demoWeb,
    accessWeb,
    orgsWeb,
    tasksWeb,
    timeWeb,
    approvalsWeb,
    reportsWeb,
    bookingsWeb,
    notesWeb,
    filesWeb,
    snippetsWeb,
    messagingWeb,
    calendarWeb,
    pushWeb,
    profileWeb,
    rulesWeb,
    aiWeb,
    portalWeb,
    attuneWeb,
    captureWeb,
    collectionsWeb,
    telemetryWeb,
    createPrototypesWeb({ collections: collectionsContract }),
  ],
  baseUrl: "/m",
  publicUrl: "/p",
  liveUrl: `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/m/_live`,
  home: demoContract.pages.home,
  // Apps reword module strings without forking them:
  strings: { tasks: { en: { nav: "Projects" } } },
});

const LANGUAGES = ["en", "cs"] as const;

function App() {
  const [language, setLanguage] = useState<string>(() => localStorage.getItem("demo-language") ?? "en");
  const changeLanguage = (next: string) => {
    localStorage.setItem("demo-language", next);
    setLanguage(next);
  };
  return (
    <LanguageProvider language={language} fallbacks={LANGUAGES.filter((l) => l !== language)}>
      <QueryClientProvider client={queryClient}>
        <ModuleHostProvider host={host}>
          <IamAccess>
            <ConfirmProvider>
              <ToastProvider closeLabel={language === "cs" ? "Zavřít" : "Close"}>
                <LiveConnection />
                {/* The person's language from their profile, on every device. */}
                <ProfileLanguage onLanguage={changeLanguage} />
                {/* Learns what each person opens and when; pages show its suggestions and pins (home). */}
                <AttuneProvider>
                  <Shell language={language} languages={LANGUAGES} onLanguage={changeLanguage} />
                </AttuneProvider>
              </ToastProvider>
            </ConfirmProvider>
          </IamAccess>
        </ModuleHostProvider>
      </QueryClientProvider>
    </LanguageProvider>
  );
}

/** The client portal: its own page, outside the staff app and its login (the link from the email opens it). */
function Portal() {
  const language = localStorage.getItem("demo-language") ?? "en";
  return (
    <LanguageProvider language={language} fallbacks={LANGUAGES.filter((l) => l !== language)}>
      <PortalApp baseUrl="/p/portal" />
    </LanguageProvider>
  );
}

// One root per container, reused when Vite re-executes this entry during an
// HMR update (the module web parts are not Fast Refresh boundaries, so their
// updates invalidate up to here instead of reloading): a second createRoot()
// on a container the first root still owns leaves two roots deleting each
// other's DOM children, which fails commits with
// "removeChild: The node to be removed is not a child of this node".
const container = document.getElementById("root")!;
type RootHolder = { [key: symbol]: ReturnType<typeof createRoot> | undefined };
const rootKey = Symbol.for("hakeee.demo.root");
const holder = container as unknown as RootHolder;
const root = holder[rootKey] ?? createRoot(container);
holder[rootKey] = root;
if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    delete holder[rootKey];
    root.unmount();
  });
}
root.render(<StrictMode>{location.pathname.startsWith("/portal") ? <Portal /> : <App />}</StrictMode>);
