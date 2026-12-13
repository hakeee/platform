/**
 * The device side of capture: a queue of sealed entries in `localStorage`, sent with `drop` when online.
 * Each entry is sealed to the person's capture key before it's stored, so the queue holds nothing readable:
 * not on the device, not in transit, not on the server until the person unlocks. No React, no module-host:
 * a service worker or a share target can use it too.
 *
 * ```ts
 * const queue = createCaptureQueue();
 * await queue.add({ text, kind }, publicKey);        // the key from `capture.sealKey`, cached here for offline use
 * await queue.flush((entries) => capture.commands.drop.call({ entries }), publicKey);
 * ```
 *
 * Entries remember whose key sealed them; `flush` sends only the current person's, so a shared device never
 * hands one person's entries to another's account.
 */
import { seal } from "@hakeee/vault-service/seal";
import { SEAL_CONTEXT, type SealedEntry } from "./contract.js";

export interface QueuedEntry {
  /** The device's id: the server keeps one copy however often it's sent. */
  id: string;
  /** Base64 of the sealed entry. */
  sealed: string;
  /** Which key sealed it (the start of the public key). */
  key: string;
  /** When it was written (ms). */
  at: number;
}

/** The part of `Storage` the queue uses. */
export interface QueueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const toBase64 = (bytes: Uint8Array) => {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
};
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
/** A short, non-secret name for a public key. */
export const keyId = (publicKey: string) => publicKey.slice(0, 12);

/** A new device id for an entry (base64url, 22 characters). `getRandomValues` works on any page, unlike `randomUUID`. */
export const newClientId = () =>
  toBase64(crypto.getRandomValues(new Uint8Array(16)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

/**
 * Whether this page can seal: WebCrypto's `subtle` exists only in secure contexts (HTTPS, localhost). A page
 * served over plain HTTP sends entries with `write` instead, for the server to seal on arrival.
 */
export const canSealHere = () => globalThis.isSecureContext !== false && globalThis.crypto?.subtle !== undefined;

export function createCaptureQueue({ storage = globalThis.localStorage, name = "capture" }: { storage?: QueueStorage; name?: string } = {}) {
  const queueKey = `${name}.queue`;
  const sealKeyKey = `${name}.sealKey`;
  const listeners = new Set<() => void>();
  const read = (): QueuedEntry[] => {
    try {
      const parsed = JSON.parse(storage.getItem(queueKey) ?? "[]") as unknown;
      return Array.isArray(parsed) ? (parsed as QueuedEntry[]) : [];
    } catch {
      return [];
    }
  };
  const write = (entries: QueuedEntry[]) => {
    storage.setItem(queueKey, JSON.stringify(entries));
    for (const l of listeners) l();
  };
  let sending: Promise<number> | undefined;

  return {
    /** The last public key this device saw (for sealing offline), or null. */
    knownKey: (): string | null => storage.getItem(sealKeyKey),
    /** Remember the person's public key (from `capture.sealKey` or `settle`). */
    rememberKey(publicKey: string) {
      if (storage.getItem(sealKeyKey) !== publicKey) storage.setItem(sealKeyKey, publicKey);
    },
    /** Seals an entry to `publicKey` and keeps it until it's sent. */
    async add(entry: { text: string; kind?: string }, publicKey: string): Promise<QueuedEntry> {
      const at = Date.now();
      const payload: SealedEntry = { text: entry.text, ...(entry.kind ? { kind: entry.kind } : {}), capturedAt: new Date(at).toISOString() };
      const sealed = await seal(fromBase64(publicKey), SEAL_CONTEXT, JSON.stringify(payload));
      const queued = { id: newClientId(), sealed: toBase64(sealed), key: keyId(publicKey), at };
      write([...read(), queued]);
      return queued;
    },
    /** Entries waiting to be sent: all, or those sealed with `publicKey`. */
    waiting: (publicKey?: string) => read().filter((e) => !publicKey || e.key === keyId(publicKey)).length,
    /**
     * Sends the entries sealed with `publicKey`, 50 at a time, and forgets each batch once it's accepted. Resolves
     * with how many were sent; a failed send keeps the rest for next time. One flush at a time.
     */
    flush(send: (entries: { id: string; sealed: string }[]) => Promise<unknown>, publicKey: string): Promise<number> {
      if (sending) return sending;
      const run = async () => {
        let sent = 0;
        for (;;) {
          const batch = read()
            .filter((e) => e.key === keyId(publicKey))
            .slice(0, 50);
          if (!batch.length) return sent;
          await send(batch.map(({ id, sealed }) => ({ id, sealed })));
          const done = new Set(batch.map((e) => e.id));
          write(read().filter((e) => !done.has(e.id)));
          sent += batch.length;
        }
      };
      // Cleared after it settles (not inside it: an empty queue finishes before the assignment).
      sending = run().finally(() => {
        sending = undefined;
      });
      return sending;
    },
    /** Called whenever the queue changes (on this page). */
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

export type CaptureQueue = ReturnType<typeof createCaptureQueue>;
