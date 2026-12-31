import { escapeTsIdent } from "../../util/naming.js";

/** The names a repository's read binds or imports itself, on either adapter. */
const READ_LOCALS: ReadonlySet<string> = new Set([
  "em",
  "loaded",
  "root",
  "rootRows",
  "row",
  "rows",
  "schema",
  "tx",
]);

/** The local that holds what the member `name` stores (a part, a list of them or of values
 *  or ids), and the stem of the locals it is loaded through (`<stem>Rows`,
 *  `<stem>ByParent`).  It is the member's name; one the read binds itself is reserved, and
 *  the spelling pass numbers it (`rows2`, `src/generator/_symbols/ts-locals.ts`).  A word
 *  TypeScript reserves is escaped as a parameter is (`case_`). */
export const storedLocal = (name: string): string =>
  READ_LOCALS.has(name) ? `__${name}__0` : escapeTsIdent(name);
