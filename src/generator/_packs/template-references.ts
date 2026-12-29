// The imported names of a built-in live pack's templates, as references.
//
// Such a pack declares every name a template writes under the template's own key
// in `pack.json`'s `imports`.  When the pack is loaded, each declared name in the
// template's STATIC text becomes a reference, so the page that renders the
// template imports exactly what it wrote.  Text a model brings arrives through a
// mustache and is never searched.

import Handlebars from "handlebars";
import { ref } from "../_imports/symbol.js";
import { tsClause, tsImportLine, tsImportSlot } from "../_imports/ts.js";
import type { ImportSpec } from "./loader.js";

/** A module as an emitter names it from one hop under `src/` (`../api/order`),
 *  named from the project root. */
export const rootModule = (from: string): string =>
  from.startsWith("../") ? `~/src/${from.slice(3)}` : from;

/** The reference an import clause (`Card`, `toast as sonnerToast`) of `from`
 *  stands for. */
export const clauseRef = (from: string, clause: string): string =>
  ref(tsClause(rootModule(from), clause));

/** The name an import clause binds in the file. */
export const clauseLocal = (clause: string): string =>
  clause.replace(/^type /, "").replace(/^.* as /, "");

/** The templates that hold references: the ones a page, a component or the app
 *  shell is assembled from, and the shell and the entry themselves. */
export const holdsReferences = (name: string): boolean =>
  /^(primitive|field-input|form)-/.test(name) || /^(realtime-toast|app-shell|main)$/.test(name);

const HEADER_OPEN = "\uE006";
const HEADER_CLOSE = "\uE007";
const HEADER_LINE = new RegExp(`^${HEADER_OPEN}(.*)${HEADER_CLOSE}\n`, "gm");

/** The line of a whole-file template that imports from `from`: `pack.json` lists
 *  the names, and the ones the file writes are imported.  Where the templates hold
 *  references this is the finalizer's slot; elsewhere `writeHeader` fills it. */
export function headerLine(
  template: string,
  specs: readonly ImportSpec[],
  from: string,
  references: boolean,
): string {
  const spec = specs.find((s) => s.from === from);
  if (spec === undefined)
    throw new Error(`design pack: imports["${template}"] in pack.json names no "${from}"`);
  if (!references) return `${HEADER_OPEN}${JSON.stringify(spec)}${HEADER_CLOSE}`;
  return tsImportSlot(rootModule(from), {
    order: spec.named.map((clause) => tsClause(from, clause).name!),
    exclusive: true,
    withDefault: true,
  });
}

/** `text` with the header lines of a pack that spells plain names: each with the
 *  names the file says. */
export function writeHeader(text: string): string {
  if (!text.includes(HEADER_OPEN)) return text;
  const said = new Set(text.replace(HEADER_LINE, "").match(/[\w$]+/g));
  return text.replace(HEADER_LINE, (_line, json: string) => {
    const { from, named } = JSON.parse(json) as ImportSpec;
    const names = named.filter((clause) => said.has(clauseLocal(clause)));
    // The shell and the entry stand in `src/`, one above the folders a page's modules are named from.
    return names.length === 0 ? "" : `${tsImportLine(from.replace(/^\.\.\//, "./"), names)}\n`;
  });
}

/** `source` parsed, its static text naming what `specs` declares by reference. */
export function referencedTemplate(source: string, specs: readonly ImportSpec[]): hbs.AST.Program {
  const refs = new Map(
    specs.flatMap((s) => s.named.map((n) => [clauseLocal(n), clauseRef(s.from, n)] as const)),
  );
  const program = Handlebars.parse(source);
  if (refs.size === 0) return program;
  const name = new RegExp(
    `(?<![\\w$.'"-]|(?<!<)/)(?:${[...refs.keys()].join("|")})(?![\\w$-])`,
    "g",
  );
  const visit = (body: readonly hbs.AST.Statement[]): void => {
    body.forEach((node, i) => {
      if (node.type === "ContentStatement") {
        const content = node as hbs.AST.ContentStatement;
        // `{{op}}Dialog` is one name the template composes.
        const composed = body[i - 1]?.type === "MustacheStatement";
        content.value = content.value.replace(name, (n, at: number) =>
          composed && at === 0 ? n : refs.get(n)!,
        );
      } else if (node.type === "BlockStatement") {
        const block = node as hbs.AST.BlockStatement;
        visit(block.program.body);
        visit(block.inverse?.body ?? []);
      }
    });
  };
  visit(program.body);
  return program;
}
