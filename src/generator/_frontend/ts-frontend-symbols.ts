// ---------------------------------------------------------------------------
// The importable symbols of the TypeScript frontends (React, Vue, Svelte), as
// `ref()` markers.  Interpolate one — `${S.moneySchema}.nullish()` — and
// `finalizeFrontendModule` spells it and derives its import.  A project module
// is named from the project root (`~/src/lib/schemas`), the same in all three;
// the finalizer makes the specifier relative to the importing file.
// ---------------------------------------------------------------------------

import { ref } from "../_imports/symbol.js";
import { finalizeTsModule, refType, tsImportSlot, tsNamed } from "../_imports/ts.js";
import { LONG_SCHEMAS } from "./long-module.js";

const LIB_SCHEMAS = "~/src/lib/schemas";
const FORM_TEXT = "~/src/lib/form-text";
const LONG = "~/src/lib/long";
const WRITE = "~/src/lib/write";
/** A module beside the api modules, whose folder `apiFolder` decides. */
const CLIENT = "~@api/client";

/** The folder of the api modules: SvelteKit keeps them under `src/lib`. */
const apiFolder = (path: string | undefined): string =>
  path?.startsWith("src/lib/api/") ? "~/src/lib/api/" : "~/src/api/";

const named = <N extends string>(module: string, names: readonly N[]): Record<N, string> =>
  Object.fromEntries(names.map((n) => [n, ref(tsNamed(module, n))])) as Record<N, string>;

const MONEY_TEXT = ["moneyText", "moneyTextOpt"] as const;
const FORM_NUMBER = ["formNumber", "formNumberOpt", "formNumberList"] as const;

/** What the wire modules share: schemas and their builders, the api client, the
 *  hook of a write that goes out through a draft. */
export const S = {
  ...named(LIB_SCHEMAS, [
    "moneySchema",
    "provLineageSchema",
    ...MONEY_TEXT,
    "exactText",
    "exactTextOpt",
    "exactValue",
    "sentDecimal",
  ]),
  ...named(FORM_TEXT, FORM_NUMBER),
  ...named(LONG, LONG_SCHEMAS),
  ...named(WRITE, ["useWrite"]),
  ...named(CLIENT, ["api", "ifMatch", "pathSegment"]),
};

export const VUE = {
  ...named("vue", ["computed", "toValue"]),
  MaybeRefOrGetter: refType(tsNamed("vue", "MaybeRefOrGetter")),
};

/** TanStack Query's hooks, from the package the framework uses. */
export const queryHooks = (queryPackage: string) =>
  named(queryPackage, ["useQuery", "useMutation", "useQueryClient"]);

/** The React translation function. */
export const T = ref(tsNamed("~/src/i18n", "t"));

/** What React's sign-in guard takes from the app. */
export const GATE = {
  ...named(CLIENT, ["onSessionEnd", "pageUser"]),
  ...named("~/src/lib/read-failure", ["ReadFailure", "isServerFailure"]),
  ...named("~/src/lib/tenant", ["keepTenantFor"]),
  ...named("~/src/auth/own-stores", ["openOwnStores", "openVisitorStores"]),
};
export const gateSlots = (): string =>
  [
    tsImportSlot("~/src/i18n"),
    tsImportSlot("~/src/lib/read-failure", { order: ["ReadFailure"] }),
    tsImportSlot("~/src/lib/tenant"),
    tsImportSlot("~/src/auth/own-stores"),
  ].join("\n");

export const clientSlot = (): string => tsImportSlot(CLIENT);
export const writeSlot = (): string => tsImportSlot(WRITE);

/** The import lines of the parsed-text builders, placed after zod's. */
export const formTextSlots = (): string[] => [
  tsImportSlot(FORM_TEXT, { order: FORM_NUMBER }),
  tsImportSlot(LIB_SCHEMAS, { order: MONEY_TEXT, exclusive: true }),
  tsImportSlot(LONG, { order: LONG_SCHEMAS }),
];

/** The import line of one shared read schema, placed after the api client's. */
export const schemaSlot = (name: "moneySchema" | "provLineageSchema"): string =>
  tsImportSlot(LIB_SCHEMAS, { order: [name], exclusive: true });

/** `finalizeTsModule` for a frontend source file at `path`, whose imports stay
 *  on one line. */
export const finalizeFrontendModule = (text: string, path: string): string =>
  finalizeTsModule(text, {
    path,
    oneLineImports: true,
    resolve: (module, from) => module.replace("~@api/", apiFolder(from)),
  });
