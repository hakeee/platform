/** Top-level request fields that identify records (never text, never secrets). */
const ID_FIELD = /^(id|[a-z][A-Za-z]*Id)$/;

/** Fields worth keeping besides ids, by action prefix: which roles, which policy. Apps add their own. */
export const DEFAULT_NAMED_FIELDS: Readonly<Record<string, readonly string[]>> = {
  "iam:": ["roles", "name", "policies"],
};

/**
 * What of an operation's input goes into the trail: numeric ids (`id=5
 * userId=3`) plus the named fields for that action (by prefix). Passwords,
 * notes, names and the like never do.
 */
export function describeInput(action: string, input: unknown, namedFields: Readonly<Record<string, readonly string[]>> = DEFAULT_NAMED_FIELDS): string | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const named = Object.entries(namedFields).flatMap(([prefix, fields]) => (action.startsWith(prefix) ? fields : []));
  const parts: string[] = [];
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (ID_FIELD.test(key) && (typeof value === "number" || value === null || value === "all")) parts.push(`${key}=${value}`);
    else if (named.includes(key) && value !== undefined) parts.push(`${key}=${JSON.stringify(value)}`);
  }
  return parts.length ? parts.join(" ") : null;
}
