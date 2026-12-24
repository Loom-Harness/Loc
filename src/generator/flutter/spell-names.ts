// ---------------------------------------------------------------------------
// The names of a finished Flutter project.
//
// The generated Dart shares one namespace with the model: `lib/models.dart`
// declares a class per aggregate and value object, and a model may well
// declare a `Money`.  The emitters therefore write each name of the app's own
// runtime under a reserved prefix (`__Money`, `__httpClient`,
// `__orders__1Provider`), and this pass gives it its plain word, or a longer
// one where any file of the project already uses that word.  A local
// (`__orders__1`) is settled where it stands, by `spellBlockLocals`.
// ---------------------------------------------------------------------------

import { rewrite } from "../../util/emission-sink.js";
import { lowerFirst, plural, upperFirst } from "../../util/naming.js";
import { namesUsed, spellBlockLocals } from "../_symbols/block-locals.js";

/** The runtime names every file of a project may share. */
const RUNTIME_NAMES = [
  "AppChart",
  "AppChartPoint",
  "AppModalHost",
  "AppNavDrawer",
  "AppPage",
  "AppRealtime",
  "Money",
  "QueryView",
  "ServerEvent",
  "StorePersist",
  "UrlStoreSync",
  "apiClient",
  "bearerToken",
  "eventSource",
  "httpClient",
  "realtimeEvents",
  "refLabelProvider",
  "setBearerToken",
  "valueEquals",
] as const;

const RUNTIME_NAME = new RegExp(`(?<!\\w)__(${RUNTIME_NAMES.join("|")})(?!\\w)`, "g");
const READ_PROVIDER = /(?<!\w)__([a-z]\w*?)__\d+Provider(?!\w)/g;

/** The local a page binds a read to, and the stem of the read's provider: the
 *  rows (`Order` + `all` → `orders`), the record (`byId` → `order`), else the
 *  read's own name (`orderHistory`). */
export function readLocal(aggregate: string, operation: string): string {
  // An aggregate whose plural is its own name keeps the read's own name for its
  // rows, so `order` is always one record.
  const rows = plural(aggregate);
  if (operation === "all" && rows !== aggregate) return `__${lowerFirst(rows)}__1`;
  if (operation === "byId") return `__${lowerFirst(aggregate)}__0`;
  return `${lowerFirst(aggregate)}${upperFirst(operation)}`;
}

/** The first of `name` and its longer spellings that is free. */
function free(name: string, taken: ReadonlySet<string>): string {
  const long = /^app/i.test(name)
    ? name
    : /^[A-Z]/.test(name)
      ? `App${name}`
      : `app${upperFirst(name)}`;
  if (!taken.has(name)) return name;
  let n = 2;
  let next = long === name ? `${long}${n++}` : long;
  while (taken.has(next)) next = `${long}${n++}`;
  return next;
}

/** The option rows of a reference field are records, not ids: `productId`'s
 *  are `_productOptions`, unless the form has a field `product` of its own. */
function spellOptionRows(forms: string): string {
  return forms
    .split(/(?<=\n)(?=class )/)
    .map((cls) =>
      cls.replace(/\b_(load)?([A-Za-z]\w*?)Id(Options)(?!\w)/g, (name, load, stem, tail) => {
        const field = lowerFirst(stem);
        const clash = new RegExp(`\\b_(?:${field}|load${upperFirst(field)})Options\\b`).test(cls);
        return clash ? name : `_${load ?? ""}${stem}${tail}`;
      }),
    )
    .join("");
}

/** Give every reserved name of the project's Dart its word, in place. */
export function spellProjectNames(out: Map<string, string>): void {
  const dart = [...out].filter(([path]) => path.endsWith(".dart"));
  const taken = new Set<string>();
  for (const [, src] of dart) for (const name of namesUsed(src, "dart")) taken.add(name);
  const words = new Map<string, string>();
  const spell = (name: string, word: string): string => {
    let next = words.get(name);
    if (next === undefined) {
      next = free(word, taken);
      taken.add(next);
      words.set(name, next);
    }
    return next;
  };
  for (const [path, src] of dart) {
    const shared = src
      .replace(RUNTIME_NAME, (name, word: string) => spell(name, word))
      .replace(READ_PROVIDER, (name, word: string) => spell(name, `${word}Provider`));
    const next = spellBlockLocals(
      path === "lib/forms.dart" ? spellOptionRows(shared) : shared,
      "dart",
    );
    if (next !== src) rewrite(out, path, next);
  }
}
