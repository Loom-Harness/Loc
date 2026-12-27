// ---------------------------------------------------------------------------
// The importable symbols of the TypeScript frontends (React, Vue, Svelte), as
// `ref()` markers.  Interpolate one — `${S.moneySchema}.nullish()` — and
// `finalizeFrontendModule` spells it and derives its import.  A project module
// is named from the project root (`~/src/lib/schemas`), the same in all three;
// the finalizer makes the specifier relative to the importing file.
// ---------------------------------------------------------------------------

import { ref } from "../_imports/symbol.js";
import { finalizeTsModule, tsImportSlot, tsNamed } from "../_imports/ts.js";

const LIB_SCHEMAS = "~/src/lib/schemas";
const FORM_TEXT = "~/src/lib/form-text";

const named = <N extends string>(module: string, names: readonly N[]): Record<N, string> =>
  Object.fromEntries(names.map((n) => [n, ref(tsNamed(module, n))])) as Record<N, string>;

const MONEY_TEXT = ["moneyText", "moneyTextOpt"] as const;
const FORM_NUMBER = ["formNumber", "formNumberOpt", "formNumberList"] as const;

/** The schemas and schema builders the wire modules share. */
export const S = {
  ...named(LIB_SCHEMAS, ["moneySchema", "provLineageSchema", ...MONEY_TEXT]),
  ...named(FORM_TEXT, FORM_NUMBER),
};

/** The import lines of the parsed-text builders, placed after zod's. */
export const formTextSlots = (): string[] => [
  tsImportSlot(FORM_TEXT, { order: FORM_NUMBER }),
  tsImportSlot(LIB_SCHEMAS, { order: MONEY_TEXT, exclusive: true }),
];

/** The import line of one shared read schema, placed after the api client's. */
export const schemaSlot = (name: "moneySchema" | "provLineageSchema"): string =>
  tsImportSlot(LIB_SCHEMAS, { order: [name], exclusive: true });

/** `finalizeTsModule` for a frontend source file at `path`, whose imports stay
 *  on one line. */
export const finalizeFrontendModule = (text: string, path: string): string =>
  finalizeTsModule(text, { path, oneLineImports: true });
