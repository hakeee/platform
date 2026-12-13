# Cryptography inventory & post-quantum readiness

Assessment date: 2026-12-12. This document inventories every cryptographic
primitive the platform uses (first-party code and the choices embedded in its
auth-relevant dependencies), classifies quantum exposure, and records the
migration posture. It is a living inventory (CBOM-style): add new primitives
here when they land, with their agility story.

## The short version

- **Nothing in production use is broken by quantum computing today, and no
  credible result says otherwise.** The largest integer factored on quantum
  hardware is still small (21 reliably; hybrid demos reach 48–90 bits with
  massive classical pre-processing). RSA-2048 needs on the order of a million
  physical qubits because of error correction; today's machines are ~10³
  physical qubits without the needed fault tolerance. ECC-256 estimates fell
  ~20× in Google's March 2026 analysis (<1,200 logical qubits, <500k physical)
  — a trajectory to plan against, not a present break.
- **The "AI cracked the standards" headlines of mid/late 2026 are real
  research results about non-production targets** (an undeployed NIST
  candidate, HAWK; 7 rounds of AES instead of 10–14; lattice attacks that
  only win at astronomically large parameters, orders of magnitude slower
  than the best classical attacks on deployed ML-KEM/ML-DSA) plus an
  embargoed set of unnamed weaknesses disclosed to governments on 2 Dec 2026
  that every primary source describes as "not an immediate and widespread
  threat" and explicitly not affecting the NIST PQC standards. No primary
  source claims RSA-2048, ECC, AES, or ML-KEM is practically broken.
- **Deadlines that bind planning** (final NIST IR 8547, Oct 2026; EU
  coordinated roadmap): quantum-vulnerable signature and key-establishment
  algorithms deprecated after 2030, disallowed after 2035. The work that
  matters now is inventory, crypto-agility, and hybrid TLS key establishment —
  not algorithm replacement in symmetric crypto.
- **Our exposure is small and mostly inherited**: at-rest encryption is
  AES-256-GCM under Argon2id-derived keys (quantum-safe for planning
  purposes), passkey/JWT *signatures* are classical but short-lived and
  IdP/authenticator-defined, and TLS is deployment-side. The one clock that
  does tick for a self-hoster: **Chrome stops trusting CA keys using ECDSA
  P-256 from 15 Mar 2027** (CA keys in the chain; leaf keys exempt) — check
  certificate chains and renewal profiles.

## Inventory

### Symmetric encryption & hashing (Grover-halved, 256-bit → ~128-bit class: safe)

| Primitive | Where | Purpose | Agility |
|---|---|---|---|
| AES-256-GCM | `packages/vault-service/src/crypto/aes.ts`, `envelope.ts` (v1: version+context AAD), `dek.ts`, `scope.ts` | Vault DEK wrapping, field/scope encryption, labels | Centralized in `crypto/`; envelope carries a version byte for format migration |
| XSalsa20-Poly1305 (`crypto_secretbox`) | `@fastify/secure-session` via sodium-native (session cookie, key from `SESSION_SECRET`/Argon2id pwhash at moderate limits) | Session cookie confidentiality/integrity | Library-defined; symmetric, no PQ migration applies |
| Argon2id 64 MiB / t=3 / p=1 | `crypto/kek.ts` (vault KEKs, fresh 16-byte salt, params per row), `auth/password.ts` (login hashes, PHC string) | Password→key derivation; login verification | Params stored per row; login hashes auto-upgrade on login; vault rows re-wrap only on passphrase change (tracked) |
| HKDF-SHA256 | `crypto/scope.ts`, `crypto/passkeyKek.ts`, `crypto/recoveryKek.ts`, device-key derivation | Scope keys from DEK, passkey-PRF and recovery KEKs | Centralized; info strings versioned (`:v1` suffix leaves room) |
| SHA-256 | Token hashing (email/invite/API tokens, session ids), audit ids | One-way storage of 256-bit random tokens | Hash choice is not load-bearing at 256-bit input entropy |
| HMAC-SHA256 | Recovery-code hashes (`h1:` prefix), device cookie MAC, blind indexes | Keyed hashing | `h1:`-style prefix = the agility seam; bump prefix on algorithm change |
| HMAC-SHA1 (truncated) | `auth/totp.ts` | TOTP per RFC 6238 — 6-digit codes are ~20 bits by design, defended by rate limits + replay guard, not hash strength | RFC-fixed; SHA-256 TOTP variants exist but authenticator support is the constraint |

Quantum note on Argon2id: a Grover oracle must implement the full
memory-hard filling per guess, so memory bandwidth bounds any speedup;
classical GPU cracking of weak passphrases remains the binding constraint
long before quantum. Password/passphrase entropy, not the KDF's quantum
margin, is the fight — hence the password policy work.

### Asymmetric / signatures (Shor-vulnerable class — plan, don't panic)

| Primitive | Where | Purpose | Agility / PQ path |
|---|---|---|---|
| WebAuthn (passkeys) | `@simplewebauthn/server` defaults via `crypto/webauthn.ts`: EdDSA, ES256, RS256 offered; registration + verification both take the library default list, which puts **ML-DSA-44 first when the runtime supports PQC algorithms** | Vault unlock + login passkeys; public keys stored as COSE (algorithm embedded) | Library-centralized. WebAuthn Level 3 (W3C Rec, Aug 2026) is algorithm-agnostic; COSE ML-DSA ids are RFC 9964. No certified authenticator emits ML-DSA yet (Dec 2026) — accept opportunistically when libraries/authenticators do, never require |
| OIDC ID tokens (JWT) | `openid-client` against each configured issuer's discovery/JWKS; `auth/logoutToken.ts` verifies back-channel logout tokens (RS256/ES256 only, JWKS from discovery) | External IdP login; logout tokens | Issuer-defined. JOSE ML-DSA is standardized (RFC 9964, `kty: AKP`) but major IdPs don't sign with it yet (authentik does, experimentally). Keep per-issuer algorithm acceptance library-driven; watch token-size blow-up (~3.3 KB sigs at ML-DSA-65) if adopted |
| HPKE base mode: DHKEM(X25519, HKDF-SHA256), HKDF-SHA256, AES-256-GCM | `packages/vault-service/src/crypto/seal.ts` via `@hpke/core` (WebCrypto); used by `modules/capture` | Sealed boxes: a device or a locked session seals to a vault scope's public key; only that scope, unlocked, opens. Key pairs derived per scope from the DEK (HKDF, `:seal:v1`), never stored | Version byte `0x01` in every box; a hybrid KEM (X25519 + ML-KEM, e.g. X-Wing) becomes `0x02` when HPKE libraries ship it. Exposure is short: a box lives until the next unlock, then it's re-encrypted under the scope's AES key and deleted |
| TLS | Not in this repo — deployment terminates (reverse proxy / platform). Demo binds loopback HTTP | Transport | Deployment setting: enable hybrid `X25519MLKEM768` (OpenSSL 3.5+, Node 24.5+/Go/Caddy current builds; Chrome ≥131 negotiates it). This is the one "turn it on now" item: it closes harvest-now-decrypt-later for in-transit secrets |

### Randomness

`crypto.randomBytes` / `crypto.getRandomValues` everywhere secrets are made
(DEKs, salts, tokens, recovery keys: 24 bytes; PRF salts: 32; TOTP secrets:
160-bit; HPKE ephemeral keys inside `@hpke/core`, from WebCrypto). `Math.random` appears only for non-secret identifiers (editor block
ids) and limiter prune sampling. No home-grown crypto anywhere in the repo.

### Standards & timelines (as of Dec 2026)

- **FIPS 203/204/205** (ML-KEM / ML-DSA / SLH-DSA) finalized 13 Aug 2024.
  Sizes: ML-KEM-768 ct 1,088 B; ML-DSA-65 sig 3,309 B (vs ~64 B ES256);
  SLH-DSA sigs 8–50 KB (backup scheme, firmware-grade).
- **HQC** selected Mar 2025 as backup KEM; draft/final expected ~2027 —
  selected, not deployable. **FN-DSA/Falcon (FIPS 206)** still unpublished.
- **NIST IR 8547 (final, Oct 2026):** quantum-vulnerable signatures and key
  establishment deprecated after 2030, disallowed after 2035. CNSA 2.0 (as
  updated): PQ required in new US national-security acquisitions from Jan
  2027, phased by 2030–31; EO 14412: federal PQ key establishment by
  2030-12-31, signatures by 2031-12-31.
- **EU coordinated roadmap:** national roadmaps by 2026-12-31; high-risk use
  cases migrated by 2030-12-31; all by 2035.
- **ENISA (7 Dec 2026):** risk-based; invest in crypto-agility,
  hybridisation, inventory/CBOM, roadmaps. No named break — the guidance is
  "prepare", explicitly not "panic".

### Harvest-now-decrypt-later (HNDL) analysis for this platform

HNDL needs recorded key-exchange traffic whose *plaintext must stay secret*
past a cryptographically relevant quantum computer, or long-lived signatures
(firmware/roots/archives). Applied here:

- **At-rest vault data: not exposed.** Ciphertext + wrapped DEKs at rest were
  never transmitted under RSA/ECC; the wrapping keys derive from passphrases
  and authenticator PRF outputs (symmetric problems).
- **In transit: the real item.** TLS sessions carry session cookies, tokens
  and passkey PRF outputs. If a deployment records traffic today and the
  plaintext must stay secret for a decade+, hybrid TLS (`X25519MLKEM768`) at
  the terminator is the fix — a deployment setting, not a code change.
- **Backups:** if backup/volume keys are wrapped or transmitted under RSA/ECC
  key exchange anywhere in the deployment, that wrapping is the HNDL surface;
  re-wrap hybrid when the tooling supports it.
- **Sealed boxes (capture):** the first stored data protected by classical key
  establishment (X25519). A recorded box could be opened by a future CRQC, but boxes
  only wait for the owner's next unlock (normally hours) before being re-encrypted
  symmetrically and deleted; backups taken in between are the exposure. Move to a
  hybrid KEM (version `0x02`) when a vetted HPKE implementation offers one.
- **Passkeys/JWT signatures:** public keys and short-lived assertions — no
  HNDL (nothing secret to harvest); forge-later only matters if classical
  signatures are still *accepted* at CRQC arrival, i.e. a 2030s
  re-enrollment/IdP-key-rollover exercise, gated by the 2030/2035 deadlines.

### Triggers to revisit this document

- FIPS 206 (FN-DSA) draft or final; HQC draft.
- A certified ML-DSA authenticator, or Apple/Google platform passkeys
  emitting ML-DSA; major-IdP GA ML-DSA/composite JWT signing.
- `@simplewebauthn/*` or `openid-client` major releases changing default
  algorithm lists (adopt deliberately, with tests — our wrappers currently
  inherit library defaults, which is the agility we want).
- Publication of the embargoed Dec-2026 weakness details (which algorithms —
  if classical sig/KEM are named, short-lived-token posture still holds but
  re-enrollment and IdP rollover timelines accelerate).
- Resource estimates dropping another order of magnitude (logical-qubit
  counts approaching ~10³ for ECDLP-256).
- 15 Mar 2027: Chrome P-256 CA distrust — deployment cert chains must not
  rely on P-256 CAs.

### What we deliberately do not do

- Roll our own ML-KEM/ML-DSA or hybrid combiners (side-channel bait —
  implementation attacks like KyberSlash are the live risk, not the math).
- Replace AES-256/SHA-2/HMAC/HKDF/Argon2id "for PQ" — no such migration
  exists in any timeline; it would only add risk.
- Require PQ passkeys or ML-DSA tokens before authenticators/IdPs emit them.
- Strip classical algorithms before hybrid/PQ interop is ubiquitous.
