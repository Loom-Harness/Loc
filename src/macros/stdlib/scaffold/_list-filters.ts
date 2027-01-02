// The search and the filters of an aggregate's list (`has handlers(of: Task, search:
// [title], filters: [status, due])`): which fields each takes, and the record fields, the
// criterion and its arguments they become.
//
// A condition tells the caller about the value it compares, in the rows, in their number
// and in which page is empty.  So a field may be listed only if every reader of the list
// is shown its value: one that is not served, is masked or is classified is refused.

import { type AstNode, AstUtils } from "langium";
import { diagMessage } from "../../../diagnostics/messages.js";
import { contextMembers } from "../../../language/builtin-libraries.js";
import { declarationsIn } from "../../../language/composed-roots.js";
import {
  type Aggregate,
  type EnumDecl,
  isAggregate,
  isBoundedContext,
  isEntityPart,
  isEnumDecl,
  isMacroArgCall,
  isMacroArgRefList,
  isPayloadDecl,
  isProperty,
  isValueObject,
  type MacroCall,
  type Model,
  type NamedType,
  type Property,
  type TypeRef,
} from "../../../language/generated/ast.js";
import { writtenFrom } from "../../../language/macro-origin.js";
import { rangeParams, SEARCH_PARAM } from "../../../util/list-filters.js";
import { PAGING_CONTROLS, PAGING_WIRE } from "../../../util/paging-controls.js";
import { MATCHES_FN } from "../../../util/word-search.js";
import { readArgRefs } from "../../api/_read.js";
import type { FieldsCall } from "../../api/define.js";
import {
  ancestorsOf,
  type BoundedContext,
  binaryExpr,
  callChain,
  cloneTypeHead,
  criterionDecl,
  type Expression,
  field,
  memberAccess,
  nameRef,
  nullLit,
  param,
  paren,
  primType,
  query,
  thisRef,
} from "../../api/index.js";
import { handlersCallOf, scopeOf } from "./_operation-names.js";

/** What `search:` / `filters:` says: some fields by name, the macro that lists those that
 *  qualify, or nothing. */
export type FieldsArg = FieldsCall | readonly string[] | undefined;

const isCall = (a: FieldsArg): a is FieldsCall => a !== undefined && "macro" in a;

type Report = ((code: `loom.${string}`, message: string) => void) | undefined;

const SINGLE = new Set(["bool"]);
const RANGE = new Set(["date", "datetime", "int", "long", "decimal", "money"]);

/** How a field is filtered: by one of several values, by one value, or by a range. */
type FilterKind = "several" | "one" | "range";

/** The fields of `agg` a list could name: its own and the ones it inherits, a nearer
 *  declaration of a name standing for the farther. */
export function fieldsOf(agg: Aggregate): Map<string, Property> {
  const out = new Map<string, Property>();
  for (const a of [...ancestorsOf(agg).reverse(), agg])
    for (const m of a.members ?? []) if (isProperty(m)) out.set(String(m.name), m);
  return out;
}

const primitiveOf = (t: TypeRef): string | undefined =>
  t.base.$type === "PrimitiveType" ? t.base.name : undefined;

/** One value, optional or not. */
const isSingle = (t: TypeRef): boolean =>
  !t.array && t.ctors.length === 0 && t.alternatives.length === 0;

/** What a named type may be: a declaration a field can be of. */
const isTypeDecl = (n: AstNode): n is AstNode & { name: string } =>
  isEnumDecl(n) || isValueObject(n) || isAggregate(n) || isEntityPart(n) || isPayloadDecl(n);

/** The enum named at `at`, false where the name is of another type; undefined where the project declares no such
 *  type, or an enum and something else that the name could each mean.  It reads names,
 *  since references are not linked while macros run: a `Context.Name` in that context, a
 *  bare one in its own context first, then outside every context, then in the others. */
export function enumNamed(at: NamedType): EnumDecl | false | undefined {
  const [name, qualifier] = at.target.$refText.split(".").reverse();
  const own = AstUtils.getContainerOfType(at, isBoundedContext);
  const root = AstUtils.findRootNode(at) as Model;
  const named = (ns: readonly AstNode[]) => ns.filter((n) => isTypeDecl(n) && n.name === name);
  const homeOf = (n: AstNode) => AstUtils.getContainerOfType(n, isBoundedContext)?.name;
  const found = named(scopeOf(root).flatMap(declarationsIn));
  const tiers = qualifier
    ? [found.filter((n) => homeOf(n) === qualifier)]
    : [
        found.filter((n) => own !== undefined && homeOf(n) === own.name),
        found.filter((n) => homeOf(n) === undefined),
        own ? named(contextMembers(own)) : [],
        found,
      ];
  const meant = tiers.find((t) => t.length > 0) ?? [];
  const enums = meant.filter(isEnumDecl);
  if (enums.length < meant.length) return enums.length === 0 ? false : undefined;
  return enums[0];
}

/** How `f` is filtered, undefined for a type that is not; `"untold"` where its name does
 *  not say what the type is. */
function filterKind(f: Property): FilterKind | "untold" | undefined {
  if (!isSingle(f.type)) return undefined;
  const { base } = f.type;
  if (base.$type === "IdType") return "one";
  const primitive = primitiveOf(f.type);
  if (primitive !== undefined)
    return SINGLE.has(primitive) ? "one" : RANGE.has(primitive) ? "range" : undefined;
  if (base.$type !== "NamedType") return undefined;
  const named = enumNamed(base);
  return named === undefined ? "untold" : named ? "several" : undefined;
}

const isSearchable = (f: Property): boolean => isSingle(f.type) && primitiveOf(f.type) === "string";

/** Why no condition of a list may read `f`, as the key of its message. */
export function withheld(f: Property): "hidden" | "classified" | "unserved" | "token" | undefined {
  if (f.access === "internal" || f.access === "secret") return "unserved";
  if (f.access === "token") return "token";
  if (f.maskUnless) return "hidden";
  return f.sensitivity ? "classified" : undefined;
}

/** Whether every row a list shows has the same value: a soft-deleted row is in none, so
 *  the time of its deletion is empty in all. */
const neverVaries = (f: Property, fields: ReadonlyMap<string, Property>): boolean =>
  f.name === "deletedAt" && fields.has("isDeleted");

/** The record fields a filtered field becomes. */
function paramsOf(f: Property, kind: FilterKind): ListParam[] {
  const name = String(f.name);
  const typed = (array: boolean): TypeRef => {
    const type = cloneTypeHead(f.type);
    return Object.assign(type, { array, optional: true });
  };
  if (kind === "range")
    return rangeParams(name, primitiveOf(f.type)!).map((n) => ({ name: n, type: typed(false) }));
  return [{ name, type: typed(kind === "several"), of: f }];
}

/** `this.<field>`, which a parameter of the same name does not shadow. */
const column = (name: string): Expression => memberAccess(thisRef(), name);

/** The condition of a filtered field: no parameter given, no condition. */
function conditionsOf(f: Property, kind: FilterKind): Expression[] {
  const name = String(f.name);
  const given = (p: string, test: Expression): Expression =>
    paren(binaryExpr(binaryExpr(nameRef(p), "==", nullLit()), "or", test));
  if (kind === "several")
    return [
      given(name, memberAccess(nameRef(name), "contains", { call: true, args: [column(name)] })),
    ];
  if (kind === "one") return [given(name, binaryExpr(column(name), "==", nameRef(name)))];
  const type = primitiveOf(f.type)!;
  const [from, to] = rangeParams(name, type);
  return [
    given(from, binaryExpr(column(name), ">=", nameRef(from))),
    given(to, binaryExpr(column(name), type === "datetime" ? "<" : "<=", nameRef(to))),
  ];
}

/** Why a list cannot name a field. */
const REFUSED = {
  unknown: (p: Refused) =>
    diagMessage("loom.scaffold-list-field#unknown", {
      aggregate: p.aggregate,
      name: p.name,
      arg: p.arg,
    }),
  twice: (p: Refused) =>
    diagMessage("loom.scaffold-list-field#twice", { name: p.name, arg: p.arg }),
  hidden: (p: Refused) =>
    diagMessage("loom.scaffold-list-field#hidden", {
      aggregate: p.aggregate,
      name: p.name,
      arg: p.arg,
    }),
  classified: (p: Refused) =>
    diagMessage("loom.scaffold-list-field#classified", {
      aggregate: p.aggregate,
      name: p.name,
      arg: p.arg,
    }),
  unserved: (p: Refused) =>
    diagMessage("loom.scaffold-list-field#unserved", {
      aggregate: p.aggregate,
      name: p.name,
      arg: p.arg,
    }),
  token: (p: Refused) =>
    diagMessage("loom.scaffold-list-field#token", { aggregate: p.aggregate, name: p.name }),
  text: (p: Refused) =>
    diagMessage("loom.scaffold-list-field#text", { aggregate: p.aggregate, name: p.name }),
  kind: (p: Refused) =>
    diagMessage("loom.scaffold-list-field#kind", { aggregate: p.aggregate, name: p.name }),
  name: (p: Refused) =>
    diagMessage("loom.scaffold-list-field#name", {
      aggregate: p.aggregate,
      name: p.name,
      given: p.given,
    }),
  untold: (p: Refused) =>
    diagMessage("loom.scaffold-list-field#untold", {
      aggregate: p.aggregate,
      name: p.name,
      arg: p.arg,
    }),
};
type Refused = { aggregate: string; name: string; arg: string; given?: string };

/** What a list is searched in and filtered by. */
export interface ListFilters {
  readonly search: readonly Property[];
  readonly filter: readonly { readonly field: Property; readonly kind: FilterKind }[];
}

const RESERVED: ReadonlySet<string> = new Set([...PAGING_CONTROLS, ...Object.values(PAGING_WIRE)]);

/** The fields of `agg` that `search` and `filters` name, or that qualify where one is a
 *  macro.  A named field that does not qualify is reported and left out; the macro passes
 *  over it. */
export function listFilters(
  agg: Aggregate,
  search: FieldsArg,
  filter: FieldsArg,
  report?: Report,
): ListFilters {
  // The list of an abstract base answers every row (`loom.repository-base-read`).
  if (agg.isAbstract) return { search: [], filter: [] };
  const fields = fieldsOf(agg);
  const refuse = (reason: keyof typeof REFUSED, name: string, arg: string, given?: string) => {
    report?.(
      "loom.scaffold-list-field",
      REFUSED[reason]({ aggregate: agg.name, name, arg, given }),
    );
    return undefined;
  };
  /** The listed fields that `qualifies` takes, each once. */
  const pick = (
    given: FieldsArg,
    arg: string,
    qualifies: (f: Property) => boolean,
    otherwise: "text" | "kind",
  ): Property[] => {
    if (given === undefined) return [];
    if (isCall(given))
      return [...fields.values()].filter(
        (f) =>
          !withheld(f) &&
          !neverVaries(f, fields) &&
          qualifies(f) &&
          !given.except.includes(String(f.name)),
      );
    return given.flatMap((name, i) => {
      const f = fields.get(name);
      if (!f) return refuse("unknown", name, arg) ?? [];
      if (given.indexOf(name) !== i) return refuse("twice", name, arg) ?? [];
      const why = withheld(f);
      if (why) return refuse(why, name, arg) ?? [];
      return qualifies(f) ? [f] : (refuse(otherwise, name, arg) ?? []);
    });
  };
  const searched = pick(search, "search", isSearchable, "text");
  const taken = new Set([...RESERVED, ...(searched.length > 0 ? [SEARCH_PARAM] : [])]);
  const filtered = pick(filter, "filters", (f) => filterKind(f) !== undefined, "kind").flatMap(
    (f) => {
      const kind = filterKind(f);
      // Also in a macro's list: a filter that is left out without a word would be missed.
      if (kind === undefined || kind === "untold")
        return refuse("untold", String(f.name), "filters") ?? [];
      const names = paramsOf(f, kind).map((p) => p.name);
      const clash = names.find((n) => taken.has(n));
      if (clash !== undefined) {
        if (!isCall(filter)) refuse("name", String(f.name), "filters", clash);
        return [];
      }
      for (const n of names) taken.add(n);
      return [{ field: f, kind }];
    },
  );
  return { search: searched, filter: filtered };
}

/** A field of the record a list is asked with. */
export interface ListParam {
  readonly name: string;
  readonly type: TypeRef;
  /** The aggregate's field it filters, where it has its type. */
  readonly of?: Property;
}

/** The record's fields a list with `filters` is asked with. */
function listParams(filters: ListFilters): ListParam[] {
  return [
    ...(filters.search.length > 0
      ? [{ name: SEARCH_PARAM, type: primType("string", { optional: true }) }]
      : []),
    ...filters.filter.flatMap(({ field: f, kind }) => paramsOf(f, kind)),
  ];
}

/** The value of `search:` / `filters:` as it is written: macros read the arguments of
 *  their own call, and a page asks for another's. */
function writtenFields(call: MacroCall, arg: "search" | "filters"): FieldsArg {
  const value = call.args.find((a) => a.name === arg)?.value;
  if (value && isMacroArgRefList(value)) return [...readArgRefs(value)];
  if (!value || !isMacroArgCall(value)) return undefined;
  const except = value.args.find((a) => a.name === "except")?.value;
  return {
    macro: value.name,
    except: except && isMacroArgRefList(except) ? [...readArgRefs(except)] : [],
  };
}

/** The fields the list of `agg` is asked with where `has handlers` writes its record,
 *  which it does after the pages are written. */
export function scaffoldedListParams(agg: Aggregate, ctx: BoundedContext): ListParam[] {
  const call = handlersCallOf(ctx, agg.name);
  return call
    ? listParams(listFilters(agg, writtenFields(call, "search"), writtenFields(call, "filters")))
    : [];
}

export const hasFilters = (f: ListFilters): boolean => f.search.length + f.filter.length > 0;

/** `ListTasksFilter` — the criterion of the list `ListTasks`. */
export const listFilterName = (listHandler: string): string => `${listHandler}Filter`;

/** The record `record` and the criterion of a list with `filters`, and the criterion
 *  applied to the handler's parameter `from`. */
export function listFilterDecls(
  agg: Aggregate,
  listHandler: string,
  record: string,
  filters: ListFilters,
  from: string,
): {
  record: ReturnType<typeof query>;
  criterion: ReturnType<typeof criterionDecl>;
  applied: Expression;
} {
  const params = (): ListParam[] => listParams(filters);
  const conditions = [
    ...(filters.search.length > 0
      ? [
          callChain(MATCHES_FN, [
            nameRef(SEARCH_PARAM),
            ...filters.search.map((f) => column(String(f.name))),
          ]),
        ]
      : []),
    ...filters.filter.flatMap(({ field: f, kind }) => conditionsOf(f, kind)),
  ];
  const name = listFilterName(listHandler);
  return {
    record: query(
      record,
      params().map((p) => {
        const f = field(p.name, p.type);
        return p.of ? writtenFrom(f, p.of) : f;
      }),
    ),
    criterion: criterionDecl(
      name,
      params().map((p) => param(p.name, p.type)),
      agg.name,
      conditions.reduce((all, one) => binaryExpr(all, "and", one)),
    ),
    applied: callChain(
      name,
      params().map((p) => memberAccess(nameRef(from), p.name)),
    ),
  };
}

/** Whether a call with these arguments can stand: a written list is for one aggregate,
 *  and a macro in a `handlers(of: Task, …)` names the same one. */
export function checkListArgs(
  ctx: BoundedContext,
  of: { readonly $type: string; readonly name: string } | undefined,
  search: FieldsArg,
  filter: FieldsArg,
  report: Report,
): boolean {
  const aggregates = of
    ? [of as Aggregate]
    : ctx.members.filter(isAggregate).filter((a) => !a.isAbstract);
  const check = (arg: "search" | "filters", given: FieldsArg): boolean => {
    if (given === undefined) return true;
    const refuse = (message: string): false => {
      report?.("loom.scaffold-list-of", message);
      return false;
    };
    if (of && of.$type !== "Aggregate")
      return refuse(diagMessage("loom.scaffold-list-of#not-aggregate", { arg, name: of.name }));
    if (of && (of as Aggregate).isAbstract)
      return refuse(diagMessage("loom.scaffold-list-of#abstract", { arg, name: of.name }));
    if (!isCall(given))
      return of
        ? true
        : refuse(
            diagMessage("loom.scaffold-list-of", {
              arg,
              macro: arg === "search" ? "searchFields" : "filterFields",
              context: ctx.name,
            }),
          );
    const { macro } = given;
    if (!of && given.of)
      return refuse(diagMessage("loom.scaffold-list-of#names-one", { macro, given: given.of }));
    if (of && given.of !== of.name)
      return refuse(
        diagMessage("loom.scaffold-list-of#names-none", { macro, name: of.name, given: given.of }),
      );
    const all: FieldsCall = { ...given, except: [] };
    const untold = (a: Aggregate) =>
      [...fieldsOf(a).values()]
        .filter((f) => filterKind(f) === "untold")
        .map((f) => String(f.name));
    const names = new Set(
      aggregates.flatMap((a) => [
        ...listedNames(a, arg, all),
        ...(arg === "filters" ? untold(a) : []),
      ]),
    );
    for (const name of given.except)
      if (!names.has(name))
        report?.(
          "loom.scaffold-list-field",
          diagMessage("loom.scaffold-list-field#except", { aggregate: of?.name, name, arg }),
        );
    return true;
  };
  // Both are judged, so that one build says all that is wrong.
  return [check("search", search), check("filters", filter)].every((ok) => ok);
}

/** The names `searchFields` / `filterFields` stands for in the list `arg` of `agg`. */
function listedNames(agg: Aggregate, arg: "search" | "filters", call: FieldsCall): string[] {
  const { search, filter } =
    arg === "search" ? listFilters(agg, call, undefined) : listFilters(agg, undefined, call);
  return [...search, ...filter.map((f) => f.field)].map((f) => String(f.name));
}

/** The names of `listedNames` beside the other list of the same call: a filter whose
 *  parameter the search takes is left out. */
export function writtenNames(
  agg: Aggregate,
  arg: "search" | "filters",
  args: { readonly search?: FieldsArg; readonly filters?: FieldsArg },
): string[] {
  const { search, filter } = listFilters(agg, args.search, args.filters);
  return (arg === "search" ? search : filter.map((f) => f.field)).map((f) => String(f.name));
}

/** The macro `given` for `agg` alone, as `unfold` writes it. */
export function fieldsCallFor(
  agg: Aggregate,
  arg: "search" | "filters",
  given: FieldsArg,
): FieldsCall | undefined {
  if (!isCall(given) || agg.isAbstract) return undefined;
  const names = listedNames(agg, arg, { ...given, except: [] });
  return { ...given, of: agg.name, except: given.except.filter((n) => names.includes(n)) };
}
