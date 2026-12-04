import { defineCatalog } from "@hakeee/i18n";

/** The push web part's UI text. Apps reword it with `createWebHost({ strings: { push: { cs: { ... } } } })`. */
export const pushStrings = defineCatalog(
  "en",
  {
    title: "Notifications",
    checking: "Checking this browser…",
    on: "Notifications are on in this browser.",
    off: "Notifications are off in this browser.",
    turnOn: "Turn on in this browser",
    turnOff: "Turn off in this browser",
    working: "One moment…",
    devices: { one: "You get notifications in {count} browser.", other: "You get notifications in {count} browsers." },
    unsupported: "This browser can't show notifications. On an iPhone or iPad, add the app to the home screen first.",
    blocked: "Notifications are blocked for this site. Allow them in the browser's site settings, then try again.",
    dismissed: "The browser didn't allow notifications. Try again and choose Allow.",
    "error.other": "Notifications couldn't be turned on. Try again.",
  },
  {
    cs: {
      title: "Oznámení",
      checking: "Kontroluji prohlížeč…",
      on: "Oznámení jsou v tomto prohlížeči zapnutá.",
      off: "Oznámení jsou v tomto prohlížeči vypnutá.",
      turnOn: "Zapnout v tomto prohlížeči",
      turnOff: "Vypnout v tomto prohlížeči",
      working: "Okamžik…",
      devices: {
        one: "Oznámení dostáváte v {count} prohlížeči.",
        few: "Oznámení dostáváte ve {count} prohlížečích.",
        many: "Oznámení dostáváte v {count} prohlížeče.",
        other: "Oznámení dostáváte v {count} prohlížečích.",
      },
      unsupported: "Tento prohlížeč neumí zobrazovat oznámení. Na iPhonu nebo iPadu si aplikaci nejdřív přidejte na plochu.",
      blocked: "Oznámení jsou pro tento web zablokovaná. Povolte je v nastavení webu v prohlížeči a zkuste to znovu.",
      dismissed: "Prohlížeč oznámení nepovolil. Zkuste to znovu a zvolte Povolit.",
      "error.other": "Oznámení se nepodařilo zapnout. Zkuste to znovu.",
    },
  },
);
