// The base name of an operation's handler and request record.  A multi-word
// operation is named by itself (`Order.addLine` → `AddLine`) when that name is
// unambiguous across the project; otherwise, and for a one-word operation, the
// aggregate qualifies it (`ConfirmOrder`, `AddLineOrder`).  The scope is the
// whole project because one OpenAPI document can carry several apis, and the
// handler name is the operationId.

import type { AstNode } from "langium";
import { contextMembers } from "../../../language/builtin-libraries.js";
import { composedFor, contextsAmong, declarationsIn } from "../../../language/composed-roots.js";
import { headerCalls } from "../../../language/decl-header.js";
import {
  type Aggregate,
  type BoundedContext,
  isAggregate,
  isApi,
  isBoundedContext,
  isCommandHandler,
  isCreate,
  isIdType,
  isMacroArgRef,
  isModel,
  isOperation,
  isPayloadDecl,
  type MacroCall,
  type Model,
} from "../../../language/generated/ast.js";
import { originOf } from "../../../language/macro-origin.js";
import { takesCommand } from "../../../language/served-operation.js";
import { plural, upperFirst } from "../../../util/naming.js";
import { BUILTIN_MULTI_WORD_OPERATIONS } from "../builtin-operation-names.js";

/** The files a project's names are unique over, per root document, while its macros
 *  expand.  Gone afterwards: each root would keep the former roots of the files it read
 *  alive, and those the ones before them. */
const projectRoots = new WeakMap<Model, readonly Model[]>();

export function setNamingScope(model: Model, roots: readonly Model[]): void {
  projectRoots.set(model, roots);
}

export function clearNamingScope(model: Model): void {
  projectRoots.delete(model);
}

/** The files of the project `root` belongs to, itself last. */
export const scopeOf = (root: Model): readonly Model[] =>
  projectRoots.get(root) ?? [...composedFor(root), root];

/** An operation named like one the built-in macros write (`has softDelete`)
 *  keeps the aggregate: models put it on several aggregates, so its short name
 *  would not last.  Keyed on the name, so an unfolded macro keeps it. */
const BUILTIN_NAMES_KEEP_AGGREGATE = true;

const isMultiWord = (name: string): boolean => /[a-z0-9][A-Z]|_[A-Za-z0-9]/.test(name);

function modelOf(node: AstNode): Model | undefined {
  let at: AstNode | undefined = node;
  while (at && !isModel(at)) at = at.$container;
  return at;
}

/** Whether `name` alone identifies the operation `opName` of `agg`. */
function isFree(name: string, opName: string, agg: Aggregate): boolean {
  const root = modelOf(agg);
  if (!root) return false;
  for (const model of scopeOf(root)) {
    for (const node of contextsAmong(model.members)) {
      for (const member of contextMembers(node)) {
        // A declaration the author wrote under this name keeps it.
        const own = (member as { name?: string }).name;
        if (own === name && originOf(member) === undefined) return false;
        if (!isAggregate(member)) continue;
        if (
          name === `Create${member.name}` ||
          name === `Destroy${member.name}` ||
          name === `Get${member.name}ById` ||
          name === `List${plural(member.name)}`
        ) {
          return false;
        }
        for (const m of member.members ?? []) {
          if (isCreate(m) && m.name && name === `${upperFirst(m.name)}${member.name}`) return false;
          if (!isOperation(m) || !takesCommand(m)) continue;
          const same = member.name === agg.name && m.name === opName;
          if (same) continue;
          // Another operation of this name, or one whose qualified name is it.
          if (upperFirst(m.name) === name) return false;
          if (`${upperFirst(m.name)}${member.name}` === name) return false;
        }
      }
    }
  }
  return true;
}

/** The declaration each `handlers` of `ctx`'s header is for, by name; `undefined` stands
 *  for `has handlers` with no `of:`, which is for all of them. */
export function handlersCalls(ctx: BoundedContext): (string | undefined)[] {
  return headerCalls(ctx.header)
    .filter((c) => c.name === "handlers")
    .map(handledName);
}

/** The declaration a `handlers(of: …)` call names. */
function handledName(call: MacroCall): string | undefined {
  const of = call.args.find((a) => a.name === "of")?.value;
  return of && isMacroArgRef(of) ? of.ref.split(".").pop() : undefined;
}

/** Whether `ctx` asks for a search or filters on the list of its aggregate `name`. */
export const filtersList = (ctx: BoundedContext, name: string): boolean =>
  headerCalls(ctx.header).some(
    (c) =>
      c.name === "handlers" &&
      [undefined, name].includes(handledName(c)) &&
      c.args.some((a) => a.name === "search" || a.name === "filters"),
  );

/** The `handlers` call that writes the handlers of `name`: its own, else the one for all. */
export function handlersCallOf(ctx: BoundedContext, name: string): MacroCall | undefined {
  const calls = headerCalls(ctx.header).filter((c) => c.name === "handlers");
  return (
    calls.find((c) => handledName(c) === name) ?? calls.find((c) => handledName(c) === undefined)
  );
}

/** Whether a `handlers(of: <name>)` of `ctx` has written what it writes. */
export function hasWrittenHandlers(ctx: BoundedContext, name: string): boolean {
  return ctx.members.some((m) => {
    const origin = originOf(m);
    return origin?.macroName === "handlers" && handledName(origin.callNode as MacroCall) === name;
  });
}

/** Whether `ctx` says `has handlers` for its aggregate, workflow or projection `name`:
 *  `has handlers` for the whole context, or `has handlers(of: <name>)`. */
export function writesHandlers(ctx: BoundedContext, name: string): boolean {
  return handlersCalls(ctx).some((of) => of === undefined || of === name);
}

/** The aggregate whose id the record `name` of `ctx` carries as `id`, when the author
 *  wrote the record. */
export function recordSubject(ctx: BoundedContext, name: string): string | undefined {
  const record = ctx.members.find(
    (m) => isPayloadDecl(m) && m.name === name && originOf(m) === undefined,
  );
  const base =
    record && isPayloadDecl(record) && record.fields.find((f) => f.name === "id")?.type.base;
  return base && isIdType(base) ? base.target.$refText.split(".").pop() : undefined;
}

/** The names the source of `agg`'s context gives a handler of the operation, where the
 *  context does not say `has handlers` for it: an unfolded handler keeps the name it was
 *  written under, though the short name now has a declaration of the author's.  Only a
 *  handler whose record carries an id of `agg` acts on one.  Of two, one that a route of
 *  the author's sends has its place already. */
export function writtenNames(opName: string, agg: Aggregate): readonly string[] {
  const ctx = agg.$container;
  if (!isMultiWord(opName) || !isBoundedContext(ctx) || writesHandlers(ctx, agg.name)) return [];
  const short = upperFirst(opName);
  const names = [`${short}${upperFirst(agg.name)}`, short].filter(
    (name) =>
      ctx.members.some((m) => isCommandHandler(m) && m.name === name) &&
      recordSubject(ctx, name) === agg.name,
  );
  if (names.length < 2) return names;
  const unsent = names.filter((name) => !sentByAuthor(ctx, name));
  return unsent.length > 0 ? unsent : names;
}

/** Whether a route the author wrote sends `ctx`'s record `name`. */
function sentByAuthor(ctx: BoundedContext, name: string): boolean {
  const root = modelOf(ctx);
  if (!root) return false;
  return scopeOf(root).some((model) =>
    declarationsIn(model)
      .filter(isApi)
      .flatMap((api) => api.routes)
      .some(
        (r) =>
          originOf(r) === undefined &&
          r.sends?.record === name &&
          r.sends.context.$refText === ctx.name,
      ),
  );
}

export function operationBaseName(opName: string, agg: Aggregate): string {
  const short = upperFirst(opName);
  const written = writtenNames(opName, agg)[0];
  if (written) return written;
  if (
    isMultiWord(opName) &&
    !(BUILTIN_NAMES_KEEP_AGGREGATE && BUILTIN_MULTI_WORD_OPERATIONS.has(opName)) &&
    isFree(short, opName, agg)
  ) {
    return short;
  }
  return `${short}${upperFirst(agg.name)}`;
}
