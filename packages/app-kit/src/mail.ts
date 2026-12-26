/**
 * The emails the app itself sends about accounts and notifications: invites, one-time links, "something about your
 * login changed", and what the bell says to those who also want it by email. All go through the messaging outbox, so they
 * retry, show on the Emails page (their links masked, and gone once sent) and each company can reword them.
 *
 * The mail server and sender come from the environment:
 *   SMTP_HOST, SMTP_PORT, SMTP_SECURE, SMTP_USER, SMTP_PASSWORD, MAIL_FROM, MAIL_REPLY_TO
 *   INVITE_LANGUAGE   the language for people who haven't chosen one (en, or cs)
 * Without SMTP_HOST and MAIL_FROM nothing is sent: an admin passes invite links on, and password links aren't offered.
 */
import { randomUUID } from "node:crypto";
import type { IamInviteMail } from "@hakeee/module-host/iam/server";
import type { Caller, OperationEvent } from "@hakeee/module-host/server";
import { messagingContract } from "@hakeee/module-messaging/contract";
import type { TemplateDef, Transport } from "@hakeee/module-messaging/server";
import { smtpFromEnv } from "@hakeee/module-messaging/smtp";
import { profileContract } from "@hakeee/module-profile/contract";
import type { EmailTokenMail, SecurityEvent } from "@hakeee/vault-service";
import type { createServerHost } from "@hakeee/module-host/server";

export type Language = "en" | "cs";
type Host = Pick<ReturnType<typeof createServerHost>, "client">;

/** The mail server, when one is set up: both where to send and as whom. */
export const mailTransport = (env: NodeJS.ProcessEnv): Transport | null => (env.MAIL_FROM?.trim() ? smtpFromEnv(env) : null);

/** A template in English and Czech ([subject, body] each); `{business}` always works, and a `link` is a secret (masked, wiped once sent). */
export const mailTemplate = (label: string, placeholders: string[], en: [string, string], cs: [string, string]): TemplateDef => ({
  label,
  placeholders: [...placeholders, "business"],
  ...(placeholders.includes("link") ? { secret: ["link"] } : {}),
  defaults: { en: { subject: en[0], body: en[1] }, cs: { subject: cs[0], body: cs[1] } },
});

export const ACCOUNT_TEMPLATES = {
  "account.invite": mailTemplate(
    "Account invite",
    ["name", "link", "expires", "inviter"],
    [
      "Your invite to {business}",
      "Hello {name},\n\n{inviter} has invited you to {business}. Set up your account here:\n{link}\n\nThe link works once, until {expires}. If you weren't expecting this, please ignore this email.\n\nBest regards\n{business}",
    ],
    [
      "Pozvánka do {business}",
      "Dobrý den, {name},\n\n{inviter} vás zve do aplikace {business}. Účet si nastavíte tady:\n{link}\n\nOdkaz funguje jednou, do {expires}. Pokud jste pozvánku nečekali, e-mail prosím ignorujte.\n\nS pozdravem\n{business}",
    ],
  ),
  "account.reset": mailTemplate(
    "Password reset link",
    ["name", "link", "expires"],
    [
      "A new password for {business}",
      "Hello {name},\n\nsomeone asked for a new password for your account. Choose it here:\n{link}\n\nThe link works once, until {expires}. If it wasn't you, ignore this email: your password stays as it is.\n\n{business}",
    ],
    [
      "Nové heslo do {business}",
      "Dobrý den, {name},\n\nněkdo požádal o nové heslo k vašemu účtu. Zvolíte si ho tady:\n{link}\n\nOdkaz funguje jednou, do {expires}. Pokud jste to nebyli vy, e-mail ignorujte: heslo zůstane, jak je.\n\n{business}",
    ],
  ),
  "account.login": mailTemplate(
    "Sign-in link",
    ["name", "link", "expires"],
    [
      "Your sign-in link for {business}",
      "Hello {name},\n\nsign in here:\n{link}\n\nThe link works once, until {expires}. If you didn't ask for it, ignore this email.\n\n{business}",
    ],
    [
      "Odkaz pro přihlášení do {business}",
      "Dobrý den, {name},\n\npřihlásíte se tady:\n{link}\n\nOdkaz funguje jednou, do {expires}. Pokud jste o něj nežádali, e-mail ignorujte.\n\n{business}",
    ],
  ),
  "account.verify": mailTemplate(
    "Email address check",
    ["name", "link", "expires"],
    [
      "Confirm your email address for {business}",
      "Hello {name},\n\nconfirm that this address is yours:\n{link}\n\nThe link works once, until {expires}.\n\n{business}",
    ],
    [
      "Potvrďte svou e-mailovou adresu pro {business}",
      "Dobrý den, {name},\n\npotvrďte, že tato adresa je vaše:\n{link}\n\nOdkaz funguje jednou, do {expires}.\n\n{business}",
    ],
  ),
  "account.change": mailTemplate(
    "Change of email address",
    ["name", "link", "expires"],
    [
      "Your new email address for {business}",
      "Hello {name},\n\nto use this address for your account, open:\n{link}\n\nThe link works once, until {expires}. If you didn't ask for this, ignore this email.\n\n{business}",
    ],
    [
      "Vaše nová e-mailová adresa pro {business}",
      "Dobrý den, {name},\n\npokud chcete pro svůj účet používat tuto adresu, otevřete:\n{link}\n\nOdkaz funguje jednou, do {expires}. Pokud jste o to nežádali, e-mail ignorujte.\n\n{business}",
    ],
  ),
  "account.security": mailTemplate(
    "Login security notice",
    ["name", "what", "when"],
    [
      "A change to your {business} login",
      "Hello {name},\n\n{what} ({when}).\n\nIf this was you, there's nothing else to do. If it wasn't, change your password right away and tell an admin, who can lock the account.\n\n{business}",
    ],
    [
      "Změna přihlášení k účtu {business}",
      "Dobrý den, {name},\n\n{what} ({when}).\n\nPokud jste to byli vy, nic dalšího dělat nemusíte. Pokud ne, hned si změňte heslo a ozvěte se správci, který vám může přihlášení zablokovat.\n\n{business}",
    ],
  ),
  notification: mailTemplate(
    "Notification by email",
    ["name", "title", "text", "page"],
    ["{title}", "Hello {name},\n\n{title}\n{text}\n\n{page}\n\n{business}"],
    ["{title}", "Dobrý den, {name},\n\n{title}\n{text}\n\n{page}\n\n{business}"],
  ),
} satisfies Record<string, TemplateDef>;

/** What the person changed themselves (or someone with their password did), as the sentence the email starts with. */
const WHAT: Record<Language, (event: SecurityEvent) => string> = {
  cs: (e) =>
    ({
      "password-changed": "Heslo k vašemu účtu bylo změněno. Ostatní přihlášení byla ukončena",
      "factor-added":
        e.factor === "passkey"
          ? "K vašemu účtu byl přidán přístupový klíč (passkey) pro dvoufázové přihlášení"
          : "K vašemu účtu byla přidána ověřovací aplikace pro dvoufázové přihlášení",
      "factor-removed":
        e.factor === "passkey"
          ? "Z vašeho účtu byl odebrán přístupový klíč (passkey) pro dvoufázové přihlášení"
          : "Z vašeho účtu byla odebrána ověřovací aplikace pro dvoufázové přihlášení",
      "recovery-codes-replaced": "Pro váš účet byly vytvořeny nové záložní kódy. Staré přestaly platit",
      "mfa-blocked": "Někdo zadal správné heslo k vašemu účtu, ale několikrát špatný kód dvoufázového přihlášení, a přihlašování bylo dočasně zablokováno",
      "email-verified": "E-mailová adresa vašeho účtu byla ověřena",
      "email-changed": "E-mailová adresa vašeho účtu byla změněna",
      "new-device": `Někdo se přihlásil k vašemu účtu z nového zařízení${e.ip ? ` (IP adresa ${e.ip})` : ""}`,
      "unlock-method-added":
        e.method === "passkey"
          ? "K vašemu trezoru byl přidán přístupový klíč (passkey) pro odemykání"
          : e.method === "recovery"
            ? "Pro váš trezor byl vytvořen nový záchranný klíč"
            : "K vašemu trezoru byl přidán nový způsob odemykání",
      "unlock-method-removed":
        e.method === "passkey"
          ? "Z vašeho trezoru byl odebrán přístupový klíč (passkey) pro odemykání"
          : e.method === "recovery"
            ? "Záchranný klíč vašeho trezoru byl zrušen"
            : "Z vašeho trezoru byl odebrán způsob odemykání",
      "passphrase-changed": "Heslová fráze vašeho trezoru byla změněna",
    })[e.kind],
  en: (e) =>
    ({
      "password-changed": "The password of your account was changed. Other logins were ended",
      "factor-added":
        e.factor === "passkey" ? "A passkey for two-step login was added to your account" : "An authenticator app for two-step login was added to your account",
      "factor-removed":
        e.factor === "passkey"
          ? "A passkey for two-step login was removed from your account"
          : "An authenticator app for two-step login was removed from your account",
      "recovery-codes-replaced": "New recovery codes were made for your account. The old ones stopped working",
      "mfa-blocked":
        "Someone entered your account's password correctly but then the wrong two-step login code several times, so logging in was blocked for a while",
      "email-verified": "The email address of your account was verified",
      "email-changed": "The email address of your account was changed",
      "new-device": `Someone logged in to your account from a new device${e.ip ? ` (IP address ${e.ip})` : ""}`,
      "unlock-method-added":
        e.method === "passkey"
          ? "A passkey for unlocking your vault was added"
          : e.method === "recovery"
            ? "A new recovery key was made for your vault"
            : "A new way to unlock your vault was added",
      "unlock-method-removed":
        e.method === "passkey"
          ? "A passkey for unlocking your vault was removed"
          : e.method === "recovery"
            ? "Your vault's recovery key was revoked"
            : "A way to unlock your vault was removed",
      "passphrase-changed": "The passphrase of your vault was changed",
    })[e.kind],
};

/** What an admin changed on someone else's account, by the operation that did it. */
const ADMIN_WHAT: Record<string, Record<Language, (admin: string) => string>> = {
  "iam:resetPassword": {
    en: (a) => `An admin (${a}) set a new password for your account. Your logins were ended`,
    cs: (a) => `Správce (${a}) nastavil vašemu účtu nové heslo. Vaše přihlášení byla ukončena`,
  },
  "iam:resetMfa": {
    en: (a) => `An admin (${a}) reset your two-step login. You'll set it up again at your next login`,
    cs: (a) => `Správce (${a}) zrušil vaše dvoufázové přihlášení. Při příštím přihlášení si ho nastavíte znovu`,
  },
  "iam:setUserRoles": {
    en: (a) => `An admin (${a}) changed what you may do in the app`,
    cs: (a) => `Správce (${a}) změnil vaše oprávnění v aplikaci`,
  },
  "iam:setOrgRoles": {
    en: (a) => `An admin (${a}) changed what you may do in the app`,
    cs: (a) => `Správce (${a}) změnil vaše oprávnění v aplikaci`,
  },
  "iam:revokeSessions": {
    en: (a) => `An admin (${a}) logged you out on every device`,
    cs: (a) => `Správce (${a}) vás odhlásil ze všech zařízení`,
  },
  "iam:disableUser": { en: (a) => `An admin (${a}) disabled your account`, cs: (a) => `Správce (${a}) zablokoval váš účet` },
  "iam:enableUser": { en: (a) => `An admin (${a}) enabled your account again`, cs: (a) => `Správce (${a}) znovu povolil váš účet` },
};

const LINKS: Record<EmailTokenMail["kind"], { template: keyof typeof ACCOUNT_TEMPLATES; path: string }> = {
  reset: { template: "account.reset", path: "reset-password" },
  login: { template: "account.login", path: "email-login" },
  verify: { template: "account.verify", path: "verify-email" },
  "change-email": { template: "account.change", path: "change-email" },
};

export interface MailOptions {
  env: NodeJS.ProcessEnv;
  /** The app's address, for links. */
  origin: string;
  timeZone: string;
  /** Read when sending: the host is built after this. */
  host(): Host;
  account(userId: number): { email: string; name: string; disabled: boolean } | undefined;
  /** The org an email to this person is sent from (whose outbox and wording). */
  orgOf(userId: number): number;
}

export function createMail(options: MailOptions) {
  const { env, timeZone } = options;
  const origin = options.origin.replace(/\/+$/, "");
  // Account emails go out whatever the person may do in the app: someone without a role gets a password link too. Their calls
  // carry an id only this process knows, which `may` recognizes; they stay recorded as from whoever caused them.
  const sessionId = `mail:${randomUUID()}`;
  const fallback: Language = env.INVITE_LANGUAGE?.trim() === "cs" ? "cs" : "en";
  const locale = (language: Language) => (language === "cs" ? "cs-CZ" : "en-GB");
  const time = (at: Date, language: Language) => at.toLocaleString(locale(language), { dateStyle: "long", timeStyle: "short", timeZone });
  /** The language they chose in Settings, else INVITE_LANGUAGE. */
  const languageOf = async (userId: number): Promise<Language> => {
    const { language } = await options.host().client(profileContract).queries.mine({ userId, sessionId }, {});
    return language === "cs" || language === "en" ? language : fallback;
  };
  const send = async (
    sender: Caller,
    to: { userId: number; email?: string },
    key: keyof typeof ACCOUNT_TEMPLATES,
    vars: (language: Language) => Record<string, string>,
    more: { language?: Language; evenIfDisabled?: boolean } = {},
  ) => {
    const account = options.account(to.userId);
    if (!account || (account.disabled && !more.evenIfDisabled)) return;
    const language = more.language ?? (await languageOf(to.userId));
    await options
      .host()
      .client(messagingContract)
      .commands.send(
        { userId: sender.userId, sessionId, orgId: sender.orgId ?? options.orgOf(to.userId) },
        {
          to: to.email ?? account.email,
          toName: account.name,
          template: key,
          language,
          vars: { name: account.name, ...vars(language) },
          ref: `user:${to.userId}`,
        },
      );
  };
  const self = (userId: number): Caller => ({ userId, sessionId });

  return {
    /** For the host's `authorize`, before IAM's answer: these emails' own calls, and nothing else. */
    may: (caller: Caller, action: string): boolean => caller.sessionId === sessionId && (action === "messaging:send" || action === "profile:mine"),
    /** IAM's invites, as the admin who invited. */
    invite: (call: Caller, mail: IamInviteMail) =>
      send(call, mail, "account.invite", (language) => ({
        link: `${mail.link}?lang=${language}`,
        expires: time(new Date(mail.expiresAt), language),
        inviter: options.account(call.userId)?.name ?? "",
      })),
    /** vault-service's one-time links: a new password, signing in, the address. */
    link: (mail: EmailTokenMail) =>
      send(self(mail.userId), { userId: mail.userId, email: mail.newEmail ?? mail.email }, LINKS[mail.kind].template, (language) => ({
        link: `${origin}/${LINKS[mail.kind].path}/${mail.token}?lang=${language}`,
        expires: time(new Date(mail.expiresAt), language),
      })),
    /** vault-service's security events, so a change they didn't make is noticed. */
    security: (event: SecurityEvent) =>
      send(self(event.userId), event, "account.security", (language) => ({ what: WHAT[language](event), when: time(new Date(), language) })),
    /** The same for what an admin did to someone else's account (module-host's onOperation). */
    adminChange: async (event: OperationEvent) => {
      const what = ADMIN_WHAT[event.action];
      const userId = (event.input as { userId?: unknown } | null | undefined)?.userId;
      if (!what || event.outcome !== "ok" || typeof userId !== "number" || userId === event.caller.userId) return;
      const admin = options.account(event.caller.userId)?.name ?? "?";
      await send({ ...event.caller }, { userId }, "account.security", (language) => ({ what: what[language](admin), when: time(new Date(), language) }), {
        evenIfDisabled: event.action === "iam:disableUser",
      });
    },
    /** What the bell says, to those who chose email for that kind. */
    notification: async (call: Caller, message: { userIds: number[]; title: string; body: string; url?: string; language: string }) => {
      for (const userId of message.userIds)
        await send(
          call,
          { userId },
          "notification",
          () => ({ title: message.title, text: message.body, page: message.url ? new URL(message.url, origin).href : "" }),
          { language: message.language === "cs" ? "cs" : "en" },
        );
    },
  };
}
export type AppMail = ReturnType<typeof createMail>;
