/** `{name}` → value; unknown placeholders stay as typed, so a typo shows instead of vanishing. Blank lines from empty values collapse. */
export function render(text: string, vars: Readonly<Record<string, string>>): string {
  return text
    .replace(/\{(\w+)\}/g, (whole, key: string) => (Object.hasOwn(vars, key) ? vars[key]! : whole))
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export const HIDDEN = "[hidden]";

/**
 * An email from its template. Secret values (an invite link) go into the text
 * only: the subject gets `[hidden]` in their place, since the subject is stored
 * and shown as it is. `secrets` lists what to mask when showing the text and to
 * wipe once it's sent.
 */
export function renderMessage(template: { subject: string; body: string }, vars: Readonly<Record<string, string>>, secretVars: readonly string[] = []) {
  const secrets = secretVars.map((name) => vars[name]).filter((v): v is string => !!v);
  const subjectVars = { ...vars, ...Object.fromEntries(secretVars.map((name) => [name, HIDDEN])) };
  return { subject: render(template.subject, subjectVars).replace(/\s+/g, " "), text: render(template.body, vars), secrets };
}

export const maskSecrets = (text: string, secrets: readonly string[]) => secrets.reduce((t, secret) => t.split(secret).join(HIDDEN), text);

/** Why a template can't be saved: a secret placeholder in the subject, which everyone on the email page sees. */
export function templateProblem(subject: string, secretPlaceholders: readonly string[] = []): string | undefined {
  const found = secretPlaceholders.filter((name) => subject.includes(`{${name}}`));
  return found.length
    ? `${found.map((n) => `{${n}}`).join(", ")} can only go in the text, not the subject: everyone on the email page sees the subject`
    : undefined;
}
