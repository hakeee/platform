import { createVaultScope, deriveScopeKeys, generateDek } from "@hakeee/vault-service";
import { describe, expect, it, vi } from "vitest";
import { SEAL_CONTEXT } from "./contract.js";
import { createCaptureQueue, keyId } from "./offline.js";

function memory() {
  const data = new Map<string, string>();
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), data };
}
async function person() {
  const scope = createVaultScope("capture", deriveScopeKeys(generateDek(), "capture"));
  return { scope, key: Buffer.from(await scope.sealPublicKey()).toString("base64") };
}

describe("capture queue", () => {
  it("keeps only sealed entries on the device, opened by the person's scope", async () => {
    const storage = memory();
    const queue = createCaptureQueue({ storage });
    const { scope, key } = await person();
    const entry = await queue.add({ text: "an idea on the tram", kind: "idea" }, key);
    expect(storage.data.get("capture.queue")).not.toContain("tram");
    const opened = JSON.parse(await scope.unsealString(SEAL_CONTEXT, Buffer.from(entry.sealed, "base64")));
    expect(opened).toMatchObject({ text: "an idea on the tram", kind: "idea" });
    expect(Date.parse(opened.capturedAt)).toBe(entry.at);
    expect(entry.key).toBe(keyId(key));
  });

  it("sends one person's entries in batches and forgets them once accepted", async () => {
    const queue = createCaptureQueue({ storage: memory() });
    const a = await person();
    const b = await person();
    for (let i = 0; i < 55; i++) await queue.add({ text: `a${i}` }, a.key);
    await queue.add({ text: "b" }, b.key);
    expect([queue.waiting(), queue.waiting(a.key), queue.waiting(b.key)]).toEqual([56, 55, 1]);

    const send = vi.fn(async () => {});
    expect(await queue.flush(send, a.key)).toBe(55);
    expect(send.mock.calls.map((c) => (c as unknown as [unknown[]])[0].length)).toEqual([50, 5]);
    expect([queue.waiting(a.key), queue.waiting(b.key)]).toEqual([0, 1]);
  });

  it("keeps what failed to send, runs one flush at a time, and flushes again after an empty one", async () => {
    const queue = createCaptureQueue({ storage: memory() });
    const { key } = await person();
    expect(await queue.flush(async () => {}, key)).toBe(0);
    await queue.add({ text: "x" }, key);
    await expect(queue.flush(async () => Promise.reject(new Error("offline")), key)).rejects.toThrow(/offline/);
    expect(queue.waiting(key)).toBe(1);
    let release!: () => void;
    const send = vi.fn(() => new Promise<void>((r) => (release = r)));
    const first = queue.flush(send, key);
    const second = queue.flush(send, key);
    expect(second).toBe(first);
    await Promise.resolve();
    release();
    expect(await first).toBe(1);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("remembers the person's key for offline use, and tells listeners about changes", async () => {
    const queue = createCaptureQueue({ storage: memory(), name: "ebba" });
    const { key } = await person();
    expect(queue.knownKey()).toBeNull();
    queue.rememberKey(key);
    expect(queue.knownKey()).toBe(key);
    const heard = vi.fn();
    const stop = queue.subscribe(heard);
    await queue.add({ text: "x" }, key);
    stop();
    await queue.add({ text: "y" }, key);
    expect(heard).toHaveBeenCalledTimes(1);
  });
});
