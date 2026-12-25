import { ApiError, PasskeyUnsupportedError, useUnlockWithPasskey, useUnlockWithPassword, useUnlockWithRecoveryKey } from "@hakeee/vault-service-react";
import {
  Alert,
  AlertDescription,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Input,
} from "../index.js";
import { createContext, useContext, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { markRecovered } from "./recovered.js";
import { useText, type Say } from "./text.js";

export interface VaultInfo {
  unlocked: boolean;
  hasVault: boolean;
  hasPasskey: boolean;
  hasRecoveryKey: boolean;
}

const UnlockContext = createContext<{ open(): void } | null>(null);

/** Opens the unlock dialog, from anywhere under `<UnlockProvider>`. */
export function useUnlock(): { open(): void } {
  const value = useContext(UnlockContext);
  if (!value) throw new Error("useUnlock needs <UnlockProvider>");
  return value;
}

/**
 * Owns the unlock dialog for the logged-in shell. Pages stay usable while
 * locked; the header's Unlock button and `<LockedNotice>` open this. The
 * very first time (no vault yet) it opens by itself to set a passphrase,
 * unless `askForPassphrase` is false (apps whose everyday use needs no
 * vault). `onRecovered` runs after a recovery-key unlock - send the user
 * to pick a new passphrase (`<SecurityPage>` then asks for one).
 */
export function UnlockProvider({
  vault,
  onRecovered,
  askForPassphrase = true,
  children,
}: {
  vault: VaultInfo;
  onRecovered?: () => void;
  askForPassphrase?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(askForPassphrase && !vault.unlocked && !vault.hasVault);
  useEffect(() => {
    if (vault.unlocked) setOpen(false);
  }, [vault.unlocked]);

  return (
    <UnlockContext.Provider value={{ open: () => setOpen(true) }}>
      {children}
      <Dialog open={open && !vault.unlocked} onOpenChange={setOpen}>
        <DialogContent>{open && <UnlockForm vault={vault} onRecovered={onRecovered} />}</DialogContent>
      </Dialog>
    </UnlockContext.Provider>
  );
}

/** A page section's fallback while locked. */
export function LockedNotice({ what }: { what?: string }) {
  const t = useText();
  const unlock = useUnlock();
  return (
    <Card className="w-full max-w-xl">
      <CardHeader>
        <CardTitle>{t("Locked")}</CardTitle>
        <CardDescription>{t("Unlock your vault to see {what}.", { what: what ?? t("this") })}</CardDescription>
      </CardHeader>
      <CardContent>
        <Button type="button" onClick={unlock.open}>
          {t("Unlock")}
        </Button>
      </CardContent>
    </Card>
  );
}

function UnlockForm({ vault, onRecovered }: { vault: VaultInfo; onRecovered?: () => void }) {
  const t = useText();
  const [useRecovery, setUseRecovery] = useState(false);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const unlock = useUnlockWithPassword();
  const passkey = useUnlockWithPasskey();

  if (useRecovery) return <RecoveryUnlock onBack={() => setUseRecovery(false)} onRecovered={onRecovered} />;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (password && (vault.hasVault || password === confirm)) unlock.mutate(password);
  }

  const error =
    unlock.error instanceof ApiError && unlock.error.status === 401
      ? t("That's not the right passphrase.")
      : unlock.error instanceof ApiError && unlock.error.status === 429
        ? t("Too many failed attempts. Wait a few minutes and try again.")
        : unlock.error instanceof ApiError && unlock.error.status === 400
          ? t.server(unlock.error.message)
          : unlock.isError
            ? t("Couldn't reach the server - try again.")
            : passkeyError(t, passkey.error);

  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <DialogHeader>
        <DialogTitle>{vault.hasVault ? t("Unlock") : t("Choose a passphrase")}</DialogTitle>
        <DialogDescription>
          {vault.hasVault
            ? t("Your data is encrypted. Unlock it for this session.")
            : t("It encrypts your data. Pick one you'll remember; a recovery key (Security page) is the only backup.")}
        </DialogDescription>
      </DialogHeader>
      {vault.hasPasskey && (
        <Button type="button" disabled={passkey.isPending} onClick={() => passkey.mutate()}>
          {passkey.isPending ? t("Waiting for passkey…") : t("Unlock with passkey")}
        </Button>
      )}
      <Input
        type="password"
        autoFocus={!vault.hasPasskey}
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        placeholder={vault.hasVault ? t("Passphrase") : t("Passphrase (at least 8 characters)")}
        aria-label={vault.hasVault ? t("Passphrase") : t("New passphrase")}
        aria-invalid={unlock.isError || undefined}
        autoComplete={vault.hasVault ? "current-password" : "new-password"}
      />
      {!vault.hasVault && (
        <Input
          type="password"
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
          placeholder={t("Repeat the passphrase")}
          aria-label={t("Repeat the passphrase")}
          aria-invalid={(confirm !== "" && confirm !== password) || undefined}
          autoComplete="new-password"
        />
      )}
      {!vault.hasVault && confirm !== "" && confirm !== password && <p className="text-sm text-destructive">{t("The passphrases don't match.")}</p>}
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <Button
        type="submit"
        variant={vault.hasPasskey ? "secondary" : "default"}
        disabled={unlock.isPending || !password || (!vault.hasVault && password !== confirm)}
      >
        {unlock.isPending ? t("Unlocking…") : vault.hasVault ? t("Unlock") : t("Set passphrase")}
      </Button>
      {vault.hasRecoveryKey && (
        <Button type="button" variant="link" size="sm" onClick={() => setUseRecovery(true)}>
          {t("Forgot your passphrase? Use your recovery key")}
        </Button>
      )}
    </form>
  );
}

function RecoveryUnlock({ onBack, onRecovered }: { onBack: () => void; onRecovered?: () => void }) {
  const t = useText();
  const [key, setKey] = useState("");
  const unlock = useUnlockWithRecoveryKey();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!key.trim()) return;
    // Straight to setting a new passphrase: the old one is presumably forgotten.
    unlock.mutate(key.trim(), {
      onSuccess: () => {
        setKey("");
        markRecovered();
        onRecovered?.();
      },
      onError: () => setKey(""),
    });
  }

  const error =
    unlock.error instanceof ApiError && unlock.error.status === 401
      ? t("That recovery key doesn't match.")
      : unlock.error instanceof ApiError && unlock.error.status === 429
        ? t("Too many failed attempts. Wait a few minutes and try again.")
        : unlock.isError
          ? t("Couldn't reach the server - try again.")
          : null;

  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <DialogHeader>
        <DialogTitle>{t("Recovery key")}</DialogTitle>
        <DialogDescription>{t("Enter the recovery key you saved. Dashes and spaces don't matter.")}</DialogDescription>
      </DialogHeader>
      <Input
        autoFocus
        type="password"
        value={key}
        onChange={(e) => setKey(e.target.value)}
        placeholder="xxxx-xxxx-xxxx-…"
        autoComplete="off"
        spellCheck={false}
        className="font-mono"
      />
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <Button type="submit" disabled={unlock.isPending || !key.trim()}>
        {unlock.isPending ? t("Unlocking…") : t("Unlock")}
      </Button>
      <Button type="button" variant="link" size="sm" onClick={onBack}>
        {t("Back")}
      </Button>
    </form>
  );
}

function passkeyError(t: Say, error: Error | null): string | null {
  if (!error) return null;
  if (error instanceof PasskeyUnsupportedError) return t.server(error.message);
  if (error.name === "NotAllowedError") return null; // dismissed the browser prompt
  if (error instanceof ApiError && error.status === 401) return t("That passkey didn't unlock this vault.");
  return t("Passkey unlock failed - use your passphrase.");
}
