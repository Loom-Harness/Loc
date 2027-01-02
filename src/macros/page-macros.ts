// The small macros inside a page body: `columns`, `fields`, `cards`, `actions` and
// `stats`, and `menu` in a frame.
//
//   Table { columns(of: Order, except: [notes]), rows: rows.items }
//   Stack { fields(of: Order, from: data) }
//   Stack { cards(of: Order, from: data) }
//   Stack { actions(of: Order, via: [SalesApi], id: id, from: data) }
//   Group { stats(of: OrderTotals, from: totals) }
//   Nav { menu(except: [Orders.Archive]) }
//
// Each writes entries of the element it stands in, in its own place, read from
// the declaration `of:` names, or for `menu` from the pages of the ui around it.  So
// a page keeps showing what the model declares after its `has pages(…)` is unfolded.
// They expand after every header macro, because `pages` writes them.

import { type AstNode, AstUtils } from "langium";
import { diagMessage } from "../diagnostics/messages.js";
import {
  type Aggregate,
  type Api,
  type BuilderCall,
  type BuilderEntry,
  type EntityPart,
  type Expression,
  isActionDecl,
  isAggregate,
  isApi,
  isBoundedContext,
  isBuilderCall,
  isBuilderEntry,
  isCallSuffix,
  isComponent,
  isContainment,
  isEntityPart,
  isListLit,
  isMatchArm,
  isMemberSuffix,
  isNameRef,
  isOperation,
  isPage,
  isParameter,
  isPostfixChain,
  isProjection,
  isProperty,
  isStateField,
  isTernaryExpr,
  isUi,
  isUiFunction,
  isWorkflow,
  type Model,
  type PostfixChain,
  type Projection,
  type Workflow,
} from "../language/generated/ast.js";
import { originOf } from "../language/macro-origin.js";
import {
  isPageMacroName,
  PAGE_MACROS,
  type PageMacroName,
  type PageMacroSite,
  recordPageMacroSite,
} from "../language/page-macro-sites.js";
import { printExpr } from "../language/print/print-expr.js";
import { operationVisibility } from "../language/served-operation.js";
import { inFrontendDecl } from "../language/ui-value-object.js";
import { nearestName } from "../util/edit-distance.js";
import { routeSegmentFor } from "../util/storage-names.js";
import type { OriginToken } from "./api/define.js";
import { _setContainer, _withOrigin } from "./api/factories-internals.js";
import { callExpr, cloneExpr, stringLit } from "./api/index.js";
import {
  cardEntries,
  columnEntries,
  fieldEntries,
  keepsInstances,
  type MacroEntry,
  offeredActions,
  scaffoldOperations,
  shownStateOf,
  statEntries,
} from "./stdlib/scaffold/_body-builders.js";
import { siteMenu } from "./stdlib/scaffold/_frame.js";
import { listPageOf } from "./stdlib/scaffold/_links.js";

/** What `of:` of a macro may name ({@link DeclarationNames.resolve}). */
interface Shows {
  columns: Aggregate | Workflow | EntityPart;
  fields: Aggregate | EntityPart;
}
type Declaration = Aggregate | EntityPart | Workflow | Projection;

export type PageMacroRecorder = (d: {
  severity: "error";
  code: `loom.${string}`;
  message: string;
  node: object;
}) => void;

/** The declarations of the project a page macro names. */
export interface PageMacroNames {
  readonly Aggregate: ReadonlyMap<string, readonly object[]>;
  readonly Workflow: ReadonlyMap<string, readonly object[]>;
  readonly Projection: ReadonlyMap<string, readonly object[]>;
  readonly Api: ReadonlyMap<string, readonly object[]>;
}

/** Expand every page macro of `model`. */
export function expandPageMacros(
  model: Model,
  project: PageMacroNames,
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
  const names = declarationNames(project);
  for (let call = calls.shift(); call; call = calls.shift()) {
    for (const entry of expandOrReport(call, names, record))
      for (const node of AstUtils.streamAst(entry)) if (isPageMacroCall(node)) calls.push(node);
  }
}

/** `expandCall`, whose failure is an error on the call: the build of every other file
 *  goes on. */
function expandOrReport(
  call: PostfixChain,
  names: DeclarationNames,
  record: PageMacroRecorder,
): readonly BuilderEntry[] {
  try {
    return expandCall(call, names, record);
  } catch (err) {
    record({
      severity: "error",
      code: "loom.macro-threw",
      message: diagMessage("loom.macro-threw#direct", {
        name: (call.head as { name: PageMacroName }).name,
        message: err instanceof Error ? err.message : String(err),
      }),
      node: call,
    });
    const entry = call.$container;
    if (isBuilderEntry(entry) && isBuilderCall(entry.$container))
      replaceEntry(entry.$container, entry, []);
    return [];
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
    // The one error is this one: nothing after it judges the call.
    if (entry && element) replaceEntry(element, entry, []);
    else replaceNode(call, callExpr("Text", [{ value: stringLit("") }]));
    return [];
  }
  const refused = (): readonly BuilderEntry[] => replaceEntry(element, entry, []);
  const given = readGiven(macro, call, record);
  if (!given) return refused();
  // What a macro wrote keeps pointing at the call the author wrote.
  const origin: OriginToken = originOf(call) ?? {
    _kind: "macro-origin",
    macroName: macro,
    callNode: call,
  };
  if (macro === "menu") {
    const menu = menuOf(given, call, record);
    if (!menu) return refused();
    const { except, write } = menu;
    recordPageMacroSite({ macro, call, element, except, reads: [], write });
    return _withOrigin(origin, () => replaceEntry(element, entry, write()));
  }
  const args = readArgs(macro, given, call, names, record);
  if (!args) return refused();
  const { from, declaration } = args;
  const of = { declaration, at: args.of };
  const { except: left, reads } = args;
  const site = { macro, call, element, of, except: left, reads, ...(from ? { from } : {}) };
  if (macro === "actions") {
    const write = actionsOf(args, call, record);
    if (!write) return refused();
    recordPageMacroSite({ ...site, write });
    return _withOrigin(origin, () => replaceEntry(element, entry, write()));
  }
  const absent = from !== undefined && mayBeAbsent(from, declaration);
  const all = (): readonly MacroEntry[] => {
    if (macro === "columns")
      return columnEntries(declaration as Shows["columns"], columnHost(element));
    const read = () => cloneExpr(from!);
    if (macro === "stats") {
      const rows = declaration as Projection;
      return statEntries(rows, names.aggregateBehind(rows), read, absent);
    }
    return macro === "fields"
      ? fieldEntries(declaration as Shows["fields"], read, absent)
      : cardEntries(declaration as Aggregate, read, names.spell, absent);
  };
  const written = all();
  // Nothing written reads `from:`, so nothing after this would judge the name.
  if (from && written.length === 0 && !namesSomething(from))
    record({
      severity: "error",
      code: "loom.page-macro-argument",
      message: diagMessage("loom.page-macro-argument#from-unknown", {
        macro,
        argument: "from",
        name: printExpr(from),
      }),
      node: at(from, call),
    });
  const except = checkedExcept(macro, args, written, record);
  const write = (): Expression[] =>
    all()
      .filter((e) => !except.has(e.field))
      .map((e) => e.value);
  recordPageMacroSite({ ...site, write });
  return _withOrigin(origin, () => replaceEntry(element, entry, write()));
}

/** What `menu(…)` leaves out and writes; undefined where it is refused. */
function menuOf(
  given: ReadonlyMap<string, Expression>,
  call: PostfixChain,
  record: PageMacroRecorder,
): Pick<PageMacroSite, "except" | "write"> | undefined {
  const refuse = (node: object, code: `loom.${string}`, message: string): void =>
    record({ severity: "error", code, message, node: at(node, call) });
  const ui = AstUtils.getContainerOfType(call as AstNode, isUi);
  if (!ui) {
    refuse(call, "loom.page-macro-place", diagMessage("loom.page-macro-place#menu-no-ui"));
    return undefined;
  }
  const except = readExcept(given);
  if (!except) {
    refuse(
      given.get("except")!,
      "loom.page-macro-argument",
      diagMessage("loom.page-macro-argument#except-menu"),
    );
    return undefined;
  }
  const { linked, pages, write } = siteMenu(ui);
  for (const { name, at: node } of except)
    if (!linked.has(name))
      refuse(
        node,
        "loom.page-macro-except",
        pages.has(name)
          ? diagMessage("loom.page-macro-except#no-link", { name })
          : diagMessage("loom.page-macro-except#unknown-page", {
              name,
              suggestion: nearestName(name, linked),
            }),
      );
  const out = new Set(except.map((e) => e.name));
  return { except, write: () => write(out) };
}

/** What `actions(…)` writes; undefined where it is refused. */
function actionsOf(
  args: PageMacroArgs,
  call: PostfixChain,
  record: PageMacroRecorder,
): (() => readonly Expression[]) | undefined {
  const { declaration, id, from, via } = args;
  const agg = declaration as Aggregate;
  const refuse = (node: object, code: `loom.${string}`, message: string): void =>
    record({ severity: "error", code, message, node: at(node, call) });
  // Not every write reads both, so a name nobody declares is refused here.
  for (const [argument, read] of [
    ["id", id!],
    ["from", from!],
  ] as const) {
    if (namesSomething(read)) continue;
    refuse(
      read,
      "loom.page-macro-argument",
      diagMessage("loom.page-macro-argument#from-unknown", {
        macro: "actions",
        argument,
        name: printExpr(read),
      }),
    );
    return undefined;
  }
  // An api is known by its name inside a ui, and so is the list page.
  const ui = AstUtils.getContainerOfType(call as AstNode, isUi);
  if (!ui) {
    refuse(call, "loom.page-macro-place", diagMessage("loom.page-macro-place#no-ui"));
    return undefined;
  }
  // A form opens on the values of the record whose id it is given.
  const own = `${printExpr(from!)}.id`;
  if (printExpr(id!) !== own && isGivenRecord(from!)) {
    refuse(
      id!,
      "loom.page-macro-argument",
      diagMessage("loom.page-macro-argument#id-of-record", {
        id: printExpr(id!),
        from: printExpr(from!),
        own,
      }),
    );
    return undefined;
  }
  const list = listPageOf(ui, agg.name);
  const offers = () =>
    offeredActions(agg, {
      via: via!,
      id: () => cloneExpr(id!),
      record: () => cloneExpr(from!),
      list,
    });
  const offered = offers();
  for (const left of args.except) {
    if (!offered.some((o) => o.name === left.name)) {
      const op = agg.members.filter(isOperation).find((o) => o.name === left.name);
      const visibility = op && operationVisibility(op);
      const { name } = left;
      refuse(
        left.at,
        "loom.page-macro-except",
        visibility !== undefined && visibility !== "public"
          ? diagMessage("loom.page-macro-except#never-offered", {
              of: agg.name,
              name,
              word: visibility,
            })
          : op || name === "destroy"
            ? diagMessage("loom.page-macro-except#no-action", { of: agg.name, name })
            : diagMessage("loom.page-macro-except#unknown-action", {
                of: agg.name,
                name,
                suggestion: nearestName(
                  name,
                  offered.map((o) => o.name),
                ),
              }),
      );
    }
  }
  const out = new Set(args.except.map((e) => e.name));
  // Leaving for a list that is not there would open nothing.
  if (!list)
    for (const { name } of offered.filter((o) => o.removes && !out.has(o.name))) {
      refuse(
        call,
        "loom.page-macro-no-list",
        diagMessage("loom.page-macro-no-list", {
          of: agg.name,
          name,
          path: `/${routeSegmentFor(agg.name)}`,
        }),
      );
      out.add(name);
    }
  return () => scaffoldOperations(offers().filter((o) => !out.has(o.name)));
}

/** Whether `from` reads a parameter of the component, or a state field: a record that no
 *  read by an id brought there. */
function isGivenRecord(from: Expression): boolean {
  const head = writtenPath(from)?.split(".")[0];
  const scope =
    AstUtils.getContainerOfType(from, isComponent) ?? AstUtils.getContainerOfType(from, isPage);
  return (
    !!scope &&
    AstUtils.streamAllContents(scope).some(
      (n) => (isParameter(n) || isStateField(n)) && n.name === head,
    )
  );
}

/** Whether the name `from` starts with is one the page, the component or the ui
 *  around it declares. */
function namesSomething(from: Expression): boolean {
  const head = isPostfixChain(from) ? from.head : from;
  if (!isNameRef(head) || head.name === "currentUser") return true;
  const scope =
    AstUtils.getContainerOfType(from, isComponent) ?? AstUtils.getContainerOfType(from, isPage);
  if (!scope) return true;
  const names = (n: AstNode): boolean => {
    const { param, binding, name } = n as { param?: unknown; binding?: unknown; name?: unknown };
    return (
      param === head.name ||
      binding === head.name ||
      (name === head.name && !USES_A_NAME.has(n.$type))
    );
  };
  return AstUtils.streamAllContents(scope).some(names);
}

/** Nodes whose `name` uses a declaration. */
const USES_A_NAME: ReadonlySet<string> = new Set(["NameRef", "CallArg", "BuilderEntry"]);

/** Put `by` in the place of `node`. */
function replaceNode(node: AstNode, by: Expression): void {
  const { $container: at, $containerProperty: key, $containerIndex: index } = node;
  if (!at || !key) return;
  const list: unknown = index === undefined ? undefined : Reflect.get(at, key);
  if (index !== undefined && Array.isArray(list)) list[index] = by;
  else Reflect.set(at, key, by);
  _setContainer(by, at, key, index);
}

/** Whether the record `from` reads may not be there: something on its path is optional
 *  (`data.lead` and `data.lead.site` of `contains lead: Phase?`, a parameter or a state
 *  field of an optional type), and nothing around the call has asked for it already
 *  (`data.lead != null ? … : …`). */
function mayBeAbsent(from: Expression, declaration: Declaration): boolean {
  const optional = optionalReads(from, declaration);
  if (optional.length === 0) return false;
  const asked: string[] = [];
  let child: AstNode = from;
  for (let node = child.$container; node; child = node, node = node.$container) {
    const cond = isTernaryExpr(node) && node.thenExpr === child ? node.cond : undefined;
    const arm = isMatchArm(node) && node.value === child ? node.cond : undefined;
    const test = cond ?? arm;
    if (!test) continue;
    for (const term of printExpr(test).split(" and "))
      if (term.endsWith(" != null")) asked.push(term.slice(0, -" != null".length));
  }
  // What is there has everything on the way to it.
  return optional.some((read) => !asked.some((a) => a === read || a.startsWith(`${read}.`)));
}

/** The parts of the path `from` spells that may be absent, each as it is read. */
function optionalReads(from: Expression, declaration: Declaration): string[] {
  const [head, ...members] = writtenPath(from)?.split(".") ?? [];
  if (head === undefined) return [];
  const scope =
    AstUtils.getContainerOfType(from, isComponent) ?? AstUtils.getContainerOfType(from, isPage);
  const declared = scope
    ? AstUtils.streamAllContents(scope).some(
        (n) => (isParameter(n) || isStateField(n)) && n.name === head && !!n.type.optional,
      )
    : false;
  const owner = isEntityPart(declaration) ? declaration.$container : undefined;
  const holders = owner && isAggregate(owner) ? [owner, ...owner.members.filter(isEntityPart)] : [];
  const optionalMember = (name: string): boolean =>
    holders.some((holder) =>
      holder.members.some(
        (m) =>
          (isContainment(m) && m.name === name && !!m.optional && !m.collection) ||
          (isProperty(m) && m.name === name && !!m.type.optional && !m.type.array),
      ),
    );
  const read = (upTo: number): string => [head, ...members.slice(0, upTo)].join(".");
  return [
    ...(declared ? [read(0)] : []),
    ...members.flatMap((name, i) => (optionalMember(name) ? [read(i + 1)] : [])),
  ];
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
  /** The `id:` and `via:` of `actions`. */
  readonly id?: Expression;
  readonly via?: readonly Api[];
  /** Every expression but `of:` and `except:`. */
  readonly reads: readonly Expression[];
  readonly except: readonly { readonly name: string; readonly at: Expression }[];
}

const TAKES: Readonly<Record<PageMacroName, readonly string[]>> = {
  columns: ["of", "except"],
  fields: ["of", "from", "except"],
  cards: ["of", "from", "except"],
  actions: ["of", "via", "id", "from", "except"],
  stats: ["of", "from", "except"],
  menu: ["except"],
};

/** The arguments `call` gives, by name. */
function readGiven(
  macro: PageMacroName,
  call: PostfixChain,
  record: PageMacroRecorder,
): ReadonlyMap<string, Expression> | undefined {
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
  return given;
}

/** The names `except:` lists; undefined where it is no list of names. */
function readExcept(given: ReadonlyMap<string, Expression>): PageMacroArgs["except"] | undefined {
  const list = given.get("except");
  if (!list) return [];
  if (!isListLit(list)) return undefined;
  const except = list.elements.map((e) => ({ name: writtenPath(e) ?? "", at: e }));
  return except.some((e) => e.name === "") ? undefined : except;
}

function readArgs(
  macro: Exclude<PageMacroName, "menu">,
  given: ReadonlyMap<string, Expression>,
  call: PostfixChain,
  names: DeclarationNames,
  record: PageMacroRecorder,
): PageMacroArgs | undefined {
  const refuse = (node: object, code: `loom.${string}`, message: string): undefined => {
    record({ severity: "error", code, message, node: at(node, call) });
    return undefined;
  };
  const of = given.get("of");
  const from = given.get("from");
  const missing = macro === "actions" && ["of", "via", "id", "from"].find((n) => !given.has(n));
  if (missing)
    return refuse(
      call,
      "loom.page-macro-argument",
      diagMessage("loom.page-macro-argument#actions-needs", { name: missing }),
    );
  if (!of || (TAKES[macro].includes("from") && !from))
    return refuse(
      call,
      "loom.page-macro-argument",
      of
        ? diagMessage("loom.page-macro-argument#no-from", { macro })
        : macro === "stats"
          ? diagMessage("loom.page-macro-argument#stats-no-of")
          : diagMessage("loom.page-macro-argument#no-of", { macro }),
    );
  const written = writtenPath(of);
  const found = written === undefined ? [] : names.resolve(written, macro);
  const [declaration, another] = found;
  if (!declaration)
    return refuse(
      of,
      "loom.page-macro-of-unknown",
      written === undefined
        ? macro === "stats"
          ? diagMessage("loom.page-macro-argument#stats-no-of")
          : diagMessage("loom.page-macro-of-unknown#no-name", { macro })
        : macro === "columns"
          ? diagMessage("loom.page-macro-of-unknown#columns", { name: written })
          : macro === "stats"
            ? diagMessage("loom.page-macro-of-unknown#stats", { name: written })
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
  if (isWorkflow(declaration) && !keepsInstances(declaration))
    return refuse(
      of,
      "loom.page-macro-of-unknown",
      diagMessage("loom.page-macro-of-unknown#no-instances", { name: declaration.name }),
    );
  if (macro === "cards" && isEntityPart(declaration))
    return refuse(
      of,
      "loom.page-macro-of-unknown",
      diagMessage("loom.page-macro-of-unknown#cards-of-part", { name: declaration.name }),
    );
  if (macro === "actions" && isEntityPart(declaration))
    return refuse(
      of,
      "loom.page-macro-of-unknown",
      diagMessage("loom.page-macro-of-unknown#actions-of-part", { name: declaration.name }),
    );
  const via = given.get("via");
  const apis: Api[] = [];
  for (const e of isListLit(via) ? via.elements : []) {
    const name = writtenPath(e);
    const api = name === undefined ? undefined : names.api(name);
    if (!api)
      return refuse(
        e,
        "loom.page-macro-argument",
        name === undefined
          ? diagMessage("loom.page-macro-argument#via")
          : diagMessage("loom.page-macro-argument#via-unknown", {
              name,
              suggestion: nearestName(name, names.apis),
            }),
      );
    if (!apis.includes(api)) apis.push(api);
  }
  if (via && apis.length === 0)
    return refuse(via, "loom.page-macro-argument", diagMessage("loom.page-macro-argument#via"));
  const except = readExcept(given);
  if (!except || except.some((e) => e.name.includes(".")))
    return refuse(
      given.get("except")!,
      "loom.page-macro-argument",
      macro === "actions"
        ? diagMessage("loom.page-macro-argument#except-actions")
        : diagMessage("loom.page-macro-argument#except", { macro }),
    );
  const id = given.get("id");
  return {
    of,
    declaration,
    ...(from ? { from } : {}),
    ...(id ? { id } : {}),
    ...(via ? { via: apis } : {}),
    reads: [from, id, via].filter((e) => e !== undefined),
    except,
  };
}

/** The fields `except:` leaves out.  A name the declaration has not, or one the macro
 *  would not write anyway, is refused, a field no page may show with it. */
function checkedExcept(
  macro: PageMacroName,
  { declaration, except }: PageMacroArgs,
  written: readonly MacroEntry[],
  record: PageMacroRecorder,
): ReadonlySet<string> {
  const shown = new Set(written.map((e) => e.field));
  for (const { name, at: node } of except) {
    if (shown.has(name)) continue;
    const of = declaration.name;
    const state = shownStateOf(declaration, name);
    if (state === "hidden") {
      record({
        severity: "error",
        code: "loom.page-macro-except",
        message: diagMessage("loom.page-macro-except#hidden", { macro, of, name }),
        node,
      });
      continue;
    }
    record({
      severity: "error",
      code: "loom.page-macro-except",
      message:
        state === "unknown"
          ? diagMessage("loom.page-macro-except#unknown", {
              macro,
              of,
              name,
              suggestion: nearestName(name, shown),
            })
          : diagMessage("loom.page-macro-except#no-effect", { macro, of, name }),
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
  /** What the name written in the `of:` of `macro` may mean: a projection for `stats`,
   *  else an aggregate (or for `columns` a workflow), else an entity part. */
  resolve(written: string, macro: PageMacroName): readonly Declaration[];
  /** The name of the aggregate whose rows `d` reads. */
  aggregateBehind(d: Projection): string | undefined;
  /** The shortest name that means `d` alone. */
  spell(d: Declaration): string;
  /** The api of that name, and every name there is. */
  api(name: string): Api | undefined;
  readonly apis: readonly string[];
}

function declarationNames(project: PageMacroNames): DeclarationNames {
  const aggregates = [...project.Aggregate.values()].flat().filter(isAggregate);
  const workflows = [...project.Workflow.values()].flat().filter(isWorkflow);
  const projections = [...project.Projection.values()].flat().filter(isProjection);
  const parts = aggregates.flatMap((a) => a.members.filter(isEntityPart));
  /** What may qualify the name of `d`, outermost first. */
  const around = (d: Declaration): string[] => [
    AstUtils.getContainerOfType(d, isBoundedContext)?.name ?? "",
    ...(isEntityPart(d) ? [AstUtils.getContainerOfType(d, isAggregate)?.name ?? ""] : []),
  ];
  const resolve = (written: string, macro: PageMacroName): readonly Declaration[] => {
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
    if (macro === "stats") return projections.filter(means);
    const found = [...aggregates, ...(macro === "columns" ? workflows : [])].filter(means);
    return found.length > 0 ? found : parts.filter(means);
  };
  const spell = (d: Declaration): string => {
    const outer = around(d);
    const own = outer.at(-1);
    const spellings = [d.name, `${own}.${d.name}`, [...outer, d.name].join(".")];
    return (
      spellings.find((s) => {
        const [first, another] = resolve(s, isProjection(d) ? "stats" : "columns");
        return first === d && !another;
      }) ?? spellings.at(-1)!
    );
  };
  const api = (name: string): Api | undefined => project.Api.get(name)?.filter(isApi)[0];
  const aggregateBehind = (d: Projection): string | undefined => {
    const name = d.source?.$refText.split(".").at(-1);
    return aggregates.some((a) => a.name === name) ? name : undefined;
  };
  return { resolve, aggregateBehind, spell, api, apis: [...project.Api.keys()] };
}
