import { getLocale } from "../i18n";

export const HAS_AUTH_UI: boolean = false;
export const localeHeader: (() => string) | undefined = getLocale;
