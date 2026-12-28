/**
 * The words of the login, unlock and Security screens, in English and Czech. The English text is the key, so the screens
 * read as before; the language is the app's (`<LanguageProvider>` from `@hakeee/i18n/react`, English without one).
 */
import { useLanguage } from "@hakeee/i18n/react";
import { useMemo } from "react";

const cs = {
  // Logging in
  "Log in": "Přihlásit se",
  "Create an account": "Vytvořit účet",
  "Create account": "Vytvořit účet",
  "Creating the account…": "Vytváření účtu…",
  "Already have an account? Log in": "Už máte účet? Přihlaste se",
  "Your name, as others see it": "Vaše jméno, jak ho uvidí ostatní",
  "That didn't work. If you already have an account with this email, log in instead.": "Nepovedlo se. Pokud už účet s tímto e-mailem máte, přihlaste se.",
  "Logging in…": "Přihlašování…",
  "Log out": "Odhlásit se",
  "Log in with {provider}": "Přihlásit se přes {provider}",
  "Log in with a passkey": "Přihlásit se přístupovým klíčem",
  "Log in with a passkey instead": "Přihlásit se raději přístupovým klíčem",
  "Welcome back, {name}": "Vítejte zpět, {name}",
  "Use password instead": "Použít heslo",
  "Not {name}?": "Nejste {name}?",
  Email: "E-mail",
  Password: "Heslo",
  "Forgot your password?": "Zapomněli jste heslo?",
  "Wrong email or password.": "Nesprávný e-mail nebo heslo.",
  "Too many failed attempts. Wait a few minutes and try again.": "Příliš mnoho neúspěšných pokusů. Počkejte pár minut a zkuste to znovu.",
  "Too many tries. Wait a few minutes and try again.": "Příliš mnoho pokusů. Počkejte pár minut a zkuste to znovu.",
  "Too many tries. Wait a few minutes.": "Příliš mnoho pokusů. Počkejte pár minut.",
  "Couldn't reach the server - try again.": "Server neodpovídá – zkuste to znovu.",
  "Can't reach the server - try again.": "Server neodpovídá – zkuste to znovu.",
  "Can't reach the server.": "Server neodpovídá.",
  "Something went wrong checking your session.": "Nepodařilo se ověřit vaše přihlášení.",
  "Something went wrong - try again.": "Něco se nepovedlo – zkuste to znovu.",
  "Try again": "Zkusit znovu",
  "That passkey didn't work. Try another one, or use your password.": "Tento přístupový klíč nefunguje. Zkuste jiný, nebo použijte heslo.",
  "Your account is disabled.": "Váš účet je zablokovaný.",
  "That took too long. Try again.": "Trvalo to příliš dlouho. Zkuste to znovu.",
  "There's no passkey to log in with here. Use your password.": "Tady není žádný přístupový klíč. Použijte heslo.",
  "The login didn't go through. Try again.": "Přihlášení se nepovedlo. Zkuste to znovu.",
  "Your account isn't allowed into this app. Ask an admin for access.": "Váš účet nemá do této aplikace přístup. Požádejte o něj správce.",
  "This app needs two-step login. Set it up in your {provider} account, then log in again.":
    "Aplikace vyžaduje dvoufázové přihlášení. Nastavte si ho v účtu {provider} a přihlaste se znovu.",
  "That invite link has expired or was already used. Ask for a new one.": "Odkaz na pozvánku vypršel nebo už byl použit. Požádejte o nový.",
  "That {provider} login is already tied to another account here.": "Toto přihlášení přes {provider} už patří k jinému účtu.",
  "An account with your email already exists. Open the invite link you were sent.": "Účet s vaším e-mailem už existuje. Otevřete odkaz z pozvánky.",
  "There's no account for you here. Ask an admin for an invite.": "Nemáte tu účet. Požádejte správce o pozvánku.",

  // Passwords
  "Reset your password": "Nové heslo",
  "If an account exists for {email}, we sent it a reset link. The link changes your login password only — your vault passphrase stays as it was.":
    "Pokud účet {email} existuje, poslali jsme na něj odkaz pro nové heslo. Mění se jen přihlašovací heslo, heslová fráze trezoru zůstává.",
  "If an account exists for {email}, we sent it a sign-in link. It works for a few minutes, lands on your locked vault — unlock with your passphrase as usual. A second factor, if you have one, is still asked for.":
    "Pokud účet {email} existuje, poslali jsme na něj odkaz pro přihlášení. Platí pár minut. Trezor potom odemknete heslovou frází jako obvykle; druhý krok přihlášení, pokud ho máte, zůstává.",
  "That isn't available on this server. Ask an admin to reset it.": "Tady to nejde. Požádejte o nové heslo správce.",
  "Sending…": "Odesílání…",
  "Send reset link": "Poslat odkaz pro nové heslo",
  "Email me a sign-in link instead": "Poslat raději odkaz pro přihlášení",
  "Back to log in": "Zpět na přihlášení",
  "Go to the login page": "Přejít na přihlášení",
  "Choose a new password": "Zvolte si nové heslo",
  "You logged in with a temporary password set by an admin. Pick your own before doing anything else.":
    "Přihlásili jste se dočasným heslem od správce. Nejdřív si zvolte vlastní.",
  "Temporary password": "Dočasné heslo",
  "New password (at least {min} characters)": "Nové heslo (nejméně {min} znaků)",
  "Choose a password (at least {min} characters)": "Zvolte si heslo (nejméně {min} znaků)",
  "Choose a password": "Zvolte si heslo",
  "New password": "Nové heslo",
  "Repeat it": "Zopakujte ho",
  "Repeat password": "Heslo znovu",
  "Repeat new password": "Nové heslo znovu",
  "The passwords don't match.": "Hesla se neshodují.",
  "That's not your current password.": "To není vaše současné heslo.",
  "Couldn't change it - try again.": "Změna se nepovedla – zkuste to znovu.",
  "Changing…": "Ukládání…",
  "Change password": "Změnit heslo",
  "Set new password": "Nastavit nové heslo",
  "Your login password is changed. Your vault passphrase is unchanged — log in, then unlock as usual.":
    "Přihlašovací heslo je změněné. Heslová fráze trezoru zůstává – přihlaste se a odemkněte ho jako obvykle.",

  // Links from emails
  "This link has expired or was already used. Ask for a new one.": "Odkaz vypršel nebo už byl použit. Požádejte o nový.",
  "An account with that email already exists.": "Účet s tímto e-mailem už existuje.",
  "Couldn't reset your password - try again.": "Heslo se nepodařilo změnit – zkuste to znovu.",
  "Couldn't verify your email - try again.": "E-mail se nepodařilo ověřit – zkuste to znovu.",
  "Couldn't sign you in - try again.": "Přihlášení se nepovedlo – zkuste to znovu.",
  "Couldn't change your email - try again.": "E-mail se nepodařilo změnit – zkuste to znovu.",
  "Verify your email": "Ověření e-mailu",
  "Your email is verified.": "Váš e-mail je ověřený.",
  "Tap below to prove this address is yours.": "Klepnutím potvrdíte, že tato adresa je vaše.",
  "Verifying…": "Ověřování…",
  "Verify email": "Ověřit e-mail",
  "Sign in": "Přihlášení",
  "You're signed in. Unlock your vault as usual — your passphrase, passkey or recovery key.":
    "Jste přihlášeni. Trezor odemknete jako obvykle: heslovou frází, přístupovým nebo záchranným klíčem.",
  "Tap below to sign in from this link. It works once.": "Klepnutím se přihlásíte. Odkaz funguje jednou.",
  "Signing in…": "Přihlašování…",
  "Sign me in": "Přihlásit",
  "Change your email": "Změna e-mailu",
  "Your account now uses the new email. Other logins were ended — log in again if needed.":
    "Účet teď používá nový e-mail. Ostatní přihlášení skončila, případně se přihlaste znovu.",
  "Tap below to move your account to this email address.": "Klepnutím převedete účet na tuto adresu.",
  "Use this email": "Používat tento e-mail",
  Continue: "Pokračovat",

  // Invites
  "This invite link doesn't work": "Odkaz na pozvánku nefunguje",
  "Couldn't open the invite": "Pozvánku se nepodařilo otevřít",
  "It has expired or was already used. Ask whoever invited you for a new one.": "Vypršel nebo už byl použit. O nový požádejte toho, kdo vás pozval.",
  "You're already logged in": "Už jste přihlášeni",
  "This invite is for {email}. To accept it, log out of the account you're using first.": "Pozvánka je pro {email}. Nejdřív se odhlaste ze současného účtu.",
  "Back to the app": "Zpět do aplikace",
  Welcome: "Vítejte",
  "Welcome, {name}": "Vítejte, {name}",
  "You've been invited as {email}.": "Pozvánka je pro {email}.",
  "Log in with {provider} to finish. If you don't have a login there yet, check your email for how to set one up.":
    "Dokončete to přihlášením přes {provider}. Pokud tam ještě účet nemáte, návod najdete v e-mailu.",
  "Continue with {provider}": "Pokračovat přes {provider}",
  "This invite link has expired or was already used. Ask for a new one.": "Odkaz na pozvánku vypršel nebo už byl použit. Požádejte o nový.",
  "Couldn't accept the invite - try again.": "Pozvánku se nepodařilo přijmout – zkuste to znovu.",
  "Saving…": "Ukládání…",
  "Set password and continue": "Nastavit heslo a pokračovat",

  // Two-step login
  "Two-step login": "Dvoufázové přihlášení",
  "The passkey prompt was cancelled or timed out.": "Výzva k přístupovému klíči byla zrušena nebo vypršela.",
  "If you lose your phone or passkey, each of these logs you in once. This is the only time they're shown: store them in a password manager or print them.":
    "Když přijdete o telefon nebo přístupový klíč, každý z těchto kódů vás jednou přihlásí. Vidíte je jen teď: vytiskněte si je nebo je bezpečně uložte.",
  "Recovery codes": "Záložní kódy",
  Copy: "Kopírovat",
  Copied: "Zkopírováno",
  Download: "Stáhnout",
  "I've stored them somewhere safe": "Mám je bezpečně uložené",
  Done: "Hotovo",
  "Use an app like Aegis, 2FAS, Google Authenticator, or your password manager.": "Použijte aplikaci jako Aegis, 2FAS nebo Google Authenticator.",
  "Preparing…": "Připravuje se…",
  "Show QR code": "Zobrazit QR kód",
  "Scan this with your authenticator app, then type the 6-digit code it shows.":
    "Naskenujte kód ověřovací aplikací a opište šestimístný kód, který aplikace ukáže.",
  "QR code for your authenticator app": "QR kód pro ověřovací aplikaci",
  "Can't scan it? Type this key instead": "Nejde naskenovat? Opište tento klíč",
  "6-digit code": "Šestimístný kód",
  "6-digit code from your app": "Šestimístný kód z aplikace",
  "Code from your authenticator app": "Kód z ověřovací aplikace",
  "Checking…": "Ověřování…",
  Confirm: "Potvrdit",
  "Your device, a security key or a password manager like Bitwarden asks to save a passkey for this site.":
    "Zařízení nebo bezpečnostní klíč se zeptá, jestli má pro tento web uložit přístupový klíč.",
  "Couldn't add the passkey - try again.": "Přístupový klíč se nepodařilo přidat – zkuste to znovu.",
  "Waiting for passkey…": "Čeká se na přístupový klíč…",
  "Waiting for the passkey…": "Čeká se na přístupový klíč…",
  "Add passkey": "Přidat přístupový klíč",
  "Cancel and log out": "Zrušit a odhlásit se",
  "Use your authenticator app": "Použít ověřovací aplikaci",
  "Use a passkey": "Použít přístupový klíč",
  "Use passkey": "Použít přístupový klíč",
  "Use a recovery code": "Použít záložní kód",
  "This step expired - log in again.": "Tento krok vypršel – přihlaste se znovu.",
  "Your password was right. Now confirm it's you.": "Heslo je správné. Teď potvrďte, že jste to vy.",
  "That passkey didn't work - try again.": "Tento přístupový klíč nefunguje – zkuste to znovu.",
  "Each recovery code works once. Afterwards, check your two-step login on the Security page.":
    "Každý záložní kód funguje jednou. Potom zkontrolujte dvoufázové přihlášení na stránce Zabezpečení.",
  "Recovery code": "Záložní kód",
  "Save your recovery codes": "Uložte si záložní kódy",
  "Set up two-step login": "Nastavte si dvoufázové přihlášení",
  "This account needs a second step when you log in, besides your password. Pick one; you can add more later.":
    "Kromě hesla je při přihlášení potřeba druhý krok. Jeden si vyberte, další můžete přidat později.",
  "Authenticator app": "Ověřovací aplikace",
  "A 6-digit code from an app on your phone": "Šestimístný kód z aplikace v telefonu",
  Passkey: "Přístupový klíč",
  "Your device, a security key or a password manager": "Vaše zařízení nebo bezpečnostní klíč",
  required: "povinné",
  "After your password, a code from your phone or a passkey. Someone who learns your password still can't log in.":
    "Po hesle ještě kód z telefonu nebo přístupový klíč. Samotné heslo pak nikomu k přihlášení nestačí.",
  "Couldn't load your two-step login.": "Dvoufázové přihlášení se nepodařilo načíst.",
  "You'll be asked to set it up at your next login.": "Nastavíte si ho při příštím přihlášení.",
  "Not set up.": "Není nastavené.",
  "added {date}": "přidáno {date}",
  "last used {date}": "naposledy použito {date}",
  "never used": "nepoužito",
  Remove: "Odebrat",
  "{left} of 10 left": "zbývá {left} z 10",
  "New codes": "Nové kódy",
  "Add authenticator app": "Přidat ověřovací aplikaci",
  "Add an authenticator app": "Přidat ověřovací aplikaci",
  "Add a passkey": "Přidat přístupový klíč",
  "New recovery codes": "Nové záložní kódy",
  "Remove this factor?": "Odebrat tento způsob?",
  "Your recovery codes": "Vaše záložní kódy",
  Added: "Přidáno",
  "Your current codes stop working.": "Současné kódy přestanou platit.",
  "“{name}” will no longer work for logging in.": "„{name}“ už k přihlášení nepůjde použít.",
  "This factor": "Tento způsob",
  "Confirm with your login password first.": "Nejdřív to potvrďte přihlašovacím heslem.",
  "You can use it at your next login.": "Použít ho můžete při příštím přihlášení.",
  "Login password": "Přihlašovací heslo",
  Cancel: "Zrušit",
  "Create new codes": "Vytvořit nové kódy",

  // The vault
  Locked: "Zamčeno",
  "Unlock your vault to see {what}.": "Odemkněte trezor a uvidíte {what}.",
  this: "obsah",
  "your passkeys, recovery key and passphrase settings": "nastavení přístupových klíčů, záchranného klíče a heslové fráze",
  Unlock: "Odemknout",
  Lock: "Zamknout",
  "That's not the right passphrase.": "To není správná heslová fráze.",
  "Choose a passphrase": "Zvolte si heslovou frázi",
  "Your data is encrypted. Unlock it for this session.": "Vaše data jsou zašifrovaná. Odemknou se pro toto přihlášení.",
  "It encrypts your data. Pick one you'll remember; a recovery key (Security page) is the only backup.":
    "Šifruje vaše data. Zvolte takovou, kterou si zapamatujete; jedinou zálohou je záchranný klíč (stránka Zabezpečení).",
  "Unlock with passkey": "Odemknout přístupovým klíčem",
  Passphrase: "Heslová fráze",
  "New passphrase": "Nová heslová fráze",
  "Passphrase (at least 8 characters)": "Heslová fráze (nejméně 8 znaků)",
  "Repeat the passphrase": "Heslová fráze znovu",
  "The passphrases don't match.": "Heslové fráze se neshodují.",
  "Unlocking…": "Odemykání…",
  "Set passphrase": "Nastavit heslovou frázi",
  "Forgot your passphrase? Use your recovery key": "Zapomněli jste heslovou frázi? Použijte záchranný klíč",
  "That recovery key doesn't match.": "Tento záchranný klíč nesouhlasí.",
  "Recovery key": "Záchranný klíč",
  "Enter the recovery key you saved. Dashes and spaces don't matter.": "Zadejte uložený záchranný klíč. Na pomlčkách a mezerách nezáleží.",
  Back: "Zpět",
  "That passkey didn't unlock this vault.": "Tento přístupový klíč trezor neodemkl.",
  "Passkey unlock failed - use your passphrase.": "Odemknutí přístupovým klíčem se nepovedlo – použijte heslovou frázi.",
  "Passkey added.": "Přístupový klíč je přidaný.",
  "Couldn't add the passkey.": "Přístupový klíč se nepodařilo přidat.",

  // The Security page
  Security: "Zabezpečení",
  "Couldn't load your unlock methods.": "Způsoby odemykání se nepodařilo načíst.",
  "Always works, on any device. If you forget it, only your recovery key gets you back in.":
    "Funguje vždy a na každém zařízení. Když ji zapomenete, pomůže jen záchranný klíč.",
  "You unlocked with your recovery key. Choose a new passphrase now.": "Odemkli jste záchranným klíčem. Zvolte si teď novou heslovou frázi.",
  "New passphrase (at least 8 characters)": "Nová heslová fráze (nejméně 8 znaků)",
  "Repeat new passphrase": "Nová heslová fráze znovu",
  "Passphrase changed. The old one no longer works.": "Heslová fráze je změněná. Stará už neplatí.",
  "Change passphrase": "Změnit heslovou frázi",
  Passkeys: "Přístupové klíče",
  "Unlock with this device's fingerprint, face or PIN instead of typing the passphrase. Add one per device.":
    "Odemykání otiskem, obličejem nebo PINem zařízení místo psaní heslové fráze. Přidejte si klíč na každém zařízení.",
  "No passkeys yet.": "Zatím žádné přístupové klíče.",
  "Added {date}": "Přidáno {date}",
  "Remove passkey?": "Odebrat přístupový klíč?",
  "“{name}” will no longer unlock your vault. Your data isn't affected.": "„{name}“ už trezor neodemkne. Vašich dat se to netýká.",
  "Couldn't remove it - try again.": "Odebrání se nepovedlo – zkuste to znovu.",
  "Unlocks your vault if you forget the passphrase. Store it offline: printed, or in a password manager.":
    "Odemkne trezor, když zapomenete heslovou frázi. Uložte ho mimo počítač, třeba vytištěný.",
  "You don't have one. If you forget your passphrase, your data can't be recovered.": "Žádný nemáte. Když zapomenete heslovou frázi, data už nepůjde obnovit.",
  "Created {date}.": "Vytvořen {date}.",
  "Created {date}": "Vytvořen {date}",
  "Replace recovery key": "Nahradit záchranný klíč",
  "Create recovery key": "Vytvořit záchranný klíč",
  "Your recovery key": "Váš záchranný klíč",
  "This is the only time it's shown.": "Vidíte ho jen teď.",
  "Saving it replaces your current recovery key, which stops working.": "Uložením nahradí současný záchranný klíč, který přestane platit.",
  "I've stored it somewhere safe": "Mám ho bezpečně uložený",
  "Couldn't save it - try again.": "Uložení se nepovedlo – zkuste to znovu.",
  "Save recovery key": "Uložit záchranný klíč",
  "{email} — verified.": "{email} – ověřený.",
  "{email} — not verified yet. Verify it so password resets reach you.": "{email} – zatím neověřený. Ověřte ho, ať vám dojde odkaz pro nové heslo.",
  "Email links aren't enabled on this server.": "Odkazy e-mailem tu nejsou zapnuté.",
  "We sent a verification link to {email}.": "Ověřovací odkaz jsme poslali na {email}.",
  "Couldn't send it — try again.": "Odeslání se nepovedlo – zkuste to znovu.",
  "Send verification link": "Poslat ověřovací odkaz",
  "New email": "Nový e-mail",
  "Current password": "Současné heslo",
  "We sent a link to {email} — open it there to finish the change.": "Na {email} jsme poslali odkaz. Změnu dokončíte jeho otevřením.",
  "Send link to new email": "Poslat odkaz na nový e-mail",
  "This device": "Toto zařízení",
  "Another device": "Jiné zařízení",
  Sessions: "Přihlášení",
  "Devices signed in to your account. Signing one out ends that login (and locks its vault).":
    "Zařízení přihlášená k vašemu účtu. Odhlášením se tam ukončí přihlášení a zamkne trezor.",
  "Loading…": "Načítání…",
  "No active sessions found.": "Žádná aktivní přihlášení.",
  "Signed in {date}": "Přihlášeno {date}",
  "last seen {date}": "naposledy aktivní {date}",
  "this device": "toto zařízení",
  "Sign out": "Odhlásit",
  "Signing out…": "Odhlašování…",
  "Sign out everywhere else": "Odhlásit všude jinde",
  "Sign out everywhere else?": "Odhlásit všude jinde?",
  "Sign out this device?": "Odhlásit toto zařízení?",
  "Every other login ends right away. This device stays signed in.": "Všechna ostatní přihlášení hned skončí. Toto zařízení zůstane přihlášené.",
  "That login ends right away, and its vault locks. Anything unsaved there is lost.":
    "Přihlášení tam hned skončí a trezor se zamkne. Co tam není uložené, se ztratí.",
  "Couldn't sign out — try again.": "Odhlášení se nepovedlo – zkuste to znovu.",
  "API tokens": "API tokeny",
  "For scripts and integrations: a token acts with your permissions, without a vault. Keep it secret — revoke it here if it leaks. Creating one asks for your login password, and changing that password revokes every token.":
    "Pro skripty a propojení: token má vaše oprávnění, ale ne trezor. Držte ho v tajnosti, a kdyby unikl, tady ho zrušte. K vytvoření je potřeba přihlašovací heslo a jeho změna zruší všechny tokeny.",
  "This is the only time the token is shown. Store it somewhere safe now.": "Token vidíte jen teď. Hned si ho bezpečně uložte.",
  "Done — I've stored it": "Hotovo, mám ho uložený",
  "Token name (e.g. laptop script)": "Název tokenu (např. skript v notebooku)",
  "Token name": "Název tokenu",
  "Creating…": "Vytváření…",
  "Create token": "Vytvořit token",
  "Couldn't create the token — try again.": "Token se nepodařilo vytvořit – zkuste to znovu.",
  "No API tokens yet.": "Zatím žádné API tokeny.",
  "expires {date}": "platí do {date}",
  Revoke: "Zrušit platnost",
  "Revoking…": "Rušení…",
  "Revoke this token?": "Zrušit platnost tokenu?",
  "“{name}” stops working right away. Anything using it loses access.": "„{name}“ hned přestane platit. Co ho používá, ztratí přístup.",
  "Couldn't revoke it — try again.": "Zrušení se nepovedlo – zkuste to znovu.",
  "What you log in with. Change it if someone gave you a temporary one. Your vault passphrase stays the same.":
    "Tím se přihlašujete. Změňte si ho, pokud jste od někoho dostali dočasné. Heslová fráze trezoru zůstává.",
  "New password (at least 8 characters)": "Nové heslo (nejméně 8 znaků)",
  "Login password changed.": "Přihlašovací heslo je změněné.",
  "Change login password": "Změnit přihlašovací heslo",
  "Your organization's policy doesn't allow this.": "Pravidla vaší organizace to nedovolují.",

  // The built-in frame
  "Nothing here.": "Tady nic není.",
  "You don't have access to this page.": "K této stránce nemáte přístup.",
  More: "Další",
  Main: "Hlavní",
  Appearance: "Vzhled",
} as const;

/** What the server answers in words, as vault-service writes it. Anything not here is shown in its English. */
const csServer: Record<string, string> = {
  "wrong password": "Nesprávné heslo.",
  "wrong code": "Nesprávný kód.",
  "session ended - log in again": "Přihlášení skončilo – přihlaste se znovu.",
  "start the setup first": "Nejdřív začněte s nastavením.",
  "start the passkey login again": "Začněte s přístupovým klíčem znovu.",
  "that passkey is already registered": "Tento přístupový klíč už máte přidaný.",
  "passkey login failed": "Přihlášení přístupovým klíčem se nepovedlo.",
  "unknown passkey": "Neznámý přístupový klíč.",
  "that's your current email": "To je váš současný e-mail.",
  "two-step login is required: add another factor first": "Dvoufázové přihlášení je povinné: nejdřív přidejte jiný způsob.",
  "wrong code; check the time on your phone": "Nesprávný kód; zkontrolujte čas v telefonu.",
  "wrong recovery key": "Nesprávný záchranný klíč.",
  "Passkeys need a secure connection (https://, or http://localhost) - this page is being served over plain HTTP.":
    "Přístupové klíče potřebují zabezpečené připojení (https).",
  "This passkey provider doesn't support the PRF extension, which vault unlock needs (some password managers don't yet). If it just saved a passkey, delete it there; a security key or your phone's passkeys may work instead.":
    "Tento přístupový klíč neumí odemykat trezor (chybí mu rozšíření PRF). Pokud se právě uložil, smažte ho; zkuste bezpečnostní klíč nebo klíč v telefonu.",
  "This passkey said it supports PRF but didn't return a key, so it can't unlock the vault. If it just saved a passkey, delete it there.":
    "Tento přístupový klíč trezor neodemkne. Pokud se právě uložil, smažte ho.",
  "that password is too commonly used — choose a less obvious one": "Toto heslo je příliš běžné – zvolte méně obvyklé.",
  "that passphrase is too commonly used — choose a less obvious one": "Tato heslová fráze je příliš běžná – zvolte méně obvyklou.",
  "that password appears in known data breaches — choose a different one": "Toto heslo je mezi uniklými – zvolte jiné.",
  "that passphrase appears in known data breaches — choose a different one": "Tato heslová fráze je mezi uniklými – zvolte jinou.",
};

export type Text = keyof typeof cs;
export interface Say {
  (text: Text, values?: Readonly<Record<string, string | number>>): string;
  /** The server's own message, as a sentence. */
  server(message: string): string;
  date(iso: string): string;
}

function sayIn(language: string): Say {
  const czech = language === "cs";
  const say = (text: Text, values: Readonly<Record<string, string | number>> = {}) =>
    (czech ? cs[text] : text).replace(/\{(\w+)\}/g, (whole, key: string) => (Object.hasOwn(values, key) ? String(values[key]) : whole));
  return Object.assign(say, {
    server: (message: string) => {
      const length = /^choose a (password|passphrase) of at least (\d+) characters$/.exec(message);
      if (czech && length)
        return length[1] === "password" ? `Zvolte heslo aspoň o ${length[2]} znacích.` : `Zvolte heslovou frázi aspoň o ${length[2]} znacích.`;
      return (czech && csServer[message]) || `${message[0]?.toUpperCase() ?? ""}${message.slice(1)}${message.endsWith(".") ? "" : "."}`;
    },
    // Czech dates in the Czech app; otherwise as the browser is set.
    date: (iso: string) => new Date(iso).toLocaleDateString(czech ? "cs-CZ" : undefined, { year: "numeric", month: "short", day: "numeric" }),
  });
}

/** `t("Log in")` in the app's language. */
export function useText(): Say {
  const language = useLanguage();
  return useMemo(() => sayIn(language), [language]);
}
