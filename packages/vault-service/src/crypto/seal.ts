/**
 * Sealed boxes: anyone holding a scope's public key can seal a value that
 * only that scope, in an unlocked vault, can open. For data that arrives
 * while the vault is locked or the device is offline (a thought captured on
 * a phone), so it's never readable in between: not on the device, not on
 * the server, not in a backup.
 *
 * HPKE (RFC 9180) base mode, single shot: DHKEM(X25519, HKDF-SHA256),
 * HKDF-SHA256, AES-256-GCM, from `@hpke/core` over WebCrypto. This file
 * uses no Node APIs, so browsers import it too (`@hakeee/vault-service/seal`).
 *
 * Format: `0x01 || enc (32) || ciphertext || tag (16)`. The context
 * (`"capture.entry"`) is authenticated as associated data `0x01 || context`,
 * like the vault's envelopes, so a sealed value moved to another column
 * won't open. The version byte leaves room for a hybrid post-quantum KEM.
 */
import { Aes256Gcm, CipherSuite, DhkemX25519HkdfSha256, HkdfSha256 } from "@hpke/core";

const VERSION = 0x01;
const ENC_LENGTH = 32;
const INFO = new TextEncoder().encode("vault-service:seal:v1");

let suite: CipherSuite | undefined;
const suiteOf = () => (suite ??= new CipherSuite({ kem: new DhkemX25519HkdfSha256(), kdf: new HkdfSha256(), aead: new Aes256Gcm() }));

export class SealedFormatError extends Error {}

function aadOf(context: string): Uint8Array {
  if (context.length === 0 || context.includes("\0"))
    throw new SealedFormatError(`invalid seal context ${JSON.stringify(context)} - expected e.g. "capture.entry"`);
  const text = new TextEncoder().encode(context);
  const aad = new Uint8Array(1 + text.length);
  aad[0] = VERSION;
  aad.set(text, 1);
  return aad;
}

const bytes = (value: Uint8Array | string) => (typeof value === "string" ? new TextEncoder().encode(value) : value);

/** Seals `plaintext` to a scope's public key (`VaultScope.sealPublicKey()`), bound to `context`. */
export async function seal(publicKey: Uint8Array, context: string, plaintext: Uint8Array | string): Promise<Uint8Array> {
  if (publicKey.length !== 32) throw new SealedFormatError("a seal public key is 32 bytes");
  const s = suiteOf();
  const recipientPublicKey = await s.kem.deserializePublicKey(publicKey);
  const { enc, ct } = await s.seal({ recipientPublicKey, info: INFO }, bytes(plaintext), aadOf(context));
  const out = new Uint8Array(1 + ENC_LENGTH + ct.byteLength);
  out[0] = VERSION;
  out.set(new Uint8Array(enc), 1);
  out.set(new Uint8Array(ct), 1 + ENC_LENGTH);
  return out;
}

/** The key pair a 32-byte seed always gives (HPKE's DeriveKeyPair), so nothing private is ever stored. */
async function keyPairOf(seed: Uint8Array): Promise<CryptoKeyPair> {
  return suiteOf().kem.deriveKeyPair(seed);
}

/** @internal - the public half for a seed; scopes expose it as `sealPublicKey()`. */
export async function sealPublicKeyOf(seed: Uint8Array): Promise<Uint8Array> {
  const s = suiteOf();
  return new Uint8Array(await s.kem.serializePublicKey((await keyPairOf(seed)).publicKey));
}

/** @internal - opens a sealed value with the seed's key pair; scopes expose it as `unseal()`. Throws when it doesn't open. */
export async function openSealed(seed: Uint8Array, context: string, sealed: Uint8Array): Promise<Uint8Array> {
  if (sealed.length < 1 + ENC_LENGTH + 16 || sealed[0] !== VERSION) throw new SealedFormatError("not a sealed value (or an unknown version)");
  const aad = aadOf(context);
  const recipientKey = await keyPairOf(seed);
  const plaintext = await suiteOf().open({ recipientKey, enc: sealed.slice(1, 1 + ENC_LENGTH), info: INFO }, sealed.slice(1 + ENC_LENGTH), aad);
  return new Uint8Array(plaintext);
}
