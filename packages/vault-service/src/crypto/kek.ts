import { randomBytes } from "node:crypto";
import { Algorithm, hashRaw } from "@node-rs/argon2";

export interface KdfParams {
  memoryCost: number;
  timeCost: number;
  parallelism: number;
  outputLen: number;
}

/**
 * A reasonable starting point, not a universal recommendation - tune for
 * your deployment box so an unlock feels "noticeably a second," not
 * instant and not annoying. `params` is stored alongside the salt in
 * vault_unlock_method.kdf_params so each row stays decodable even if the
 * defaults below change later.
 */
export const DEFAULT_PASSWORD_KDF_PARAMS: KdfParams = {
  memoryCost: 65536, // KiB = 64 MB
  timeCost: 3,
  parallelism: 1,
  outputLen: 32, // 256-bit KEK, matches AES-256
};

export function generateSalt(): Buffer {
  return randomBytes(16);
}

/**
 * Bounds for KDF parameters read back from a stored row: generous headroom
 * over the defaults (64 MiB / t=3 / p=1), but a tampered row must not be able
 * to demand gigabytes per unlock attempt. Out-of-bounds throws, which the
 * unlock path surfaces as a failed unlock.
 */
export function assertKdfParamsWithinBounds(params: KdfParams, saltLength: number): void {
  const { memoryCost, timeCost, parallelism, outputLen } = params;
  if (
    !Number.isInteger(memoryCost) ||
    memoryCost < 1024 ||
    memoryCost > 262_144 ||
    !Number.isInteger(timeCost) ||
    timeCost < 1 ||
    timeCost > 10 ||
    !Number.isInteger(parallelism) ||
    parallelism < 1 ||
    parallelism > 4 ||
    outputLen !== 32 ||
    saltLength < 8 ||
    saltLength > 64
  ) {
    throw new Error("stored KDF parameters are out of bounds");
  }
}

/** Derives a Key Encryption Key from a password via Argon2id. */
export async function derivePasswordKek(password: string, salt: Buffer, params: KdfParams = DEFAULT_PASSWORD_KDF_PARAMS): Promise<Buffer> {
  assertKdfParamsWithinBounds(params, salt.length);
  return hashRaw(password, {
    salt,
    memoryCost: params.memoryCost,
    timeCost: params.timeCost,
    parallelism: params.parallelism,
    outputLen: params.outputLen,
    algorithm: Algorithm.Argon2id,
  });
}
