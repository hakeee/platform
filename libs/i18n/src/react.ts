import { createContext, createElement, useContext, useMemo, type ReactNode } from "react";
import { createTranslator, type Catalog, type Messages, type Translate } from "./index.js";

const LanguageContext = createContext<{ language: string; fallbacks: readonly string[] }>({ language: "en", fallbacks: [] });

/** The current UI language for everything below; catalogs are per module, see `useT`. */
export function LanguageProvider({ language, fallbacks = [], children }: { language: string; fallbacks?: readonly string[]; children?: ReactNode }) {
  const value = useMemo(() => ({ language, fallbacks }), [language, fallbacks]);
  return createElement(LanguageContext.Provider, { value }, children);
}

export const useLanguage = () => useContext(LanguageContext).language;

/** A translator for `catalog` in the current language. Each module brings its own catalog. */
export function useT<M extends Messages, L extends string>(catalog: Catalog<M, L>): Translate<M> {
  const { language, fallbacks } = useContext(LanguageContext);
  return useMemo(() => createTranslator(catalog, language, fallbacks), [catalog, language, fallbacks]);
}
