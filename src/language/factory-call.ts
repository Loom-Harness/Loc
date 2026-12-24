// The argument mapping of an aggregate factory call `Agg.create(…)`.
//
// An aggregate's `create` is a lifecycle method, called like any other method
// in one of two shapes, and both mean one record keyed by field name — the
// factory's input on every backend:
//
//   Survey.create(e.ticket, e.note)            positional
//   Survey.create(ticket: e.ticket, note: n)   named
//
// The record form `Survey.create({ ticket: … })` leaked the create-command
// wire record into the domain language and is refused
// (`loom.create-record-form`, D-CREATE-CALL-STYLE).
//
// Positions bind to a signature, so a positional list is allowed only against
// an author-declared `create(a, b)`: it maps onto those parameters IN ORDER
// (they ARE the input's fields), and trailing ones may be left out — the
// missing-required-field gate decides whether that is allowed.  On an
// event-sourced aggregate the call runs the create action, so it always binds
// to the action's parameters.  An aggregate with no such signature (no
// declared `create`, a macro-emitted one) takes its writable properties minus the server-owned ones
// (`managed` / `token` / `internal`), and those are passed by name: property
// declaration order is no call signature, and reordering two properties must
// never silently swap two arguments.
//
// Shared by the phase-④ argument check (`validators/create-args.ts`), the
// field gates (`validators/builder-call.ts`) and the lowerings
// (`ir/lower/lower-workflow.ts`, `ir/lower/lower-expr.ts`), so the order the
// validator accepts is the order the lowering assigns.

import { type AstNode, AstUtils } from "langium";
import { FILTER_ORIGIN_TAG } from "../util/capability-tag.js";
import { UNIGNORABLE_STAMP_CAPABILITY } from "../util/unignorable-stamp.js";
import { builtinDecl } from "./builtin-libraries.js";
import {
  type Aggregate,
  type CallArg,
  type Create,
  type Expression,
  isAggregate,
  isAssignOrCallStmt,
  isBoundedContext,
  isCreate,
  isLValue,
  isMemberSuffix,
  isModel,
  isNameRef,
  isObjectLit,
  isObserveDecl,
  isPostfixChain,
  isProperty,
  isStampDecl,
  type LValue,
  type Parameter,
  type PostfixChain,
  type Property,
} from "./generated/ast.js";
import { originOf } from "./macro-origin.js";

/** The fields a factory call's `ignoring` clause hands to the caller: what the
 *  named capabilities (`ignoring *`: every one but `tenantOwned`) would have
 *  stamped on the aggregate.  Empty without a clause.  The AST reading of
 *  `importedStampFields` (`ir/plan/imported-stamps.ts`). */
export function ignoredStampFields(fc: FactoryCall): Set<string> {
  const fields = new Set<string>();
  if (!isPostfixChain(fc.chain)) return fields;
  const all = fc.chain.bypassAll === true;
  const named = new Set(fc.chain.bypass ?? []);
  if (!all && named.size === 0) return fields;
  // A capability's stamps are spliced onto the aggregate, or onto the context
  // that hosts it, tagged with the capability's name.
  const container = fc.agg.$container;
  const members: AstNode[] = [
    ...fc.agg.members,
    ...(isBoundedContext(container) ? container.members : []),
  ];
  for (const m of members) {
    if (!isStampDecl(m)) continue;
    const cap = (m as { [FILTER_ORIGIN_TAG]?: string })[FILTER_ORIGIN_TAG];
    if (!cap || cap === UNIGNORABLE_STAMP_CAPABILITY || !(all || named.has(cap))) continue;
    for (const a of m.assignments) fields.add(a.target.head);
  }
  return fields;
}

/** A factory call: the node it is written as, the aggregate it constructs and
 *  its argument list. */
export interface FactoryCall {
  chain: PostfixChain | LValue;
  agg: Aggregate;
  /** The call's arguments and the factory member it names (`create`, or an
   *  event-sourced aggregate's named create). */
  call: { args: readonly CallArg[]; member: string };
}

/** The member name of the unnamed factory call `Agg.create(…)`. */
const FACTORY_MEMBER = "create";

/** The named `create open(…)` of an event-sourced aggregate that `Agg.open(…)`
 *  calls.  An event-sourced aggregate has exactly one create (a second is
 *  `loom.event-sourced-multiple-creates`) and its one factory runs that action,
 *  so the named spelling and `Agg.create(…)` are one factory. */
export function namedEventLogCreate(agg: Aggregate, name: string): Create | undefined {
  if (agg.persistedAs !== "eventLog") return undefined;
  const c = agg.members.find((m) => isCreate(m) && m.name === name);
  return c && isCreate(c) ? c : undefined;
}

/** Whether `Agg.<member>(…)` is a factory call: `create`, or the name of the
 *  event-sourced aggregate's named create. */
export function isFactoryMember(agg: Aggregate, member: string): boolean {
  return member === FACTORY_MEMBER || namedEventLogCreate(agg, member) !== undefined;
}

const SERVER_OWNED: ReadonlySet<string> = new Set(["managed", "token", "internal"]);

/** The parameters of the aggregate's unnamed `create(…)` when the author
 *  declares one with parameters: they ARE the create input.  A macro-emitted
 *  create (`has crud`) narrows nothing — the input stays the full writable
 *  field set, capability fields included.  On an event-sourced aggregate
 *  `X.create(…)` always runs the create action (every backend's event-sourced
 *  factory runs the action's body, which emits and folds the creation
 *  events), so its parameters are the input even when there are none. */
export function declaredCreateParams(
  agg: Aggregate,
  member: string = FACTORY_MEMBER,
): readonly Parameter[] | undefined {
  if (member !== FACTORY_MEMBER) return namedEventLogCreate(agg, member)?.params;
  const declared = agg.members.find((m) => isCreate(m) && !m.name);
  if (!declared || !isCreate(declared) || originOf(declared)) return undefined;
  if (agg.persistedAs === "eventLog") return declared.params;
  return declared.params.length === 0 ? undefined : declared.params;
}

/** The input field names a factory call's positional / named arguments bind
 *  to, in order. */
export function factoryInputNames(agg: Aggregate, member: string = FACTORY_MEMBER): string[] {
  const declared = declaredCreateParams(agg, member);
  if (declared) return declared.map((p) => p.name);
  return [...factoryInputFieldNames(agg), ...inputOnlyParamNames(agg, member)];
}

/** The canonical create's params that name no property: input only, carried
 *  into the create's body and never stored (`src/ir/plan/input-only-create.ts`
 *  is the IR twin; `loom.create-param-not-a-field` refuses one the body does
 *  not read).  A macro-written create (`has crud`) states the full field input,
 *  so its input-only params follow the fields. */
function inputOnlyParamNames(agg: Aggregate, member: string): string[] {
  if (member !== FACTORY_MEMBER || agg.persistedAs === "eventLog") return [];
  const create = agg.members.find((m) => isCreate(m) && !m.name);
  if (!create || !isCreate(create)) return [];
  const props = new Set(chainProperties(agg).map((p) => p.name));
  return create.params.map((p) => p.name).filter((n) => !props.has(n));
}

/** The properties an aggregate carries through its full `extends` chain,
 *  root-most ancestor first, a nearer declaration shadowing a like-named
 *  ancestor one — the merge the enrich pass applies to the IR's field list,
 *  so a concrete's factory takes its abstract base's fields exactly as every
 *  backend's emitted `create` does.  `seen` keeps a malformed `extends` cycle
 *  finite (the cycle itself is `loom.extends-cycle`). */
export function chainProperties(agg: Aggregate, seen: Set<Aggregate> = new Set()): Property[] {
  const own = agg.members.filter(isProperty);
  const base = agg.superType?.ref;
  if (!base || seen.has(agg)) return own;
  seen.add(agg);
  const ownNames = new Set(own.map((p) => p.name));
  return [...chainProperties(base, seen).filter((p) => !ownNames.has(p.name)), ...own];
}

/** The aggregate's client-writable properties, inherited ones included — its
 *  create input when it declares no `create(…)` parameters. */
export function factoryInputFieldNames(agg: Aggregate): string[] {
  const names: string[] = [];
  for (const m of chainProperties(agg)) {
    const access = typeof m.access === "string" ? m.access : "";
    if (!SERVER_OWNED.has(access)) names.push(m.name);
  }
  return names;
}

export type FactoryArgs =
  | { kind: "fields"; fields: { name: string; value: Expression }[] }
  | { kind: "mixed" }
  | { kind: "positional-without-create"; inputs: readonly string[] }
  | { kind: "arity"; given: number; inputs: readonly string[] }
  | { kind: "unknown-name"; name: string; inputs: readonly string[] }
  | { kind: "duplicate"; name: string };

/** True for the retired record form: one positional object-literal argument. */
export function isRecordFormCreate(args: readonly CallArg[]): boolean {
  const only = args.length === 1 ? args[0] : undefined;
  return !!only && !only.name && isObjectLit(only.value);
}

/** The aggregate an `Agg.create(…)` chain constructs, with its argument
 *  list, or `undefined` when the chain is no factory call: `api.orders.create(…)`
 *  in a `test e2e` body has a member receiver, and a name that is no aggregate
 *  calls some other `create`.  The enclosing context's aggregates win; a body
 *  outside any context resolves model-wide.  An `observe` body's
 *  `Agg.create(…)` statement is one too (`observerAppendCallOf`). */
export function factoryCallOf(node: AstNode): FactoryCall | undefined {
  const append = observerAppendCallOf(node);
  if (append) return append;
  if (!isPostfixChain(node) || !isNameRef(node.head)) return undefined;
  const first = node.suffixes[0];
  if (!first || !isMemberSuffix(first) || !first.call) return undefined;
  const agg = aggregateNamed(node, node.head.name);
  return agg && isFactoryMember(agg, first.member) ? { chain: node, agg, call: first } : undefined;
}

/** `Agg.create(…)` written as a statement of an `observe` body: the row the
 *  observed save appends (the `append` statement).  `undefined` for any other
 *  node, and for a name that is no aggregate. */
export function observerAppendCallOf(node: AstNode): FactoryCall | undefined {
  if (!isLValue(node) || node.thisRef || !node.call) return undefined;
  if (node.tail.length !== 1 || node.tail[0] !== FACTORY_MEMBER) return undefined;
  if (!isAssignOrCallStmt(node.$container) || node.$container.op) return undefined;
  if (!AstUtils.getContainerOfType(node, isObserveDecl)) return undefined;
  const agg = aggregateNamed(node, node.head);
  return agg ? { chain: node, agg, call: { args: node.args, member: FACTORY_MEMBER } } : undefined;
}

/** The aggregate `name` names from `node`: the enclosing context's, then a
 *  built-in one the context sees (`AuditEntry`), else (outside any context)
 *  the model's. */
function aggregateNamed(node: AstNode, name: string): Aggregate | undefined {
  const ctx = AstUtils.getContainerOfType(node, isBoundedContext);
  const local = ctx?.members.find((m) => isAggregate(m) && m.name === name);
  if (local && isAggregate(local)) return local;
  const builtin = builtinDecl(name, node);
  if (builtin && isAggregate(builtin)) return builtin;
  if (ctx) return undefined;
  const model = AstUtils.getContainerOfType(node, isModel);
  if (!model) return undefined;
  for (const c of AstUtils.streamAllContents(model)) {
    if (!isBoundedContext(c)) continue;
    const agg = c.members.find((m) => isAggregate(m) && m.name === name);
    if (agg && isAggregate(agg)) return agg;
  }
  return undefined;
}

/** Map a factory call's positional / named arguments onto field names. */
export function factoryArgs(
  agg: Aggregate,
  args: readonly CallArg[],
  member: string = FACTORY_MEMBER,
): FactoryArgs {
  const inputs = factoryInputNames(agg, member);
  const named = args.filter((a) => a.name);
  if (named.length > 0 && named.length < args.length) return { kind: "mixed" };
  if (named.length === 0) {
    if (args.length > 0 && !declaredCreateParams(agg, member)) {
      return { kind: "positional-without-create", inputs };
    }
    if (args.length > inputs.length) return { kind: "arity", given: args.length, inputs };
    return { kind: "fields", fields: args.map((a, i) => ({ name: inputs[i]!, value: a.value })) };
  }
  const seen = new Set<string>();
  const fields: { name: string; value: Expression }[] = [];
  for (const a of args) {
    const name = String(a.name);
    if (!inputs.includes(name)) return { kind: "unknown-name", name, inputs };
    if (seen.has(name)) return { kind: "duplicate", name };
    seen.add(name);
    fields.push({ name, value: a.value });
  }
  // Named arguments keep the order they are written in: they are evaluated in
  // that order, and the record-form calls the codemod rewrote into named ones
  // must emit what they emitted before.  The record they build is keyed by
  // name, so the order is a rendering, never a binding.
  return { kind: "fields", fields };
}

/** The record a lowering builds for a factory call's arguments, or `undefined`
 *  when they name no record (the retired record form, a mixed or over-long
 *  argument list, a repeated name, positions with no declared signature — all
 *  refused at phase ④).  A named argument
 *  that is not an input still lands in the record under its own name: the
 *  phase-④ field gates refuse it at the call, and the IR checks read the same
 *  record the factory would have been handed. */
export function factoryRecordFields(
  agg: Aggregate,
  args: readonly CallArg[],
  member: string = FACTORY_MEMBER,
): { name: string; value: Expression }[] | undefined {
  if (isRecordFormCreate(args)) return undefined;
  const mapped = factoryArgs(agg, args, member);
  if (mapped.kind === "fields") return mapped.fields;
  if (mapped.kind !== "unknown-name") return undefined;
  return args.map((a) => ({ name: String(a.name), value: a.value }));
}
