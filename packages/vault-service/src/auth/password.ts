import { hash, verify } from "@node-rs/argon2";

/**
 * Login password hashing - a different call shape from ../crypto/kek.ts
 * on purpose. kek.ts derives a *key* from a password (hashRaw, caller
 * manages salt/params alongside the ciphertext it unlocks). Logging in
 * only needs a yes/no answer, so the self-describing string form (salt +
 * params embedded in the hash itself) is the simpler fit - no shared
 * storage row to manage.
 */
/**
 * The parameters new login hashes are made with (and old ones upgraded to at
 * login): in step with the vault KDF defaults in ../crypto/kek.ts — 64 MiB,
 * 3 passes, one lane. Explicit (not the library default) so `needsRehash` has
 * a target to compare against when these are raised one day.
 */
export const PASSWORD_HASH_PARAMS = { memoryCost: 65_536, timeCost: 3, parallelism: 1 } as const;

export async function hashPassword(password: string): Promise<string> {
  return hash(password, { ...PASSWORD_HASH_PARAMS });
}

/** The parameters embedded in a PHC hash string, or undefined when it isn't one. */
function phcParams(passwordHash: string): { algorithm: string; memory: number; time: number; parallelism: number } | undefined {
  const match = /^\$(argon2id|argon2i|argon2d)\$v=\d+\$m=(\d+),t=(\d+),p=(\d+)\$/.exec(passwordHash);
  if (!match) return undefined;
  return { algorithm: match[1]!, memory: Number(match[2]), time: Number(match[3]), parallelism: Number(match[4]) };
}

export async function verifyPasswordHash(passwordHash: string, password: string): Promise<boolean> {
  // A tampered row must not be able to demand unbounded memory per login attempt.
  const params = phcParams(passwordHash);
  if (params && (params.memory > 262_144 || params.time > 10 || params.parallelism > 4)) return false;
  return verify(passwordHash, password);
}

/**
 * Whether a stored hash was made below today's parameters (or with a different
 * algorithm) and should be replaced at the next successful login. The PHC string
 * embeds its parameters (`$argon2id$v=19$m=…,t=…,p=…$…`); anything unparsable
 * is left alone — verifying it already worked, rehashing blindly could break it.
 */
export function needsRehash(passwordHash: string): boolean {
  const params = phcParams(passwordHash);
  if (!params) return false;
  if (params.algorithm !== "argon2id") return true;
  return (
    params.memory < PASSWORD_HASH_PARAMS.memoryCost || params.time < PASSWORD_HASH_PARAMS.timeCost || params.parallelism < PASSWORD_HASH_PARAMS.parallelism
  );
}
