// `ddd unfold`: the `.ddd` text a macro stands for, printed.
//
// It is the editor's "Unfold macro", applied level after level until nothing of the
// chosen macros is left, over the same printer.  The file is read, never written.

import * as path from "node:path";
import type { Command } from "commander";
import { type AstNode, AstUtils, type LangiumDocument } from "langium";
import { TextDocument } from "vscode-languageserver-textdocument";
import type { TextEdit } from "vscode-languageserver-types";
import { isMacroCall, type Model } from "../../language/generated/ast.js";
import {
  type UnfoldRefusal,
  type UnfoldResult,
  unfoldMacro,
  unfoldPageMacro,
} from "../../language/lsp/unfold-macro.js";
import { pageMacroSites } from "../../language/page-macro-sites.js";
import { InputError } from "../input-error.js";
import { loadDocuments } from "../project.js";

interface UnfoldOptions {
  macro?: string;
  on?: string;
}

/** A macro call of the file, and what unfolding it does. */
interface Call {
  /** `handlers on Shop`. */
  readonly label: string;
  readonly macro: string;
  /** The names of the declarations around the call, innermost first. */
  readonly around: readonly string[];
  /** The declaration the macro writes into. */
  readonly host: AstNode;
  readonly unfold: () => UnfoldResult | UnfoldRefusal | undefined;
}

const nameOf = (n: AstNode): string | undefined => {
  const name = (n as { name?: unknown }).name;
  return typeof name === "string" ? name : undefined;
};

/** The named declarations around `n`, innermost first, `n` among them. */
function namesAround(n: AstNode | undefined): string[] {
  const out: string[] = [];
  for (let at = n; at; at = at.$container) {
    const name = nameOf(at);
    if (name !== undefined) out.push(name);
  }
  return out;
}

function callsOf(doc: LangiumDocument): Call[] {
  const root = doc.parseResult.value;
  const out: Call[] = [];
  for (const n of AstUtils.streamAllContents(root)) {
    const host = isMacroCall(n) ? n.$container?.$container?.$container : undefined;
    if (!isMacroCall(n) || !n.$cstNode || !host) continue;
    out.push({
      label: `${n.$cstNode.text} on ${nameOf(host)}`,
      macro: n.name,
      around: namesAround(host).slice(0, 1),
      host,
      unfold: () => unfoldMacro(doc, n),
    });
  }
  for (const site of pageMacroSites(root as Model)) {
    if (!site.call.$cstNode) continue;
    const around = namesAround(site.element);
    out.push({
      label: `${site.call.$cstNode.text} on ${around[0]}`,
      macro: site.macro,
      around,
      host: site.element,
      unfold: () => unfoldPageMacro(doc, site),
    });
  }
  return out;
}

/** The smallest named declaration from `host` outwards that holds every edit, by the path
 *  of names to it; undefined for the whole file. */
function pathHolding(
  doc: LangiumDocument,
  host: AstNode,
  edits: readonly TextEdit[],
): string[] | undefined {
  for (let at: AstNode | undefined = host; at; at = at.$container) {
    const cst = at.$cstNode;
    if (!cst || nameOf(at) === undefined) continue;
    const inside = edits.every(
      (e) =>
        doc.textDocument.offsetAt(e.range.start) >= cst.offset &&
        doc.textDocument.offsetAt(e.range.end) <= cst.end,
    );
    if (inside) return namesAround(at).reverse();
  }
  return undefined;
}

/** What two paths have in common, from the outside in. */
const shared = (a: readonly string[], b: readonly string[]): string[] => {
  const end = a.findIndex((name, i) => name !== b[i]);
  return a.slice(0, end < 0 ? a.length : end);
};

function declarationAt(root: AstNode, names: readonly string[]): AstNode | undefined {
  const wanted = names.join("\0");
  return [root, ...AstUtils.streamAllContents(root)].find(
    (n) =>
      nameOf(n) === names.at(-1) && !!n.$cstNode && namesAround(n).reverse().join("\0") === wanted,
  );
}

/** `text`, which starts at column `column` of its file, moved to the left margin. */
const toMargin = (text: string, column: number): string =>
  text
    .split("\n")
    .map((line, i) => (i > 0 && line.slice(0, column).trim() === "" ? line.slice(column) : line))
    .join("\n");

/** The source of `file` with the chosen macros written out, or of the declaration they
 *  write into, and what could not be. */
export async function unfoldFile(
  file: string,
  { macro, on }: UnfoldOptions,
): Promise<{ text: string; refused: string[] }> {
  const absolute = path.resolve(file);
  const chosen = (c: Call): boolean =>
    (macro === undefined || c.macro === macro) && (on === undefined || c.around.includes(on));
  const load = async (text?: string): Promise<LangiumDocument> => {
    const { all } = await loadDocuments(
      absolute,
      text === undefined ? undefined : { file: absolute, text },
    );
    const doc = all.find((d) => path.resolve(d.uri.fsPath) === absolute)!;
    const errors = all.flatMap((d) =>
      (d.diagnostics ?? [])
        .filter((x) => x.severity === 1)
        .map((x) => `${d.uri.fsPath}:${x.range.start.line + 1} error: ${x.message}`),
    );
    if (errors.length > 0) throw new InputError(errors.join("\n"));
    return doc;
  };

  let doc = await load();
  const found = callsOf(doc);
  if (!found.some(chosen)) {
    const asked = [macro && `macro '${macro}'`, on && `'${on}'`].filter(Boolean).join(" on ");
    throw new InputError(
      found.length === 0
        ? `No macro in ${file}.`
        : `No ${asked} in ${file}. It has: ${found.map((c) => c.label).join(", ")}.`,
    );
  }

  const refused = new Map<string, string>();
  // The path to the declaration to print; undefined once it is the whole file.
  let show: string[] | undefined;
  let changed = false;
  for (;;) {
    let edits: TextEdit[] | undefined;
    for (const call of callsOf(doc).filter(chosen)) {
      if (refused.has(call.label)) continue;
      const result = call.unfold();
      const written =
        result && "edits" in result && TextDocument.applyEdits(doc.textDocument, result.edits);
      if (!written || written === doc.textDocument.getText()) {
        refused.set(
          call.label,
          result && "refused" in result ? result.refused : "It has no text of its own.",
        );
        continue;
      }
      edits = (result as UnfoldResult).edits;
      const holds = pathHolding(doc, call.host, edits) ?? [];
      show = changed ? shared(show ?? [], holds) : holds;
      changed = true;
      doc = await load(written);
      break;
    }
    if (edits === undefined) break;
  }

  const all = doc.textDocument.getText();
  const whole = macro === undefined && on === undefined;
  const node =
    whole || !show || show.length === 0 ? undefined : declarationAt(doc.parseResult.value, show);
  const cst = node?.$cstNode;
  return {
    text: cst ? toMargin(cst.text, cst.range.start.character) : all.trimEnd(),
    refused: [...refused].map(([label, why]) => `${label}: ${why}`),
  };
}

async function runUnfold(file: string, options: UnfoldOptions): Promise<void> {
  const { text, refused } = await unfoldFile(file, options);
  for (const r of refused) console.error(`left as written: ${r}`);
  console.log(text);
}

/** Registers `ddd unfold` on the CLI program. */
export function registerUnfoldCommand(program: Command): void {
  program
    .command("unfold <file>")
    .description(
      "Print what the macros of a .ddd file stand for, as .ddd text. Without an option, the " +
        "whole file with every macro written out; nothing is written to disk.",
    )
    .option("--macro <name>", "only the calls of this macro, e.g. crud")
    .option("--on <name>", "only the macros of this aggregate, context, api, ui or page")
    .action(runUnfold);
}
