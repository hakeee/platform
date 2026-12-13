import { createHmac, hkdfSync } from "node:crypto";
import { decryptField, encryptField } from "./aes.js";
import { LEGACY_BLIND_INDEX_INFO, blindIndex as legacyBlindIndex, deriveBlindIndexKey } from "./blindIndex.js";
import { openEnvelope, sealEnvelope } from "./envelope.js";
import { openSealed, sealPublicKeyOf } from "./seal.js";

/**
 * Lowercase dotted names, e.g. `notes` or `notes.attachments`. Names go
 * into HKDF info strings, so they're kept to a charset that can't collide
 * with the `:` separators used there.
 */
const SCOPE_NAME = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)*$/;

export class InvalidScopeError extends Error {}

export function assertScopeName(name: string): void {
  if (!SCOPE_NAME.test(name)) {
    throw new InvalidScopeError(`invalid vault scope name "${name}" - expected e.g. "notes" or "notes.attachments"`);
  }
  // Inherited-property names must never reach plain-object lookups (scopeSecrets["constructor"]).
  if (name.split(".").some((part) => part === "constructor" || part === "prototype")) {
    throw new InvalidScopeError(`invalid vault scope name "${name}" - reserved segment`);
  }
}

/**
 * Contexts are joined to the value with a NUL byte in blind indexes, so
 * they can't contain one. Empty is rejected too: a context is the caller's
 * deliberate statement of where a value lives (e.g. `"note.body"`).
 */
function assertContext(context: string): void {
  if (context.length === 0 || context.includes("\0")) {
    throw new InvalidScopeError(`invalid vault context ${JSON.stringify(context)} - expected e.g. "note.body"`);
  }
}

export interface ScopeKeys {
  encryptionKey: Buffer;
  indexKey: Buffer;
  /** Seeds the scope's sealing key pair (`sealPublicKey`, `unseal`). Absent from keys made before sealing existed. */
  sealSeed?: Buffer;
}

/**
 * Independent keys per scope, all derived from the user's DEK, so a
 * scope can never decrypt or link another scope's data, and its
 * encryption, blind-index and sealing keys never double up. The `:v1` suffix
 * allows rotating a derivation later without touching the DEK.
 */
export function deriveScopeKeys(dek: Buffer, scope: string): ScopeKeys {
  assertScopeName(scope);
  const derive = (purpose: string) => Buffer.from(hkdfSync("sha256", dek, Buffer.alloc(0), `vault-service:scope:${scope}:${purpose}:v1`, 32));
  return { encryptionKey: derive("enc"), indexKey: derive("blind-index"), sealSeed: derive("seal") };
}

/**
 * Everything one feature may do with the vault, and nothing more: it never
 * sees the DEK or another scope's keys.
 *
 * `Context` lets a feature pin down where its encrypted values live, e.g.
 * `vault.scope<"note.title" | "note.body">("notes")`, so a typo in a
 * context is a compile error rather than undecryptable data.
 */
export interface VaultScope<Context extends string = string> {
  readonly name: string;
  encrypt(context: Context, plaintext: Buffer): Buffer;
  encryptString(context: Context, plaintext: string): Buffer;
  decrypt(context: Context, envelope: Buffer): Buffer;
  decryptString(context: Context, envelope: Buffer): string;
  /**
   * Deterministic HMAC for exact-match lookups on an encrypted value.
   * Keyed per scope and separated per context, so the same value in two
   * columns (or two scopes) yields unrelated indexes.
   */
  blindIndex(context: Context, value: string): string;
  /**
   * The scope's public key for sealed boxes (`seal` from `@hakeee/vault-service/seal`): anyone with it
   * can seal a value that only this scope, unlocked, opens. Not secret; the same for the scope's whole
   * life (it's derived, never stored), so a module may keep it where a locked caller or a device can read it.
   */
  sealPublicKey(): Promise<Uint8Array>;
  /** Opens a value sealed to `sealPublicKey()` with the same `context`; throws when it doesn't open. */
  unseal(context: Context, sealed: Uint8Array): Promise<Buffer>;
  unsealString(context: Context, sealed: Uint8Array): Promise<string>;
}

export function createVaultScope<Context extends string = string>(name: string, keys: ScopeKeys, isRevoked: () => boolean = () => false): VaultScope<Context> {
  const { encryptionKey, indexKey, sealSeed } = keys;
  const seed = () => {
    guard();
    if (!sealSeed) throw new Error(`vault scope "${name}" has no sealing key (keys from an older vault-service)`);
    return sealSeed;
  };
  const unseal = async (context: string, sealed: Uint8Array) => {
    assertContext(context);
    return Buffer.from(await openSealed(seed(), context, sealed));
  };
  const guard = () => {
    if (isRevoked()) throw new Error("vault session has been locked");
  };
  const open = (context: string, envelope: Buffer) => {
    guard();
    assertContext(context);
    return openEnvelope(encryptionKey, context, envelope);
  };
  return {
    name,
    encrypt(context, plaintext) {
      guard();
      assertContext(context);
      return sealEnvelope(encryptionKey, context, plaintext);
    },
    encryptString(context, plaintext) {
      guard();
      assertContext(context);
      return sealEnvelope(encryptionKey, context, Buffer.from(plaintext, "utf8"));
    },
    decrypt: open,
    decryptString: (context, envelope) => open(context, envelope).toString("utf8"),
    blindIndex(context, value) {
      guard();
      assertContext(context);
      return createHmac("sha256", indexKey).update(context, "utf8").update("\0").update(value, "utf8").digest("hex");
    },
    sealPublicKey: async () => sealPublicKeyOf(seed()),
    unseal,
    unsealString: async (context, sealed) => (await unseal(context, sealed)).toString("utf8"),
  };
}

/**
 * Data written before scopes existed: the old unversioned
 * `iv || ciphertext || authTag` layout under the raw DEK, with no context,
 * and blind indexes under `LEGACY_BLIND_INDEX_INFO`. Kept so Ebba's existing
 * rows keep working without re-encryption. New features should use a named
 * scope instead.
 */
export interface LegacyVaultScope {
  encrypt(plaintext: Buffer): Buffer;
  encryptString(plaintext: string): Buffer;
  decrypt(blob: Buffer): Buffer;
  decryptString(blob: Buffer): string;
  blindIndex(value: string): string;
}

export function createLegacyScope(
  dek: Buffer,
  indexKey: Buffer = deriveBlindIndexKey(dek, LEGACY_BLIND_INDEX_INFO),
  isRevoked: () => boolean = () => false,
): LegacyVaultScope {
  const guard = () => {
    if (isRevoked()) throw new Error("vault session has been locked");
  };
  return {
    encrypt: (plaintext) => {
      guard();
      return encryptField(dek, plaintext);
    },
    encryptString: (plaintext) => {
      guard();
      return encryptField(dek, Buffer.from(plaintext, "utf8"));
    },
    decrypt: (blob) => {
      guard();
      return decryptField(dek, blob);
    },
    decryptString: (blob) => {
      guard();
      return decryptField(dek, blob).toString("utf8");
    },
    blindIndex: (value) => {
      guard();
      return legacyBlindIndex(indexKey, value);
    },
  };
}
