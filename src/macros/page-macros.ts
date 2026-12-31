// The small macros inside a page body: `columns`, `fields` and `cards`.
//
//   Table { columns(of: Order, except: [notes]), rows: rows.items }
//   Stack { fields(of: Order, from: data) }
//   Stack { cards(of: Order, from: data) }
//
// Each writes entries of the element it stands in, in its own place, read from
// the declaration `of:` names.  So a page keeps showing what the model declares
// after its `has pages(…)` is unfolded.  They expand after every header macro,
// because `pages` writes them.

import { AstUtils } from "langium";
import { diagMessage } from "../diagnostics/messages.js";
import {
  type Aggregate,
  type BuilderCall,
  type BuilderEntry,
  type EntityPart,
  type Expression,
  isActionDecl,
  isAggregate,
  isBoundedContext,
  isBuilderCall,
  isBuilderEntry,
  isCallSuffix,
  isComponent,
  isEntityPart,
  isListLit,
  isMemberSuffix,
  isNameRef,
  isPostfixChain,
  isUiFunction,
  type Model,
  type PostfixChain,
} from "../language/generated/ast.js";
import { originOf } from "../language/macro-origin.js";
import {
  isPageMacroName,
  PAGE_MACROS,
  type PageMacroName,
  recordPageMacroSite,
} from "../language/page-macro-sites.js";
import { inFrontendDecl } from "../language/ui-value-object.js";
import { nearestName } from "../util/edit-distance.js";
import type { OriginToken } from "./api/define.js";
import { _setContainer, _withOrigin } from "./api/factories-internals.js";
import { cloneExpr } from "./api/index.js";
import {
  cardEntries,
  columnEntries,
  fieldEntries,
  type MacroEntry,
  shownStateOf,
} from "./stdlib/scaffold/_body-builders.js";

type Declaration = Aggregate | EntityPart;

export type PageMacroRecorder = (d: {
  severity: "error";
  code: `loom.${string}`;
  message: string;
  node: object;
}) => void;

/** Expand every page macro of `model`.  `aggregates` answers the aggregates of the
 *  project by name. */
export function expandPageMacros(
  model: Model,
  aggregates: ReadonlyMap<string, readonly object[]>,
  record: PageMacroRecorder,
): void {
  const calls: PostfixChain[] = [];
  for (const node of AstUtils.streamAllContents(model)) {
    if (isPageMacroCall(node) && inFrontendDecl(node)) calls.push(node);
    else if (
      (isUiFunction(node) || isComponent(node) || isActionDecl(node)) &&
      isPageMacroName(node.name) &&
      inFrontendDecl(node)
    )
      record({
        severity: "error",
        code: "loom.page-macro-name-taken",
        message: diagMessage("loom.page-macro-name-taken", { name: node.name }),
        node,
      });
  }
  if (calls.length === 0) return;
  const names = declarationNames(aggregates);
  for (let call = calls.shift(); call; call = calls.shift()) {
    for (const entry of expandCall(call, names, record))
      for (const node of AstUtils.streamAst(entry)) if (isPageMacroCall(node)) calls.push(node);
  }
}

function isPageMacroCall(node: object): node is PostfixChain {
  return (
    isPostfixChain(node) &&
    isNameRef(node.head) &&
    isPageMacroName(node.head.name) &&
    isCallSuffix(node.suffixes[0])
  );
}

/** Put what `call` writes in its place, and answer it. */
function expandCall(
  call: PostfixChain,
  names: DeclarationNames,
  record: PageMacroRecorder,
): readonly BuilderEntry[] {
  const macro = (call.head as { name: PageMacroName }).name;
  const entry = isBuilderEntry(call.$container) ? call.$container : undefined;
  const element = entry && isBuilderCall(entry.$container) ? entry.$container : undefined;
  if (
    !entry ||
    !element ||
    entry.name !== undefined ||
    call.suffixes.length > 1 ||
    !PAGE_MACROS[macro].includes(element.type)
  ) {
    record({
      severity: "error",
      code: "loom.page-macro-place",
      message: diagMessage("loom.page-macro-place", {
        macro,
        elements: PAGE_MACROS[macro].map((e) => `\`${e} { … }\``).join(" or "),
      }),
      node: call,
    });
    if (entry && element) replaceEntry(element, entry, []);
    return [];
  }
  const args = readArgs(macro, call, names, record);
  if (!args) {
    replaceEntry(element, entry, []);
    return [];
  }
  const { of, from, declaration } = args;
  const all = (): readonly MacroEntry[] => {
    if (macro === "columns") return columnEntries(declaration, columnHost(element));
    const read = () => cloneExpr(from!);
    return macro === "fields"
      ? fieldEntries(declaration, read)
      : cardEntries(declaration as Aggregate, read, names.spell);
  };
  const except = checkedExcept(macro, args, all(), record);
  const write = (): Expression[] =>
    all()
      .filter((e) => !except.has(e.field))
      .map((e) => e.value);
  recordPageMacroSite({
    macro,
    call,
    element,
    declaration,
    of,
    except: args.except,
    ...(from ? { from } : {}),
    write,
  });
  // What a macro wrote keeps pointing at the call the author wrote.
  const origin: OriginToken = originOf(call) ?? {
    _kind: "macro-origin",
    macroName: macro,
    callNode: call,
  };
  return _withOrigin(origin, () => replaceEntry(element, entry, write()));
}

/** Replace `entry` of `element` by one entry per value. */
function replaceEntry(
  element: BuilderCall,
  entry: BuilderEntry,
  values: readonly Expression[],
): readonly BuilderEntry[] {
  const written = values.map((value) => entryOf(value, element));
  element.entries.splice(element.entries.indexOf(entry), 1, ...written);
  element.entries.forEach((e, i) => {
    _setContainer(e, element, "entries", i);
  });
  return written;
}

const entryOf = (value: Expression, element: BuilderCall): BuilderEntry => {
  const entry = { $type: "BuilderEntry", $container: element, value } as BuilderEntry;
  _setContainer(value, entry, "value");
  const origin = originOf(value);
  return origin ? Object.assign(entry, { $origin: origin }) : entry;
};

/** What a `Table` says of its order: whether it sorts, and whether the server does. */
function columnHost(element: BuilderCall): { sorts: boolean; serverPaged: boolean } {
  const named = (name: string) => element.entries.find((e) => e.name === name)?.value;
  const paged = named("serverPaged");
  return {
    sorts: named("sortKey") !== undefined,
    serverPaged: paged?.$type === "BoolLit" && String(paged.value) === "true",
  };
}

interface PageMacroArgs {
  readonly of: Expression;
  readonly declaration: Declaration;
  readonly from?: Expression;
  readonly except: readonly { readonly name: string; readonly at: Expression }[];
}

const TAKES: Readonly<Record<PageMacroName, readonly string[]>> = {
  columns: ["of", "except"],
  fields: ["of", "from", "except"],
  cards: ["of", "from", "except"],
};

function readArgs(
  macro: PageMacroName,
  call: PostfixChain,
  names: DeclarationNames,
  record: PageMacroRecorder,
): PageMacroArgs | undefined {
  const suffix = call.suffixes[0]!;
  const given = new Map<string, Expression>();
  const refuse = (node: object, code: `loom.${string}`, message: string): undefined => {
    record({ severity: "error", code, message, node: at(node, call) });
    return undefined;
  };
  for (const arg of isCallSuffix(suffix) ? suffix.args : []) {
    const name = arg.name;
    const takes = TAKES[macro].map((t) => `\`${t}:\``).join(", ");
    if (!name || !TAKES[macro].includes(name) || given.has(name))
      return refuse(
        arg,
        "loom.page-macro-argument",
        !name
          ? diagMessage("loom.page-macro-argument#unnamed", { macro, takes })
          : given.has(name)
            ? diagMessage("loom.page-macro-argument#twice", { macro, name })
            : diagMessage("loom.page-macro-argument", { macro, takes, name }),
      );
    given.set(name, arg.value);
  }
  const of = given.get("of");
  const from = given.get("from");
  if (!of || (TAKES[macro].includes("from") && !from))
    return refuse(
      call,
      "loom.page-macro-argument",
      of
        ? diagMessage("loom.page-macro-argument#no-from", { macro })
        : diagMessage("loom.page-macro-argument#no-of", { macro }),
    );
  const written = writtenPath(of);
  const found = written === undefined ? [] : names.resolve(written);
  const [declaration, another] = found;
  if (!declaration)
    return refuse(
      of,
      "loom.page-macro-of-unknown",
      written === undefined
        ? diagMessage("loom.page-macro-of-unknown#no-name", { macro })
        : diagMessage("loom.page-macro-of-unknown", { macro, name: written }),
    );
  if (another)
    return refuse(
      of,
      "loom.ambiguous-name",
      diagMessage("loom.ambiguous-name#page-macro", {
        name: written,
        spellings: found.map((d) => `\`${names.spell(d)}\``).join(" or "),
      }),
    );
  if (macro === "cards" && isEntityPart(declaration))
    return refuse(
      of,
      "loom.page-macro-of-unknown",
      diagMessage("loom.page-macro-of-unknown#cards-of-part", { name: declaration.name }),
    );
  const list = given.get("except");
  const except = (isListLit(list) ? list.elements : []).map((e) => ({
    name: writtenPath(e) ?? "",
    at: e,
  }));
  if ((list && !isListLit(list)) || except.some((e) => e.name === "" || e.name.includes(".")))
    return refuse(
      list!,
      "loom.page-macro-argument",
      diagMessage("loom.page-macro-argument#except", { macro }),
    );
  return { of, declaration, ...(from ? { from } : {}), except };
}

/** The fields `except:` leaves out.  A name the declaration has not, or one the macro
 *  would not write anyway, is refused.  A field no page may show stays allowed: hiding a
 *  field in the model breaks no page. */
function checkedExcept(
  macro: PageMacroName,
  { declaration, except }: PageMacroArgs,
  written: readonly MacroEntry[],
  record: PageMacroRecorder,
): ReadonlySet<string> {
  const shown = new Set(written.map((e) => e.field));
  for (const { name, at: node } of except) {
    const state = shownStateOf(declaration, name);
    if (shown.has(name) || state === "hidden") continue;
    record({
      severity: "error",
      code: "loom.page-macro-except",
      message:
        state === "unknown"
          ? diagMessage("loom.page-macro-except#unknown", {
              macro,
              of: declaration.name,
              name,
              suggestion: nearestName(name, shown),
            })
          : diagMessage("loom.page-macro-except#no-effect", { macro, of: declaration.name, name }),
      node,
    });
  }
  return new Set(except.map((e) => e.name));
}

/** `node`, or the call where a macro wrote `node`, which then has no text of its own. */
const at = (node: object, call: PostfixChain): object =>
  (node as { $cstNode?: unknown }).$cstNode ? node : call;

/** The dotted name `e` spells (`Order`, `Sales.Order`). */
function writtenPath(e: Expression): string | undefined {
  const headOf = (n: Expression): string | undefined =>
    isNameRef(n) ? ((n as { $sourceName?: string }).$sourceName ?? n.name) : undefined;
  if (!isPostfixChain(e)) return headOf(e);
  const head = headOf(e.head);
  const members = e.suffixes.map((s) => (isMemberSuffix(s) && !s.call ? s.member : undefined));
  return head === undefined || members.includes(undefined)
    ? undefined
    : [head, ...members].join(".");
}

interface DeclarationNames {
  /** What the written name may mean: an aggregate, else an entity part. */
  resolve(written: string): readonly Declaration[];
  /** The shortest name that means `d` alone. */
  spell(d: Declaration): string;
}

function declarationNames(byName: ReadonlyMap<string, readonly object[]>): DeclarationNames {
  const aggregates = [...byName.values()].flat().filter(isAggregate);
  const parts = aggregates.flatMap((a) => a.members.filter(isEntityPart));
  /** What may qualify the name of `d`, outermost first. */
  const around = (d: Declaration): string[] => [
    AstUtils.getContainerOfType(d, isBoundedContext)?.name ?? "",
    ...(isEntityPart(d) ? [AstUtils.getContainerOfType(d, isAggregate)?.name ?? ""] : []),
  ];
  const resolve = (written: string): readonly Declaration[] => {
    const path = written.split(".");
    const name = path.pop();
    const means = (d: Declaration): boolean => {
      let from = 0;
      const outer = around(d);
      return (
        d.name === name &&
        path.every((q) => {
          const found = outer.indexOf(q, from);
          from = found + 1;
          return found >= 0;
        })
      );
    };
    const found = aggregates.filter(means);
    return found.length > 0 ? found : parts.filter(means);
  };
  const spell = (d: Declaration): string => {
    const outer = around(d);
    const own = outer.at(-1);
    const spellings = [d.name, `${own}.${d.name}`, [...outer, d.name].join(".")];
    return spellings.find((s) => resolve(s).length === 1) ?? spellings.at(-1)!;
  };
  return { resolve, spell };
}
