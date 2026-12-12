/**
 * Copies a secret to the clipboard, then — best-effort, half a minute later —
 * clears it again, but only if it's still what's on the clipboard (the user
 * may have copied something else since; clobbering that would be hostile).
 * `readText` may be denied depending on permissions; then nothing happens.
 */
export async function copySecretThenClear(secret: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(secret);
  } catch {
    return false;
  }
  setTimeout(async () => {
    try {
      if ((await navigator.clipboard.readText()) === secret) await navigator.clipboard.writeText("");
    } catch {
      // No read permission (common): the copy simply ages out with the clipboard.
    }
  }, 30_000);
  return true;
}
