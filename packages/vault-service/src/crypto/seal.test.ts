import { describe, expect, it } from "vitest";
import { generateDek } from "./dek.js";
import { createVaultScope, deriveScopeKeys } from "./scope.js";
import { SealedFormatError, seal } from "./seal.js";

const scopeFor = (dek: Buffer, name: string, revoked = () => false) => createVaultScope(name, deriveScopeKeys(dek, name), revoked);

describe("sealed boxes", () => {
  it("seal with only the public key; only the scope opens", async () => {
    const dek = generateDek();
    const capture = scopeFor(dek, "capture");
    const box = await seal(await capture.sealPublicKey(), "capture.entry", "an idea on the bus");
    expect(box[0]).toBe(0x01);
    expect(box.length).toBe(1 + 32 + "an idea on the bus".length + 16);
    expect(await capture.unsealString("capture.entry", box)).toBe("an idea on the bus");
    expect(
      (await capture.unseal("capture.entry", await seal(await capture.sealPublicKey(), "capture.entry", Uint8Array.of(1, 2)))).equals(Buffer.of(1, 2)),
    ).toBe(true);
  });

  it("each seal is fresh: the same text seals differently", async () => {
    const capture = scopeFor(generateDek(), "capture");
    const key = await capture.sealPublicKey();
    expect(Buffer.from(await seal(key, "c", "same")).equals(Buffer.from(await seal(key, "c", "same")))).toBe(false);
  });

  it("is refused by another scope, another vault, another context, or after tampering", async () => {
    const dek = generateDek();
    const capture = scopeFor(dek, "capture");
    const box = await seal(await capture.sealPublicKey(), "capture.entry", "private");
    await expect(scopeFor(dek, "notes").unseal("capture.entry", box)).rejects.toThrow();
    await expect(scopeFor(generateDek(), "capture").unseal("capture.entry", box)).rejects.toThrow();
    await expect(capture.unseal("capture.other", box)).rejects.toThrow();
    for (const at of [1, 40, box.length - 1]) {
      const bad = Uint8Array.from(box);
      bad[at]! ^= 1;
      await expect(capture.unseal("capture.entry", bad)).rejects.toThrow();
    }
    const otherVersion = Uint8Array.from(box);
    otherVersion[0] = 0x02;
    await expect(capture.unseal("capture.entry", otherVersion)).rejects.toThrow(SealedFormatError);
    await expect(capture.unseal("capture.entry", box.slice(0, 40))).rejects.toThrow(SealedFormatError);
    await expect(capture.unseal("", box)).rejects.toThrow();
    await expect(seal(Uint8Array.of(1, 2, 3), "c", "x")).rejects.toThrow(SealedFormatError);
  });

  it("keeps one public key per scope for the vault's life, derived and never stored", async () => {
    const dek = generateDek();
    const a = await scopeFor(dek, "capture").sealPublicKey();
    expect(Buffer.from(await scopeFor(Buffer.from(dek), "capture").sealPublicKey())).toEqual(Buffer.from(a));
    expect(Buffer.from(await scopeFor(dek, "notes").sealPublicKey())).not.toEqual(Buffer.from(a));
    // Pinned: changing the derivation would strand every value sealed so far.
    expect(Buffer.from(await scopeFor(Buffer.alloc(32, 1), "capture").sealPublicKey()).toString("hex")).toBe(
      "b6d0b006bafd746f40da2b749fba342279eb008e3210044ae1ecfc56c21acf4b",
    );
  });

  it("refuses once the vault locks, and says so for keys without a seed", async () => {
    let revoked = false;
    const capture = scopeFor(generateDek(), "capture", () => revoked);
    const box = await seal(await capture.sealPublicKey(), "c", "x");
    revoked = true;
    await expect(capture.unseal("c", box)).rejects.toThrow(/locked/);
    await expect(capture.sealPublicKey()).rejects.toThrow(/locked/);
    const { encryptionKey, indexKey } = deriveScopeKeys(generateDek(), "old");
    await expect(createVaultScope("old", { encryptionKey, indexKey }).sealPublicKey()).rejects.toThrow(/no sealing key/);
  });
});
