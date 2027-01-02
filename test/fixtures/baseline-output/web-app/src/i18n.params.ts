import en from "./locales/en.json";

/** A locale the app ships — its tag, its own name, and its direction. */
export interface LocaleInfo {
  tag: string;
  name: string;
  dir: "ltr" | "rtl";
}

export const SOURCE_LOCALE = "en";

/** The shipped locales, source first. */
export const LOCALES: readonly LocaleInfo[] = [
  { tag: "en", name: "English", dir: "ltr" },
];

export const catalogs: Record<string, Record<string, string>> = {
  "en": en,
};

/** Lower-cased tag (or unique base-language alias) → the registered tag. */
export const tagIndex = new Map<string, string>([
  ["en", "en"],
]);

export const LOCALE_STORAGE_KEY = "acme.locale";
export const LOCALE_COOKIE = "acme_locale";
