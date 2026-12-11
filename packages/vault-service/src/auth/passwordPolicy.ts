import { MIN_SECRET_LENGTH } from "../attemptLimiter.js";

/**
 * Password/passphrase policy: a configurable minimum length plus a breached-password
 * check. The default checker is the built-in top list below (the passwords that
 * appear in every breach corpus); an app may supply its own `breached` checker
 * (e.g. a HaveIBeenPwned k-anonymity lookup) — it runs *in addition* to the list,
 * so supplying one never weakens the default. Existing shorter passwords keep
 * working to log in; the policy applies whenever a password is set.
 */
export interface PasswordPolicy {
  /** Minimum length. Default `MIN_SECRET_LENGTH` (8). */
  minLength?: number;
  /** True when the password is known-breached/common and must be refused. */
  breached?: (password: string) => boolean | Promise<boolean>;
}

export const resolvedMinLength = (policy?: PasswordPolicy): number => policy?.minLength ?? MIN_SECRET_LENGTH;

/** The built-in top list (lowercase). Exact matches only — passphrases with spaces don't collide. */
const COMMON_PASSWORDS = new Set(
  [
    "password",
    "password1",
    "password123",
    "123456",
    "123456789",
    "12345678",
    "12345",
    "1234567",
    "123123",
    "111111",
    "1234567890",
    "qwerty",
    "qwerty123",
    "abc123",
    "letmein",
    "admin",
    "welcome",
    "monkey",
    "dragon",
    "football",
    "iloveyou",
    "sunshine",
    "master",
    "shadow",
    "superman",
    "michael",
    "ninja",
    "mustang",
    "password1!",
    "qwertyuiop",
    "1q2w3e4r",
    "1qaz2wsx",
    "zxcvbnm",
    "asdfgh",
    "asdf1234",
    "killer",
    "hunter",
    "charlie",
    "aa123456",
    "donald",
    "freedom",
    "whatever",
    "qazwsx",
    "trustno1",
    "starwars",
    "football1",
    "shadow1",
    "miller",
    "jennifer",
    "jordan",
    "michelle",
    "tigger",
    "purple",
    "cheese",
    "computer",
    "samsung",
    "chocolate",
    "hockey",
    "killer1",
    "george",
    "scooter",
    "06111996",
    "secret",
    "123qwe",
    "qwe123",
    "superman1",
    "batman",
    "login",
    "passw0rd",
    "p@ssw0rd",
    "changeme",
    "default",
    "root",
    "toor",
    "user",
    "guest",
    "test",
    "test1234",
    "demo",
    "example",
    "placeholder",
    "iloveyou1",
    "princess",
    "solo",
    "starwars1",
    "freedom1",
    "hello",
    "welcome1",
    "admin123",
    "letmein1",
    "123321",
    "7777777",
    "654321",
    "666666",
    "888888",
    "11111111",
    "000000",
    "121212",
    "112233",
    "querty",
    "azerty",
    "azertyuiop",
    "qwerty1",
    "qwertyui",
    "abcd1234",
    "pokemon",
    "naruto",
    "lol123",
    "password2024",
    "password2025",
    "heslo",
    "heslo123",
    "mama",
    "tata",
    "laska",
    "marian",
    "novak123",
    "jelen123",
    "kopretina",
    "pejsek",
    "ko123456",
  ].map((p) => p.toLowerCase()),
);

export function isCommonPassword(password: string): boolean {
  return COMMON_PASSWORDS.has(password.toLowerCase());
}

/**
 * Why this password is refused, or undefined when it passes: too short, or
 * breached/common. `what` names the secret in the message ("password"/"passphrase").
 */
export async function passwordPolicyProblem(password: string, policy: PasswordPolicy | undefined, what: string): Promise<string | undefined> {
  const minLength = resolvedMinLength(policy);
  if (password.length < minLength) return `choose a ${what} of at least ${minLength} characters`;
  if (isCommonPassword(password)) return `that ${what} is too commonly used — choose a less obvious one`;
  if (policy?.breached && (await policy.breached(password))) return `that ${what} appears in known data breaches — choose a different one`;
  return undefined;
}
