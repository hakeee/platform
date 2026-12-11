/**
 * The profile web part: `LanguagePicker` for a settings page, and `ProfileLanguage` for the app: put it
 * inside the `ModuleHostProvider` and the app's `LanguageProvider` follows the person's language, from any
 * device, live when they change it elsewhere. Keep the last one on the device too (localStorage), so the
 * first screen is already in it.
 *
 * ```tsx
 * <ProfileLanguage onLanguage={(l) => { localStorage.setItem("language", l); setLanguage(l); }} />
 * ```
 */
import { languages as languageInfo } from "@hakeee/i18n";
import { useLanguage } from "@hakeee/i18n/react";
import { webModule } from "@hakeee/module-host/web";
import { useEffect, useId } from "react";
import { profileContract, type LanguagePickerProps } from "./contract.js";
import { profileStrings } from "./strings.js";

export { profileStrings } from "./strings.js";

const mod = webModule({ contract: profileContract, strings: profileStrings });

export function LanguagePicker({ label, onChange }: LanguagePickerProps) {
  const t = mod.useT();
  const id = useId();
  const current = useLanguage();
  const api = mod.useModule(profileContract);
  const profile = api.queries.mine.useQuery({});
  const save = api.commands.save.useMutation();
  const available = profile.data?.languages ?? [];
  const value = profile.data?.language ?? (available.includes(current) ? current : (available[0] ?? current));
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="text-sm font-medium">
        {label ?? t("language")}
      </label>
      <select
        id={id}
        className="block h-9 w-48 rounded-md border border-input bg-background px-2 text-sm"
        value={value}
        disabled={!profile.data || save.isPending}
        onChange={(e) => {
          const language = e.target.value;
          save.mutate({ language }, { onSuccess: () => onChange?.(language) });
        }}
      >
        {languageInfo(available).map((l) => (
          <option key={l.code} value={l.code}>
            {l.name}
          </option>
        ))}
      </select>
      {save.isError && (
        <p role="alert" className="text-sm text-destructive">
          {t("failed")}
        </p>
      )}
    </div>
  );
}

/** Calls `onLanguage` when the caller's chosen language isn't the one the app shows. Renders nothing. */
export function ProfileLanguage({ onLanguage }: { onLanguage: (language: string) => void }) {
  const current = useLanguage();
  const chosen = mod.useModule(profileContract).queries.mine.useQuery({}).data?.language;
  useEffect(() => {
    if (chosen && chosen !== current) onLanguage(chosen);
    // Only when the choice changes: the app may show another language until then.
  }, [chosen]);
  return null;
}

/** The profile web module: `LanguagePicker`. */
export const profileWeb = mod.define({ components: { LanguagePicker } });
export default profileWeb;
