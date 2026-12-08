import { button, click, mountWeb, unmountWeb, until } from "@hakeee/testing/web";
import { defineContract } from "@hakeee/module-host";
import { createWebHost, memoryHistory, webModule } from "@hakeee/module-host/web";
import { createTestHost } from "@hakeee/testing";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { pushContract } from "./contract.js";
import { createPushServer } from "./server.js";
import { handlePush, parsePayload, type ServiceWorkerScope } from "./sw.js";
import { keyBytes, pushWeb } from "./web.js";

// An app's settings page with the switch on it.
const settingsContract = defineContract({ id: "settings", version: 1, pages: { home: { path: "/settings", params: z.object({}) } } });
const settings = webModule({ contract: settingsContract, requires: [pushContract] });
const settingsWeb = settings.define({
  pages: {
    home: () => (
      <>
        <settings.Component of={pushContract.components.NotificationBell} pollMs={0} />
        <settings.Component of={pushContract.components.PushToggle} description="Připomínky lekcí." />
      </>
    ),
  },
});

/** A browser with a service worker and push: what the page's code sees. */
function fakeBrowser({
  permission = "default" as NotificationPermission,
  answer = "granted" as NotificationPermission,
  endpoint = "https://fcm.googleapis.com/fcm/send/device-1",
} = {}) {
  let current: { endpoint: string; toJSON(): object; unsubscribe(): Promise<boolean> } | null = null;
  const state = { permission, subscribedWith: undefined as Uint8Array | undefined };
  const pushManager = {
    getSubscription: async () => current,
    subscribe: async ({ applicationServerKey }: { applicationServerKey: Uint8Array }) => {
      state.subscribedWith = applicationServerKey;
      current = { endpoint, toJSON: () => ({ endpoint, keys: { p256dh: "BNcR", auth: "tBHI" } }), unsubscribe: async () => ((current = null), true) };
      return current;
    },
  };
  const g = globalThis as Record<string, unknown>;
  Object.defineProperty(navigator, "serviceWorker", { value: { ready: Promise.resolve({ pushManager }) }, configurable: true });
  g.PushManager = function PushManager() {};
  g.Notification = {
    get permission() {
      return state.permission;
    },
    requestPermission: async () => (state.permission = answer),
  };
  return { state, subscription: () => current };
}

afterEach(() => {
  unmountWeb();
  const g = globalThis as Record<string, unknown>;
  delete g.PushManager;
  delete g.Notification;
  Reflect.deleteProperty(navigator, "serviceWorker");
});

function setup() {
  const t = createTestHost([createPushServer({ subject: "mailto:admin@example.com", sender: () => ({ send: async () => {} }) })]);
  const push = t.host.client(pushContract);
  return { ...t, push, mount: () => mountWeb(t, { serve: [pushContract], modules: [settingsWeb, pushWeb], path: "/settings", language: "cs", userId: 2 }) };
}

const text = () => document.body.textContent ?? "";

describe("PushToggle", () => {
  it("subscribes this browser with the server's key, counts the user's browsers and turns off again", async () => {
    const browser = fakeBrowser();
    const { push, as, mount } = setup();
    mount();
    await until(() => expect(text()).toContain("Oznámení jsou v tomto prohlížeči vypnutá."));
    expect(text()).toContain("Připomínky lekcí.");

    await click(button("Zapnout v tomto prohlížeči"));
    await until(() => expect(text()).toContain("Oznámení jsou v tomto prohlížeči zapnutá."));
    await until(() => expect(text()).toContain("Oznámení dostáváte v 1 prohlížeči."));
    const { key } = await push.queries.publicKey(as(2), {});
    expect(browser.state.subscribedWith).toEqual(keyBytes(key));
    expect(await push.queries.mine(as(2), {})).toEqual({ devices: 1 });

    await click(button("Vypnout v tomto prohlížeči"));
    await until(() => expect(text()).toContain("vypnutá"));
    expect(browser.subscription()).toBeNull();
    expect(await push.queries.mine(as(2), {})).toEqual({ devices: 0 });
  });

  it("explains a refused permission, a blocked site and a browser without push", async () => {
    fakeBrowser({ answer: "default" });
    const { mount } = setup();
    mount();
    await click(await until(() => button("Zapnout v tomto prohlížeči")));
    await until(() => expect(text()).toContain("Prohlížeč oznámení nepovolil."));
    unmountWeb();

    fakeBrowser({ permission: "denied" });
    mount();
    await until(() => expect(text()).toContain("Oznámení jsou pro tento web zablokovaná."));
    unmountWeb();

    Reflect.deleteProperty(navigator, "serviceWorker");
    mount();
    await until(() => expect(text()).toContain("Tento prohlížeč neumí zobrazovat oznámení."));
  });

  it("drops the browser's subscription when the server refuses it", async () => {
    const browser = fakeBrowser({ endpoint: "https://evil.example/push" });
    const { mount } = setup();
    mount();
    await click(await until(() => button("Zapnout v tomto prohlížeči")));
    await until(() => expect(text()).toContain("Oznámení se nepodařilo zapnout."));
    expect(browser.subscription()).toBeNull();
  });

  it("is translated completely", () => {
    const host = createWebHost({ modules: [pushWeb], baseUrl: "/m", history: memoryHistory("/") });
    expect(host.missingStrings(["en", "cs"])).toEqual({});
  });
});

describe("the inbox", () => {
  it("counts unread on the bell, lists them, opens one in the app and marks all read", async () => {
    const { push, as, mount } = setup();
    await push.commands.notify(as(1, 1), { userIds: [2], title: "Lekce přesunuta", body: "Na 10:00", url: "/notifications" });
    await push.commands.notify(as(1, 1), { userIds: [2], title: "Nový úkol", body: "" });
    mount();
    const bell = await until(() => button("Oznámení, 2 nepřečtená"));
    await click(bell);
    await until(() => expect(text()).toContain("Lekce přesunuta"));
    expect(text()).toContain("Na 10:00");

    // Opening the one with a link marks it read and goes to the notifications page.
    const link = Array.from(document.querySelectorAll("a")).find((a) => a.textContent?.includes("Lekce přesunuta"))!;
    await click(link);
    await until(() => expect(document.querySelector("h1")?.textContent).toBe("Oznámení"));
    await until(async () => expect((await push.queries.inbox(as(2, 1), {})).unread).toBe(1));

    await click(
      await until(() => {
        const markAll = button("Označit vše jako přečtené");
        expect(markAll.disabled).toBe(false);
        return markAll;
      }),
    );
    await until(async () => expect((await push.queries.inbox(as(2, 1), {})).unread).toBe(0));
    await click(
      await until(() => {
        const removeRead = button("Odstranit přečtená");
        expect(removeRead.disabled).toBe(false);
        return removeRead;
      }),
    );
    await until(() => expect(text()).toContain("Nic nového."));
  });
});

describe("the bell's toasts", () => {
  it("pops up notifications that arrive while the app is open, with a link to open them", async () => {
    const { ToastProvider } = await import("@hakeee/ui");
    const t = createTestHost([createPushServer({ subject: "mailto:a@example.com", sender: () => ({ send: async () => {} }) })]);
    const push = t.host.client(pushContract);
    await push.commands.notify(t.as(1, 1), { userIds: [2], title: "Old news", body: "" });
    const shellContract = defineContract({ id: "shell", version: 1, pages: { home: { path: "/home", params: z.object({}) } } });
    const shell = webModule({ contract: shellContract, requires: [pushContract] });
    const shellWeb = shell.define({
      pages: {
        home: () => (
          <ToastProvider>
            <shell.Component of={pushContract.components.NotificationBell} pollMs={50} />
          </ToastProvider>
        ),
      },
    });
    mountWeb(t, { serve: [pushContract], modules: [shellWeb, pushWeb], path: "/home", language: "cs", userId: 2 });
    await until(() => button("Oznámení, 1 nepřečtené"));
    expect(document.querySelector('[role="status"][aria-live="polite"]')?.textContent).toBe("");
    await push.commands.notify(t.as(1, 1), { userIds: [2], title: "Lekce přesunuta", body: "Na 10:00", url: "/notifications" });
    await until(() => expect(document.querySelector('[aria-live="polite"]')?.textContent).toContain("Lekce přesunutaNa 10:00"));
    await click(button("Otevřít"));
    await until(() => expect(document.querySelector("h1")?.textContent).toBe("Oznámení"));
  });
});

describe("NotificationSettings", () => {
  it("changes a kind's channel and sets quiet hours", async () => {
    const t = createTestHost([
      createPushServer({
        subject: "mailto:a@example.com",
        sender: () => ({ send: async () => {} }),
        kinds: { mention: { label: { en: "Mentions", cs: "Zmínky" } } },
      }),
    ]);
    const settingsContract2 = defineContract({ id: "prefs", version: 1, pages: { home: { path: "/prefs", params: z.object({}) } } });
    const page = webModule({ contract: settingsContract2, requires: [pushContract] });
    const pageWeb = page.define({ pages: { home: () => <page.Component of={pushContract.components.NotificationSettings} /> } });
    mountWeb(t, { serve: [pushContract], modules: [pageWeb, pushWeb], path: "/prefs", language: "cs", userId: 2 });
    // No email channel without the app's email option.
    await until(() => expect(text()).toContain("Zmínky"));
    expect(text()).not.toContain("E-mail");
    await click(document.querySelector('[aria-label="Zmínky: Prohlížeč"]')!);
    await until(async () =>
      expect((await t.host.client(pushContract).queries.preferences(t.as(2, 1), {})).kinds.find((k) => k.key === "mention")).toMatchObject({
        inbox: true,
        push: false,
      }),
    );
    await click(
      Array.from(document.querySelectorAll("label"))
        .find((l) => l.textContent?.startsWith("Klidové hodiny"))!
        .querySelector('[role="checkbox"]')!,
    );
    await until(async () =>
      expect((await t.host.client(pushContract).queries.preferences(t.as(2, 1), {})).quiet).toMatchObject({ from: "22:00", to: "07:00" }),
    );
    expect(text()).toContain("V aplikaci na vás i tak počkají.");
  });
});

describe("handlePush (service worker)", () => {
  function fakeScope(tabs: { url: string; focused: boolean; navigatedTo?: string }[] = []) {
    const handlers: Record<string, (event: unknown) => void> = {};
    const shown: { title: string; options: { body: string; tag?: string; data: unknown } }[] = [];
    const opened: string[] = [];
    const scope: ServiceWorkerScope = {
      location: { origin: "https://app.example" },
      registration: { showNotification: async (title, options) => void shown.push({ title, options }) },
      clients: {
        matchAll: async () =>
          tabs.map((tab) => ({
            url: tab.url,
            focus: async () => (tab.focused = true),
            navigate: async (url: string) => (tab.navigatedTo = url),
          })),
        openWindow: async (url) => opened.push(url),
      },
      addEventListener: ((type: string, handler: (event: unknown) => void) => (handlers[type] = handler)) as ServiceWorkerScope["addEventListener"],
    };
    const fire = async (type: string, event: object) => {
      let done: Promise<unknown> = Promise.resolve();
      handlers[type]!({ ...event, waitUntil: (p: Promise<unknown>) => (done = p) });
      await done;
    };
    return { scope, shown, opened, fire };
  }
  const data = (value: unknown) => ({ json: () => (typeof value === "string" ? JSON.parse(value) : value), text: () => String(value) });

  it("shows notify's payload and keeps links on the app's own origin", async () => {
    const { scope, shown, fire } = fakeScope();
    handlePush(scope, { icon: "/icon.png" });
    await fire("push", { data: data({ title: "Lekce zítra", body: "Agility v 18:00", url: "/lessons/4", tag: "lesson-4" }) });
    await fire("push", { data: data({ title: "Phish", body: "", url: "https://evil.example/" }) });
    expect(shown[0]).toEqual({
      title: "Lekce zítra",
      options: { body: "Agility v 18:00", tag: "lesson-4", icon: "/icon.png", data: { url: "https://app.example/lessons/4" } },
    });
    expect(shown[1]!.options.data).toEqual({ url: "https://app.example/" });
    expect(parsePayload(data("not json"))).toEqual({ title: "", body: "not json" });
  });

  it("opens the link in an open tab of the app, or in a new one", async () => {
    const tabs = [
      { url: "https://other.example/", focused: false },
      { url: "https://app.example/home", focused: false } as { url: string; focused: boolean; navigatedTo?: string },
    ];
    const withTab = fakeScope(tabs);
    handlePush(withTab.scope);
    const notification = { data: { url: "https://app.example/lessons/4" }, close: () => {} };
    await withTab.fire("notificationclick", { notification });
    expect(tabs[1]).toMatchObject({ focused: true, navigatedTo: "https://app.example/lessons/4" });
    expect(tabs[0]!.focused).toBe(false);

    const none = fakeScope();
    handlePush(none.scope);
    await none.fire("notificationclick", { notification });
    expect(none.opened).toEqual(["https://app.example/lessons/4"]);
  });
});
