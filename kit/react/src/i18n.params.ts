// Stand-in for the generated `src/i18n.params.ts` (the kit's typecheck and
// tests compile against it; generation emits the app's locales and catalogs).
export interface LocaleInfo {
  tag: string;
  name: string;
  dir: "ltr" | "rtl";
}

export const SOURCE_LOCALE = "en";
export const LOCALES: readonly LocaleInfo[] = [{ tag: "en", name: "English", dir: "ltr" }];
export const catalogs: Record<string, Record<string, string>> = { en: {} };
export const tagIndex = new Map<string, string>([["en", "en"]]);
export const LOCALE_STORAGE_KEY = "demo.locale";
export const LOCALE_COOKIE = "demo_locale";
