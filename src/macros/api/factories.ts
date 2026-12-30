// AST node factories for macro authors.
//
// Every factory:
//   - Constructs a well-formed AST node matching the Langium
//     production for that kind.
//   - Wires `$container`/`$containerProperty`/`$containerIndex` on
//     child nodes (the expander will set the outer node's container
//     when it splices the result into the host).
//   - Tags the produced node with an `$origin` token derived from
//     the active macro call site, so validator diagnostics on the
//     synthesised node can be rendered against the user's source.
//
// Authors never construct AST nodes by hand.  If a node shape isn't
// here, add a factory — the surface is intentionally narrow.

import type {
  Aggregate,
  AggregateMember,
  ApiStatus,
  AssignOrCallStmt,
  BuilderCall,
  CallArg,
  CanExpr,
  CommandHandler,
  ContextMember,
  Create,
  Criterion,
  DeclHeader,
  DerivedProp,
  Destroy,
  EmitField,
  EmitStmt,
  EntityPartMember,
  EnumDecl,
  EnumValue,
  EventDecl,
  ExistsExpr,
  Expression,
  FieldAccess,
  ForStmt,
  HeaderItem,
  HttpMethod,
  IdRef,
  IdType,
  IfLetStmt,
  IfStmt,
  Invariant,
  LetStmt,
  LValue,
  MacroCall,
  MatchStmt,
  MemberSuffix,
  NamedDecl,
  NamedType,
  NameRef,
  NotFoundStmt,
  ObjectFieldInit,
  ObjectLit,
  ObserveDecl,
  ObserveEvent,
  OnDecl,
  Operation,
  Parameter,
  ParenExpr,
  PayloadDecl,
  PayloadKind,
  PolicyDecl,
  PolicyReadRule,
  PostfixChain,
  PreconditionStmt,
  PrimitiveType,
  Projection,
  ProjectionJoin,
  ProjectionMember,
  ProjectionSource,
  Property,
  QueryHandler,
  Repository,
  RequiresStmt,
  ReturnStmt,
  Route,
  SelfType,
  SendRhs,
  SendStmt,
  SendTarget,
  SensitivityClause,
  Statement,
  TypeAtom,
  TypeRef,
  UnaryExpr,
  WithStmt,
  Workflow,
  WorkflowCreateDecl,
} from "../../language/generated/ast.js";
import {
  isAggregate,
  isContainment,
  isDerivedProp,
  isEntityPart,
  isNamedType,
  isProperty,
  isRequiresStmt,
  isStampDecl,
  isSubdomain,
} from "../../language/generated/ast.js";
import { macroCreateNarrows, PRINCIPAL_REF_MARK } from "../../util/principal.js";
import { repoOpVerb } from "../../util/repository-contract.js";
import { ROW_VERSION_FIELD } from "../../util/row-version.js";
import {
  mkApiStatus,
  mkAppliedCapability,
  mkAssignOrCallStmt,
  mkAst,
  mkBuilderCall,
  mkBuilderEntry,
  mkCallArg,
  mkCallSuffix,
  mkCanExpr,
  mkCommandHandler,
  mkCreate,
  mkDecimalSize,
  mkDestroy,
  mkFilterDecl,
  mkIdType,
  mkIfLetStmt,
  mkLetStmt,
  mkLValue,
  mkMatchStmt,
  mkMemberSuffix,
  mkNamedType,
  mkNameRef,
  mkNotFoundStmt,
  mkNullLit,
  mkObjectFieldInit,
  mkObjectLit,
  mkOperation,
  mkParameter,
  mkPayloadDecl,
  mkPostfixChain,
  mkPrimitiveType,
  mkProjection,
  mkProjectionSelect,
  mkProperty,
  mkQueryHandler,
  mkRecordRef,
  mkRequiresStmt,
  mkReturnStmt,
  mkRoute,
  mkSavePrecondition,
  mkSelfType,
  mkStampDecl,
  mkThisRef,
  mkTypeAtom,
  mkTypeRef,
  mkUnaryExpr,
  mkVariantStmtArm,
} from "./_mk.js";
import type { OriginToken } from "./define.js";
import {
  _currentOrigin,
  _setContainer,
  _tag,
  _withOrigin as _withOriginInternal,
  ORIGIN_PROP as ORIGIN_PROP_INTERNAL,
  originOf as originOfInternal,
} from "./factories-internals.js";

// ---------------------------------------------------------------------------
// Origin tagging — implementation lives in `factories-internals.ts` so the
// active-origin slot is a single shared cell across both this file and
// `ui-factories.ts`.  Re-exported here so `originOf` / `ORIGIN_PROP` /
// `_withOrigin` stay importable from either module.
// ---------------------------------------------------------------------------

export const ORIGIN_PROP = ORIGIN_PROP_INTERNAL;
export const originOf = originOfInternal;
export const _withOrigin = _withOriginInternal;

const currentOrigin = _currentOrigin;
const tag = _tag;
const setContainer = _setContainer;

// ---------------------------------------------------------------------------
// Type-reference factories
// ---------------------------------------------------------------------------

/** The size arguments of a primitive as written, to rebuild it with. */
export const sizeArgs = (base: PrimitiveType): { name?: string; value: number }[] =>
  base.size.map((a) =>
    a.name === undefined ? { value: a.value } : { name: a.name, value: a.value },
  );

/** A primitive type reference: `string`, `int`, `datetime`, etc.
 * Wraps the primitive in a `TypeRef` envelope as the parser does. */
export function primType(
  name:
    | "bool"
    | "date"
    | "datetime"
    | "decimal"
    | "guid"
    | "int"
    | "long"
    | "money"
    | "string"
    /** The built-in record a history read answers. */
    | "AuditEntry",
  opts: {
    array?: boolean;
    optional?: boolean;
    paged?: boolean;
    /** The size of a `decimal(p, s)`: its precision and its scale. */
    size?: readonly { name?: string; value: number }[];
  } = {},
): TypeRef {
  const origin = currentOrigin();
  const prim: PrimitiveType = tag(
    mkPrimitiveType({ $type: "PrimitiveType", name, size: [] }),
    origin,
  );
  for (const arg of opts.size ?? []) {
    const size = tag(mkDecimalSize({ $type: "DecimalSize", ...arg }), origin);
    setContainer(size, prim, "size", prim.size.length);
    prim.size.push(size);
  }
  const ref: TypeRef = tag(
    mkTypeRef({
      $type: "TypeRef",
      base: prim,
      ctors: opts.paged ? ["paged"] : [],
      alternatives: [],
      array: opts.array ?? false,
      optional: opts.optional ?? false,
    }),
    origin,
  );
  setContainer(prim, ref, "base");
  return ref;
}

/** An `Id<Target>` type reference.  `targetName` resolves through
 * Langium's standard cross-reference machinery once linked. */
export function idRef(
  targetName: string,
  opts: { array?: boolean; optional?: boolean } = {},
): TypeRef {
  const origin = currentOrigin();
  const idType: IdType = tag(
    mkIdType({
      $type: "IdType",
      target: makeRef<NamedDecl>(targetName),
    }),
    origin,
  );
  const ref: TypeRef = tag(
    mkTypeRef({
      $type: "TypeRef",
      base: idType,
      ctors: [],
      alternatives: [],
      array: opts.array ?? false,
      optional: opts.optional ?? false,
    }),
    origin,
  );
  setContainer(idType, ref, "base");
  return ref;
}

/** A `Self id` type reference — the anchored self-type
 * (typed-capabilities.md): inside a capability it denotes an id-ref to
 * whatever aggregate carries the capability.  The macro expander's
 * `resolveSelfTypes` rewrites the `SelfType` base to the host aggregate's
 * `IdType` at splice time (`src/macros/expander.ts`), so a capability field
 * `parent: Self id?` becomes `parent: <Host> id?` — a self-FK.  Only
 * meaningful in a capability body; a `Self` elsewhere is
 * `loom.self-outside-capability`. */
export function selfRef(opts: { array?: boolean; optional?: boolean } = {}): TypeRef {
  const origin = currentOrigin();
  const self: SelfType = tag(mkSelfType({ $type: "SelfType", selfRef: true }), origin);
  const ref: TypeRef = tag(
    mkTypeRef({
      $type: "TypeRef",
      base: self,
      ctors: [],
      alternatives: [],
      array: opts.array ?? false,
      optional: opts.optional ?? false,
    }),
    origin,
  );
  setContainer(self, ref, "base");
  return ref;
}

/** A bare named-type reference: `Money`, `OrderStatus`.  Pass `paged: true`
 * for the ML-postfix generic instantiation `<Name> paged` — the wire carrier
 * `pagedHandler`'s queryHandler declares as its return (`Order paged`), a
 * `TypeRef` with a single `paged` `GenericCtor`. */
export function namedType(
  targetName: string,
  opts: { array?: boolean; optional?: boolean; paged?: boolean } = {},
): TypeRef {
  const origin = currentOrigin();
  const nt: NamedType = tag(
    mkNamedType({ $type: "NamedType", target: makeRef<NamedDecl>(targetName) }),
    origin,
  );
  const ref: TypeRef = tag(
    mkTypeRef({
      $type: "TypeRef",
      base: nt,
      ctors: opts.paged ? ["paged"] : [],
      alternatives: [],
      array: opts.array ?? false,
      optional: opts.optional ?? false,
    }),
    origin,
  );
  setContainer(nt, ref, "base");
  return ref;
}

// ---------------------------------------------------------------------------
// Aggregate-member factories
// ---------------------------------------------------------------------------

/** A property declaration on an aggregate, entity part, value
 * object, etc.  Lives inside the aggregate body once the expander
 * splices it in.
 *
 * `opts.access` sets the field's role for input-shaping and API
 * exposure (see `FieldAccess` in `src/language/ddd.langium` and the
 * resolution rules in `src/ir/enrich/enrichments.ts`).  Trait macros that
 * contribute server-owned fields should set this — e.g. `timestamped` / `attributed`
 * passes `access: "managed"` for `createdAt`/`updatedAt`; `softDeletable`
 * passes `access: "internal"` for `isDeleted`. */
export function field(
  name: string,
  type: TypeRef,
  opts: {
    provenanced?: boolean;
    access?: FieldAccess;
    default?: Expression;
    /** `sensitive(<tags…>) of <subject>`: the classification tags, and the
     *  reference that names whose data it is, or `this` for the row itself. */
    sensitive?: { readonly tags: readonly string[]; readonly of: string };
    /** The `mask unless <expr>` read mask. */
    maskUnless?: Expression;
  } = {},
): Property {
  const origin = currentOrigin();
  const sensitivity: SensitivityClause | undefined = opts.sensitive
    ? tag(
        mkAst<SensitivityClause>({
          $type: "SensitivityClause",
          tags: [...opts.sensitive.tags],
          subject: opts.sensitive.of,
        }),
        origin,
      )
    : undefined;
  const prop: Property = tag(
    mkProperty({
      $type: "Property",
      name,
      type,
      provenanced: opts.provenanced ?? false,
      unchecked: false,
      ...(opts.access ? { access: opts.access } : {}),
      ...(sensitivity ? { sensitivity } : {}),
      ...(opts.default ? { default: opts.default } : {}),
      ...(opts.maskUnless ? { maskUnless: opts.maskUnless } : {}),
    }),
    origin,
  );
  setContainer(type, prop, "type");
  if (sensitivity) setContainer(sensitivity, prop, "sensitivity");
  if (opts.maskUnless) setContainer(opts.maskUnless, prop, "maskUnless");
  // `field: T = <expr>` — wire the default expression's container triple so
  // Langium scope computation and lowering (`lower-members.ts` reads
  // `p.default`) see a well-formed subtree.
  if (opts.default) setContainer(opts.default, prop, "default");
  return prop;
}

/** A parameter on an operation. */
export function param(name: string, type: TypeRef): Parameter {
  const origin = currentOrigin();
  const p: Parameter = tag(mkParameter({ $type: "Parameter", name, type }), origin);
  setContainer(type, p, "type");
  return p;
}

/** Split a body's leading run of `requires` statements off as header gates:
 *  a gate lives in the declaration header (`loom.requires-in-body`), so a
 *  factory handed a body that starts with `requires` builds the header form.
 *  Each statement becomes one header clause, which lowers to the same leading
 *  `requires` it was. */
function headerGates(body: Statement[]): { gates: Expression[]; body: Statement[] } {
  let i = 0;
  while (i < body.length && isRequiresStmt(body[i])) i++;
  return {
    gates: body.slice(0, i).map((s) => (s as RequiresStmt).expr),
    body: body.slice(i),
  };
}

function attachGates(node: { $type: string }, gates: readonly Expression[]): void {
  gates.forEach((g, i) => {
    setContainer(g, node, "gates", i);
  });
}

/** An operation declaration.  `body` is a (possibly empty) array
 * of statements.  Trait macros that only need to declare operations
 * pass `body: []`; statement-building factories live alongside
 * `operation(...)` for macros that synthesise bodies. */
export function operation(
  name: string,
  params: Parameter[],
  rawBody: Statement[],
  opts: { private?: boolean; extern?: boolean } = {},
): Operation {
  const origin = currentOrigin();
  const split = headerGates(rawBody);
  const body = split.body;
  const op: Operation = tag(
    mkOperation({
      $type: "Operation",
      name,
      params,
      gates: split.gates,
      limits: [],
      body,
      private: opts.private ?? false,
      extern: opts.extern ?? false,
    }),
    origin,
  );
  params.forEach((p, i) => {
    setContainer(p, op, "params", i);
  });
  attachGates(op, split.gates);
  body.forEach((s, i) => {
    setContainer(s, op, "body", i);
  });
  return op;
}

/** A `create` lifecycle factory action.  Omit `name` for the
 * canonical (unnamed) create — the one that lowers to the bare
 * `POST /collection` route; pass a name for a secondary factory
 * (`create place(...)` → `POST /collection/place`).  Mirrors
 * `operation()` but builds a `Create` AST node. */
export function create(
  params: Parameter[],
  rawBody: Statement[],
  opts: { name?: string } = {},
): Create {
  const origin = currentOrigin();
  const split = headerGates(rawBody);
  const body = split.body;
  const node: Create = tag(
    mkCreate({
      $type: "Create",
      name: opts.name,
      params,
      gates: split.gates,
      limits: [],
      body,
      // The callable modifier surface is uniform since M-T5.21 (one
      // `CallableSigModifiers` fragment at every site), so a macro-built node
      // states the whole set explicitly, at the defaults it already had.
      private: false,
      extern: false,
    }),
    origin,
  );
  params.forEach((p, i) => {
    setContainer(p, node, "params", i);
  });
  attachGates(node, split.gates);
  body.forEach((s, i) => {
    setContainer(s, node, "body", i);
  });
  return node;
}

/** A `destroy` lifecycle terminator action.  Omit `name` for the
 * canonical destroy (`DELETE /collection/{id}`); the empty-body
 * form is the conventional hard delete — the backend wires the
 * actual removal.  Mirrors `operation()` but builds a `Destroy`
 * AST node. */
export function destroy(
  rawBody: Statement[] = [],
  opts: { name?: string; params?: Parameter[] } = {},
): Destroy {
  const origin = currentOrigin();
  const params = opts.params ?? [];
  const split = headerGates(rawBody);
  const body = split.body;
  const node: Destroy = tag(
    mkDestroy({
      $type: "Destroy",
      name: opts.name,
      params,
      gates: split.gates,
      limits: [],
      body,
      private: false,
      extern: false,
    }),
    origin,
  );
  params.forEach((p, i) => {
    setContainer(p, node, "params", i);
  });
  attachGates(node, split.gates);
  body.forEach((s, i) => {
    setContainer(s, node, "body", i);
  });
  return node;
}

// ---------------------------------------------------------------------------
// Expression + statement factories
// ---------------------------------------------------------------------------
//
// Macro authors construct operation bodies as arrays of Statement
// AST nodes.  The factory set is intentionally narrow: only the
// shapes the stdlib macros (crud first) actually need.  When a
// new macro needs a new statement/expression kind, add a focused
// factory here rather than letting authors construct nodes by hand
// — that's the only way origin metadata stays consistent across
// the synthesised subtree.

/** A bare `name` reference in an expression position.  Lowering
 * resolves it against the host's scope (params, fields, etc.)
 * just like a user-typed identifier. */
export function nameRef(name: string): NameRef {
  const origin = currentOrigin();
  return tag(mkNameRef({ $type: "NameRef", name }), origin);
}

/** The receiver of a read of `aggregate`'s rows: a reference to its repository,
 *  printed as the aggregate's own name, which is how a read is written. */
export function rowsOf(aggregate: string, repository: string): NameRef {
  return writtenAs(nameRef(repository), aggregate);
}

/** `<aggregate>.remove(<local>)`. */
export function removeRow(aggregate: string, repository: string, local: string): AssignOrCallStmt {
  const stmt = callStmt([repository, repoOpVerb("remove")], [nameRef(local)]);
  writtenAs(stmt.target, aggregate);
  return stmt;
}

/** `node`, printed with its head spelled `name`. */
function writtenAs<T extends NameRef | LValue>(node: T, name: string): T {
  (node as { $sourceName?: string }).$sourceName = name;
  return node;
}

/** A dotted member-access expression: `receiver.member`.  Used by
 * crud to build `input.subject` from `input` + "subject".  `args`
 * is the empty array (no call) for property access; pass `call: true`
 * + args to construct a method invocation.
 *
 * Post grammar-flatten this emits a `PostfixChain` whose head is the
 * receiver and whose single suffix is a `MemberSuffix` carrying the
 * member name (and the optional call payload). */
export function memberAccess(
  receiver: Expression,
  member: string,
  opts: {
    call?: boolean;
    args?: Expression[];
    /** Named arguments (`f(x: a, y: b)`), after any positional `args`. */
    namedArgs?: { name: string; value: Expression }[];
  } = {},
): PostfixChain {
  const origin = currentOrigin();
  const args: { name?: string; value: Expression }[] = [
    ...(opts.args ?? []).map((value) => ({ value })),
    ...(opts.namedArgs ?? []),
  ];
  const callArgs: CallArg[] = args.map((a) => {
    const node = tag(
      mkCallArg({ $type: "CallArg", value: a.value, ...(a.name ? { name: a.name } : {}) }),
      origin,
    );
    setContainer(a.value, node, "value");
    return node;
  });
  const suffix: MemberSuffix = tag(
    mkMemberSuffix({
      $type: "MemberSuffix",
      member,
      call: opts.call ?? false,
      args: callArgs,
      sorted: false,
      sort: [],
    }),
    origin,
  );
  callArgs.forEach((c, i) => {
    setContainer(c, suffix, "args", i);
  });
  // CHAINING flattens.  The parser reads `o.placedAt.startOfDay()` as ONE
  // `PostfixChain` — `head: NameRef(o)`, `suffixes: [.placedAt, .startOfDay()]`
  // — so a macro nesting `memberAccess(memberAccess(o, "placedAt"), …)` must
  // produce that shape, not a chain whose head is another chain.  A
  // chain-headed chain is a shape the parser never emits, and nothing
  // downstream reads it.
  if (receiver.$type === "PostfixChain") {
    const base = receiver as PostfixChain;
    setContainer(suffix, base, "suffixes", base.suffixes.length);
    base.suffixes.push(suffix);
    return base;
  }
  const chain: PostfixChain = tag(
    mkPostfixChain({
      $type: "PostfixChain",
      head: receiver,
      suffixes: [suffix],
      bypass: [],
      bypassAll: false,
    }),
    origin,
  );
  setContainer(receiver, chain, "head");
  setContainer(suffix, chain, "suffixes", 0);
  return chain;
}

/** A call on a declaration's name: `Head(args)`, a `PostfixChain` whose head
 *  is the name and whose first suffix is the call.  Chaining a member on it
 *  (`memberAccess(callChain("P", args), "all", { call: true })`) appends the
 *  member suffix, the shape the parser reads `P(a).all()` as. */
export function callChain(head: string, args: Expression[]): PostfixChain {
  const origin = currentOrigin();
  const callArgs: CallArg[] = args.map((value) => {
    const node = tag(mkCallArg({ $type: "CallArg", value }), origin);
    setContainer(value, node, "value");
    return node;
  });
  const suffix = tag(mkCallSuffix({ $type: "CallSuffix", args: callArgs }), origin);
  callArgs.forEach((c, i) => {
    setContainer(c, suffix, "args", i);
  });
  const receiver = nameRef(head);
  const chain: PostfixChain = tag(
    mkPostfixChain({
      $type: "PostfixChain",
      head: receiver,
      suffixes: [suffix],
      bypass: [],
      bypassAll: false,
    }),
    origin,
  );
  setContainer(receiver, chain, "head");
  setContainer(suffix, chain, "suffixes", 0);
  return chain;
}

/** An assignment statement: `target := value`.  `target` is a flat
 * dotted lvalue head (e.g. `subject` or `this.subject`); pass tail
 * segments via `parts` when the assignment is to a nested member.
 * `value` may be any Expression. */
export function assignStmt(targetName: string, value: Expression): AssignOrCallStmt {
  return assignStmtPath([targetName], value);
}

/** An assignment to a dotted path: `head.tail1.tail2 := value`. */
export function assignStmtPath(path: string[], value: Expression): AssignOrCallStmt {
  if (path.length === 0) throw new Error("assignStmtPath requires at least one segment");
  const origin = currentOrigin();
  const lv: LValue = tag(
    mkLValue({
      $type: "LValue",
      // Macro-built paths use the implicit (un-prefixed) spelling — a
      // synthesised assignment never shadows a parameter with the field it
      // fills, so it needs no explicit `this.`.
      thisRef: false,
      head: path[0]!,
      tail: path.slice(1),
      call: false,
      args: [],
    }),
    origin,
  );
  const stmt: AssignOrCallStmt = tag(
    mkAssignOrCallStmt({
      $type: "AssignOrCallStmt",
      target: lv,
      op: ":=",
      value,
    }),
    origin,
  );
  setContainer(lv, stmt, "target");
  setContainer(value, stmt, "value");
  return stmt;
}

/** A bare method-call statement: `head.tail1.tail2(args)`.  Unlike
 * `assignStmt`, this sets the LValue's `call` flag and carries argument
 * expressions — the statement is an invocation, not an assignment (grammar
 * `AssignOrCallStmt` with no mutation suffix).  Used to emit the op-call in a
 * generated `commandHandler` body (`o.cancel()`) and an observer's append
 * (`AuditEntry.create(kind: change, …)`, named arguments after positional). */
export function callStmt(
  path: string[],
  args: Expression[] = [],
  namedArgs: readonly { name: string; value: Expression }[] = [],
): AssignOrCallStmt {
  if (path.length === 0) throw new Error("callStmt requires at least one path segment");
  const origin = currentOrigin();
  const lv: LValue = tag(
    mkLValue({
      $type: "LValue",
      thisRef: false,
      head: path[0]!,
      tail: path.slice(1),
      call: true,
      args: [
        ...args.map((value) => tag(mkCallArg({ $type: "CallArg", value }), origin)),
        ...namedArgs.map((a) =>
          tag(mkCallArg({ $type: "CallArg", name: a.name, value: a.value }), origin),
        ),
      ],
    }),
    origin,
  );
  lv.args.forEach((a, i) => {
    setContainer(a, lv, "args", i);
    setContainer(a.value, a, "value");
  });
  const stmt: AssignOrCallStmt = tag(
    mkAssignOrCallStmt({ $type: "AssignOrCallStmt", target: lv }),
    origin,
  );
  setContainer(lv, stmt, "target");
  return stmt;
}

/** A `let <name> = <expr>` binding statement.  `name` binds in the rest of
 * the enclosing body's scope (grammar `LetStmt`).  Used to load an aggregate
 * in a generated handler body (`let o = Orders.get(orderId)`). */
export function letStmt(name: string, expr: Expression): LetStmt {
  const origin = currentOrigin();
  const stmt: LetStmt = tag(mkLetStmt({ $type: "LetStmt", name, expr }), origin);
  setContainer(expr, stmt, "expr");
  return stmt;
}

/** A `requires <expr>` authorization gate statement (grammar `RequiresStmt`)
 * — the in-body 403 gate.  This is the ONLY surface a macro-emitted
 * aggregate `create` / `destroy` has for a gate: neither carries a header
 * `requires` clause, so the gate has to be the first statement of the body
 * the macro owns.  `crud(requires: <Policy>)` builds
 * `requires <Policy>()` with it; the lowerer inlines the named policy
 * function exactly as it would for a hand-written gate. */
export function requiresStmt(expr: Expression): RequiresStmt {
  const origin = currentOrigin();
  const stmt: RequiresStmt = tag(mkRequiresStmt({ $type: "RequiresStmt", expr }), origin);
  setContainer(expr, stmt, "expr");
  return stmt;
}

/** A `return <expr>` statement (grammar `ReturnStmt`) — an operation /
 * handler's designed-in outcome. */
export function returnStmt(value: Expression): ReturnStmt {
  return answerStmt(false, value);
}

/** A `fail <expr>` statement (grammar `ReturnStmt`, `fail`) — the body answers
 * a declared `error`. */
export function failStmt(value: Expression): ReturnStmt {
  return answerStmt(true, value);
}

function answerStmt(fail: boolean, value: Expression): ReturnStmt {
  const origin = currentOrigin();
  const stmt: ReturnStmt = tag(mkReturnStmt({ $type: "ReturnStmt", fail, value }), origin);
  setContainer(value, stmt, "value");
  return stmt;
}

/** `if let <name> = <source> { then } else { else }` (grammar `IfLetStmt`) —
 * the single-row lookup that binds its hit in the then-branch. */
export function ifLetStmt(
  name: string,
  source: Expression,
  thenBody: Statement[],
  elseBody: Statement[],
): IfLetStmt {
  const origin = currentOrigin();
  const stmt: IfLetStmt = tag(
    mkIfLetStmt({ $type: "IfLetStmt", var: name, source, thenBody, elseBody }),
    origin,
  );
  setContainer(source, stmt, "source");
  thenBody.forEach((s, i) => {
    setContainer(s, stmt, "thenBody", i);
  });
  elseBody.forEach((s, i) => {
    setContainer(s, stmt, "elseBody", i);
  });
  return stmt;
}

/** One variant of a type as a `TypeAtom` — the shape a union alternative and a
 * statement-`match` arm's tag take.  Built from a factory-made `TypeRef` (whose
 * base re-links like any other) by moving its base into the atom. */
export function typeAtom(t: TypeRef): TypeAtom {
  const atom: TypeAtom = tag(
    mkTypeAtom({
      $type: "TypeAtom",
      base: t.base,
      ctors: [...t.ctors],
      array: t.array,
      optional: t.optional,
    }),
    currentOrigin(),
  );
  setContainer(t.base, atom, "base");
  return atom;
}

/** A statement `match <subject> { <Variant> <binding> => { body } … }` (grammar
 * `MatchStmt`): one arm per variant, each binding the narrowed subject. */
export function matchStmt(
  subject: Expression,
  arms: readonly { variant: TypeRef; binding?: string; body: Statement[] }[],
  elseBody: Statement[] = [],
): MatchStmt {
  const origin = currentOrigin();
  const varArms = arms.map((a) => {
    const varType = typeAtom(a.variant);
    const arm = tag(
      mkVariantStmtArm({
        $type: "VariantStmtArm",
        varType,
        absent: false,
        body: a.body,
        ...(a.binding !== undefined ? { binding: a.binding } : {}),
      }),
      origin,
    );
    setContainer(varType, arm, "varType");
    a.body.forEach((st, i) => {
      setContainer(st, arm, "body", i);
    });
    return arm;
  });
  const stmt: MatchStmt = tag(
    mkMatchStmt({ $type: "MatchStmt", subject, varArms, elseBody }),
    origin,
  );
  setContainer(subject, stmt, "subject");
  varArms.forEach((a, i) => {
    setContainer(a, stmt, "varArms", i);
  });
  elseBody.forEach((st, i) => {
    setContainer(st, stmt, "elseBody", i);
  });
  return stmt;
}

/** `notFound` / `notFound "<detail>"` (grammar `NotFoundStmt`) — ends a
 * workflow / handler body with the standard 404, its `detail` when given. */
export function notFoundStmt(detail?: string): NotFoundStmt {
  return tag(
    mkNotFoundStmt({ $type: "NotFoundStmt", ...(detail !== undefined ? { detail } : {}) }),
    currentOrigin(),
  );
}

// ---------------------------------------------------------------------------
// Application- + transport-layer factories — the `commandHandler` context
// member and the `route <METHOD> <PATH> send Context.Record` api binding
// (unfoldable-api-derivation.md, Layers 3-4).  Emitted by the `handlers`
// (context-targeted) and `routes` (api-targeted) stdlib macros.
// ---------------------------------------------------------------------------

/** An application-layer `commandHandler <name>(params) { body }` context member.
 * Mirrors `operation()` but builds a `CommandHandler` AST node (a top-level
 * context member, not an aggregate member).  `returnType` is omitted for the
 * common destroy-style / void handler. */
export function commandHandler(
  name: string,
  params: Parameter[],
  rawBody: Statement[],
  opts: { returnType?: TypeRef } = {},
): CommandHandler & ContextMember {
  const origin = currentOrigin();
  const split = headerGates(rawBody);
  const body = split.body;
  const node: CommandHandler = tag(
    mkCommandHandler({
      $type: "CommandHandler",
      name,
      private: false,
      extern: false,
      params,
      gates: split.gates,
      limits: [],
      body,
      ...(opts.returnType ? { returnType: opts.returnType } : {}),
    }),
    origin,
  );
  params.forEach((p, i) => {
    setContainer(p, node, "params", i);
  });
  attachGates(node, split.gates);
  body.forEach((s, i) => {
    setContainer(s, node, "body", i);
  });
  if (opts.returnType) setContainer(opts.returnType, node, "returnType");
  return node as CommandHandler & ContextMember;
}

/** An application-layer `queryHandler <name>(params): T { body }` context member.
 * The read-side twin of `commandHandler()` — grammar `QueryHandler` requires a
 * `returnType` (a query always produces a response), so it is not optional here.
 * Emitted by `handlers` for each aggregate `find` (and the canonical
 * get-by-id read). */
export function queryHandler(
  name: string,
  params: Parameter[],
  returnType: TypeRef,
  rawBody: Statement[],
): QueryHandler & ContextMember {
  const origin = currentOrigin();
  const split = headerGates(rawBody);
  const body = split.body;
  const node: QueryHandler = tag(
    mkQueryHandler({
      $type: "QueryHandler",
      name,
      private: false,
      extern: false,
      params,
      gates: split.gates,
      limits: [],
      returnType,
      body,
    }),
    origin,
  );
  params.forEach((p, i) => {
    setContainer(p, node, "params", i);
  });
  attachGates(node, split.gates);
  body.forEach((s, i) => {
    setContainer(s, node, "body", i);
  });
  setContainer(returnType, node, "returnType");
  return node as QueryHandler & ContextMember;
}

/** A SINGLETON query-time `projection <Name> { <fields> from <Source> as <alias>
 *  [where <criterion>] select <f> = <expr>, … }` — the whole-table read model of
 *  read-path-architecture.md rev. 8, whose motivating use is a dashboard total.
 *
 *  Singleton by construction: no `key`, so `isSingletonProjection` holds and the
 *  read returns ONE row.  The caller supplies already-built `Property` members
 *  (the declared row shape) and the `select` expressions; both are cross-checked
 *  by the ordinary validator, so a macro can't emit a row field no `select`
 *  fills (`loom.projection-fields-without-select`).  `gate` is the header
 *  `requires` — who may read the projection's endpoint. */
export function singletonProjection(
  name: string,
  source: string,
  alias: string,
  members: ProjectionMember[],
  selects: Array<{ field: string; expr: Expression }>,
  opts: { where?: Expression; groupBys?: Expression[]; gate?: Expression } = {},
): Projection & ContextMember {
  const origin = currentOrigin();
  // A `group by` turns the same node into the GROUPED read model (M-T4.2):
  // one row per distinct key instead of one for the whole table.
  const groupBys = opts.groupBys ?? [];
  const selectNodes = selects.map((s) =>
    tag(mkProjectionSelect({ $type: "ProjectionSelect", field: s.field, expr: s.expr }), origin),
  );
  const node: Projection = tag(
    mkProjection({
      $type: "Projection",
      name,
      params: [],
      members,
      joins: [],
      groupBys,
      selects: selectNodes,
      bypass: [],
      bypassAll: false,
      source: makeRef<ProjectionSource>(source) as Projection["source"],
      sourceAlias: alias,
      ...(opts.where ? { filter: opts.where } : {}),
      ...(opts.gate ? { gate: opts.gate } : {}),
    }),
    origin,
  );
  members.forEach((m, i) => {
    setContainer(m, node, "members", i);
  });
  selectNodes.forEach((sel, i) => {
    setContainer(sel, node, "selects", i);
    setContainer(sel.expr, sel, "expr");
  });
  groupBys.forEach((g, i) => {
    setContainer(g, node, "groupBys", i);
  });
  if (opts.where) setContainer(opts.where, node, "filter");
  if (opts.gate) setContainer(opts.gate, node, "gate");
  return node as Projection & ContextMember;
}

/** A query-time `projection <Name> { <fields> from <Source> as <alias> where
 *  <filter> ignoring <caps> join <Agg> as <a> on <idRef> select … }`, one row
 *  per source row.  The source and join targets are linkable refs, so lowering
 *  reads them through `.ref` as it does a parsed projection. */
export function queryProjection(
  name: string,
  members: Property[],
  source: { aggregate: string; alias: string; where: Expression; ignoring: string[] },
  joins: Array<{ aggregate: string; alias: string; on: Expression }>,
  selects: Array<{ field: string; expr: Expression }>,
  /** The header `requires` gate. */
  gate?: Expression,
): Projection & ContextMember {
  const origin = currentOrigin();
  const selectNodes = selects.map((s) =>
    tag(mkProjectionSelect({ $type: "ProjectionSelect", field: s.field, expr: s.expr }), origin),
  );
  const joinNodes = joins.map((j) =>
    tag(
      mkAst<ProjectionJoin>({
        $type: "ProjectionJoin",
        aggregate: linkableRef<Aggregate>(j.aggregate) as ProjectionJoin["aggregate"],
        alias: j.alias,
        idRef: j.on,
      }),
      origin,
    ),
  );
  const node: Projection = tag(
    mkProjection({
      $type: "Projection",
      name,
      params: [],
      members,
      joins: joinNodes,
      groupBys: [],
      selects: selectNodes,
      bypass: [...source.ignoring],
      bypassAll: false,
      source: linkableRef<ProjectionSource>(source.aggregate) as Projection["source"],
      sourceAlias: source.alias,
      filter: source.where,
      ...(gate ? { gate } : {}),
    }),
    origin,
  );
  if (gate) setContainer(gate, node, "gate");
  members.forEach((m, i) => {
    setContainer(m, node, "members", i);
  });
  joinNodes.forEach((j, i) => {
    setContainer(j, node, "joins", i);
    setContainer(j.idRef, j, "idRef");
  });
  selectNodes.forEach((sel, i) => {
    setContainer(sel, node, "selects", i);
    setContainer(sel.expr, sel, "expr");
  });
  setContainer(source.where, node, "filter");
  return node as Projection & ContextMember;
}

// ---------------------------------------------------------------------------
// Contract-record factories — `payload` / `response` / `command` / `query`
// PayloadDecl context members (M-T5.10, contract layer / payload-transport-
// layer.md P1).  Each is a flat record (`kind=<keyword> name '{' fields '}'`)
// the printer ejects verbatim, so `handlers` can splice a
// source-visible API contract alongside its handlers.  A `PayloadDecl`'s
// `$container` is `BoundedContext | Model`, so it splices as a context member
// exactly like `commandHandler` / `queryHandler`.
// ---------------------------------------------------------------------------

/** Build a flat-record `PayloadDecl` of the given `kind` from a field list.
 * The record form (no `variants`) — the P1 flat-field shape; the printer's
 * `printPayloadDecl` renders it as `<kind> <Name> { <fields> }`. */
function payloadDecl(
  kind: PayloadKind,
  name: string,
  fields: Property[],
): PayloadDecl & ContextMember {
  const origin = currentOrigin();
  const node: PayloadDecl = tag(
    mkPayloadDecl({
      $type: "PayloadDecl",
      published: false,
      kind,
      name,
      fields,
      variants: [],
    }),
    origin,
  );
  fields.forEach((f, i) => {
    setContainer(f, node, "fields", i);
  });
  return node as PayloadDecl & ContextMember;
}

/** A named union `payload <Name> = A or B or …` over declarations named by
 *  `variants` — each arm a bare named-type reference, re-linked like any other. */
export function namedUnionPayload(
  name: string,
  variants: readonly string[],
): PayloadDecl & ContextMember {
  const origin = currentOrigin();
  const atoms = variants.map((v) => typeAtom(namedType(v)));
  const node: PayloadDecl = tag(
    mkPayloadDecl({
      $type: "PayloadDecl",
      published: false,
      kind: "payload",
      name,
      fields: [],
      variants: atoms,
    }),
    origin,
  );
  atoms.forEach((a, i) => {
    setContainer(a, node, "variants", i);
  });
  return node as PayloadDecl & ContextMember;
}

/** A `payload <Name> { … }` record — the umbrella carrier kind. */
export function payload(name: string, fields: Property[]): PayloadDecl & ContextMember {
  return payloadDecl("payload", name, fields);
}

/** `error <name> { …fields }` — a typed error record. */
export function errorRecord(name: string, fields: Property[]): PayloadDecl & ContextMember {
  return payloadDecl("error", name, fields);
}

/** A `response <Name> { … }` record — an API read-projection contract
 * (the `<Agg>Response` shape `scaffoldResponse` derives via `apiReadFields`). */
export function response(name: string, fields: Property[]): PayloadDecl & ContextMember {
  return payloadDecl("response", name, fields);
}

/** A `command <Name> { … }` record — a write-request contract (the
 * create/operation input shape a `commandHandler` will later reference). */
export function command(name: string, fields: Property[]): PayloadDecl & ContextMember {
  return payloadDecl("command", name, fields);
}

/** A `query <Name> { … }` record — a read-request contract (the find /
 * get-by-id parameter shape a `queryHandler` will later reference). */
export function query(name: string, fields: Property[]): PayloadDecl & ContextMember {
  return payloadDecl("query", name, fields);
}

/** Rebuild a source field / param / return `TypeRef` as a fresh, macro-tagged
 * type.  The same factory-based reconstruction `handlers.cloneType`
 * uses: a hand-rolled `mk*` ref never re-links and silently lowers to `string`,
 * so a type of `Money` / `OrderStatus` / `X id` / `Order[]` must be rebuilt
 * through the `primType` / `idRef` / `namedType` factories to keep its resolved
 * type after splicing. */
export function cloneTypeRef(t: TypeRef): TypeRef {
  const head = cloneTypeHead(t);
  // A union result (`int or NotFound`) carries its tail as `TypeAtom`
  // alternatives; each is rebuilt the same way.
  t.alternatives.forEach((alt, i) => {
    const atom = typeAtom(cloneTypeHead(alt));
    head.alternatives.push(atom);
    setContainer(atom, head, "alternatives", i);
  });
  return head;
}

/** One `TypeRef` / `TypeAtom` head rebuilt through the factories, without its
 * union tail — a single variant of a union result. */
export function cloneTypeHead(t: TypeRef | TypeAtom): TypeRef {
  const opts = { array: !!t.array, optional: !!t.optional };
  const b = t.base;
  if (b.$type === "PrimitiveType") {
    return primType(b.name as Parameters<typeof primType>[0], { ...opts, size: sizeArgs(b) });
  }
  if (b.$type === "IdType") {
    const id = carryTarget(idRef(b.target.$refText, opts), b);
    // The principal mark is part of what the source type names.
    if (PRINCIPAL_REF_MARK in b) Object.assign(id.base, { [PRINCIPAL_REF_MARK]: true });
    return id;
  }
  return carryTarget(namedType((b as NamedType).target.$refText, opts), b as NamedType);
}

/** A cloned `Context.Name` type keeps the declaration its source names: the
 *  qualifier resolves where it was written, not from the clone's position.  A
 *  bare name is re-read by name from the clone, as every synthesised reference
 *  is.  The clone reads the source's reference on each access, never a copy of
 *  its target: a rebuild unlinks the source's reference and not the clone's, so
 *  a copy would outlive a declaration that was edited or removed. */
export function carryTarget(clone: TypeRef, source: IdType | NamedType): TypeRef {
  if (source.target.$refText.includes("."))
    (clone.base as IdType | NamedType).target = {
      $refText: source.target.$refText,
      get ref() {
        return source.target.ref;
      },
    } as never;
  return clone;
}

/**
 * Deep-copy an author-written expression so a macro can attach it somewhere
 * ELSE.
 *
 * A Langium AST node has exactly ONE `$container`, so re-using the author's
 * node would RE-PARENT it — the expression would move to the macro's page and
 * silently vanish from the declaration it was written on.  For a gate that is
 * the worst possible failure: the propagated copy would look right while the
 * original guard disappeared.
 *
 * Macros run at phase ② — BEFORE scope/link at ③ — so every cross-reference is
 * still just `$refText`; the copy is rebuilt unresolved (`makeRef`'s own shape)
 * and links normally alongside the original.  Langium bookkeeping (`$container`
 * / `$containerProperty` / `$containerIndex` / `$cstNode` / `$document`) is
 * dropped and re-derived for the copy's own children, so the clone carries no
 * span from the node it was copied from.
 *
 * Generic rather than per-kind (the way `cloneTypeRef` above is): `Expression`
 * spans 17 node kinds plus postfix suffixes, call args, lambdas and match arms,
 * and a hand-written arm per kind is a list that silently rots when the grammar
 * grows one — exactly the failure `print-completeness.test.ts` exists to stop
 * for the printers.
 */
export function cloneExpr<T extends Expression>(e: T): T {
  // The clone walks properties reflectively and returns the same node kind.
  return _cloneAstNode(e as unknown as Record<string, unknown>) as unknown as T;
}

/** True for a Langium cross-reference — `{ $refText, ref }` (see `makeRef`). */
function _isRefLike(v: Record<string, unknown>): boolean {
  return typeof v.$refText === "string";
}

function _cloneAstValue(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(_cloneAstValue);
  if (v === null || typeof v !== "object") return v;
  const o = v as Record<string, unknown>;
  // A cross-reference is rebuilt UNRESOLVED: copying a live `ref` would alias
  // the original's resolution and survive a later re-link.
  if (_isRefLike(o)) return { $refText: o.$refText as string, ref: undefined };
  if (typeof o.$type === "string") return _cloneAstNode(o);
  return { ...o };
}

function _cloneAstNode(node: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { $type: node.$type };
  for (const [k, v] of Object.entries(node)) {
    if (k.startsWith("$")) continue; // bookkeeping — re-derived below
    out[k] = _cloneAstValue(v);
  }
  _tag(out, _currentOrigin());
  for (const [k, v] of Object.entries(out)) {
    if (k.startsWith("$")) continue;
    if (Array.isArray(v)) {
      v.forEach((child, i) => {
        if (
          child &&
          typeof child === "object" &&
          typeof (child as Record<string, unknown>).$type === "string"
        ) {
          _setContainer(child, out, k, i);
        }
      });
    } else if (
      v &&
      typeof v === "object" &&
      typeof (v as Record<string, unknown>).$type === "string"
    ) {
      _setContainer(v, out, k);
    }
  }
  return out;
}

/** The AST twin of the IR read rows `responseWireFor` returns
 * (`src/ir/util/response-wire.ts`, over the extends-merged field list
 * `enrichments.ts` builds): the ordered field list an aggregate's
 * `<Agg>Response` read-projection carries.  Returns, IN wire order:
 *
 *   1. the aggregate's value properties — every ancestor's first (root-most
 *      base first, a nearer like-named field shadowing it, exactly the
 *      enrichment merge), then its own — whose `access` is NOT `internal` and
 *      NOT `secret` (the API-read access matrix).  The macro-added managed/token
 *      fields (`createdAt`, `rowVersion`) stay, exactly as in the wire shape;
 *      `tenantOwned`'s `tenantId` is `internal`, so the access filter drops it.
 *      A `provenanced` field keeps the flag, so the record lowers to the same
 *      `Provenanced<T>` carrier `responseWireFor` puts on the wire.
 *   2. one synthesized field per containment — an explicit `contains` or an
 *      inferred entity-typed property (`lines: Line[]`), interleaved in source
 *      order as `lowerContainments` does — typed `<Part>Response` (the sibling
 *      record `handlers` emits for the same part), array/optional
 *      matching the containment (`optional` only when single).
 *   3. one synthesized field per non-`inspect` `DerivedProp` (name + cloned type).
 *
 * Only declared FIELDS inherit (the enrichment merge does not carry an
 * ancestor's containments or derived getters), so steps 2–3 read the
 * aggregate's own members.
 *
 * NO `id` field is emitted (grammar-reserved as a `Property` name; the wire
 * shape's synthetic `id` row has no source-record analogue).  Each returned
 * field is a fresh `field(...)` node (not the aggregate's own `Property`, which
 * `setContainer` would reparent). */
export function apiReadFields(agg: Aggregate): readonly Property[] {
  // The counter `optimisticallyConcurrent` splices may land on the aggregate
  // after this context's `handlers` reads it (`expandModel` visits the context
  // first), so the read contract takes it from the declaration.  A member of
  // that name already there is not doubled.
  const members = agg.members ?? [];
  const hasVersion = members.some((m) => isProperty(m) && m.name === ROW_VERSION_FIELD);
  const trailing =
    declaresRowVersion(agg) && !hasVersion ? [field(ROW_VERSION_FIELD, primType("int"))] : [];
  return apiReadFieldsOf(
    members,
    trailing,
    entityPartNames(agg),
    inheritedProperties(agg),
    inheritedDerived(agg),
  );
}

/** Whether the aggregate, or the context around it, applies
 *  `optimisticallyConcurrent` to a row-stored aggregate. */
function declaresRowVersion(agg: Aggregate): boolean {
  if ((agg as { persistedAs?: string }).persistedAs === "eventLog") return false;
  const applies = (node: unknown): boolean =>
    (
      node as { header?: { items?: { call?: { name?: string } }[] } } | undefined
    )?.header?.items?.some((i) => i.call?.name === "optimisticallyConcurrent") ?? false;
  for (let n: unknown = agg; n; n = (n as { $container?: unknown }).$container) {
    if (applies(n)) return true;
  }
  return false;
}

/** The names of `agg`'s entity parts — the set an entity-typed property must
 * name to be an inferred containment.  Parts are aggregate-local, so the
 * aggregate's own part list decides it for the aggregate AND its parts. */
export function entityPartNames(agg: Aggregate): ReadonlySet<string> {
  return new Set((agg.members ?? []).filter(isEntityPart).map((p) => p.name));
}

/** True for a `contains`-less entity-typed property (`lines: Line[]`) — the
 * macro-phase twin of `isInferredContainment` (`src/language/containment.ts`),
 * keyed on the part NAME because cross-references are not linked yet. */
function isInferredContainmentByName(p: Property, partNames: ReadonlySet<string>): boolean {
  const t = p.type;
  if (!t || t.alternatives.length > 0 || t.ctors.length > 0) return false;
  return isNamedType(t.base) && partNames.has(t.base.target.$refText);
}

/** The containment `m` declares — an explicit `contains` or an inferred
 * entity-typed property — by part NAME, or `undefined` for any other member.
 * The macro-phase twin of `lowerContainments`'s per-member split. */
export function containmentOf(
  m: unknown,
  partNames: ReadonlySet<string>,
): { name: string; part: string; collection: boolean; optional: boolean } | undefined {
  if (isContainment(m)) {
    return {
      name: m.name,
      part: m.partType.$refText,
      collection: !!m.collection,
      optional: !!m.optional,
    };
  }
  if (isProperty(m) && isInferredContainmentByName(m, partNames) && isNamedType(m.type.base)) {
    return {
      name: m.name,
      part: m.type.base.target.$refText,
      collection: !!m.type.array,
      optional: !!m.type.optional,
    };
  }
  return undefined;
}

/** `agg`'s ancestors through its FULL `extends` chain, nearest first, resolved
 * within the aggregate's own context (the scope `enrichments.ts` merges over). */
function ancestorsOf(agg: Aggregate): Aggregate[] {
  const siblings = ((agg.$container as { members?: unknown[] } | undefined)?.members ?? []).filter(
    isAggregate,
  );
  const out: Aggregate[] = [];
  const seen = new Set([agg.name]);
  let name = agg.superType?.$refText;
  while (name && !seen.has(name)) {
    seen.add(name);
    const base = siblings.find((s) => s.name === name);
    if (!base) break;
    out.push(base);
    name = base.superType?.$refText;
  }
  return out;
}

/** The members `pick` takes from each ancestor, root-most ancestor first, minus
 * any name a nearer declaration (`agg` included) takes, as `shadows` counts it. */
function inheritedOf<M extends Property | DerivedProp>(
  agg: Aggregate,
  pick: (a: Aggregate) => M[],
  shadows: (a: Aggregate) => string[],
): M[] {
  const taken = new Set(shadows(agg));
  const out: M[] = [];
  for (const base of ancestorsOf(agg)) {
    out.unshift(...pick(base).filter((m) => !taken.has(String(m.name))));
    for (const n of shadows(base)) taken.add(n);
  }
  return out;
}

/** The value properties `agg` inherits, shadowed by a nearer property — the
 * field merge `enrichments.ts` applies to the IR. */
function inheritedProperties(agg: Aggregate): Property[] {
  const own = (a: Aggregate): Property[] => {
    const parts = entityPartNames(a);
    return (a.members ?? []).filter(
      (m): m is Property => isProperty(m) && !isInferredContainmentByName(m, parts),
    );
  };
  return inheritedOf(agg, own, (a) => own(a).map((p) => String(p.name)));
}

/** The `derived` getters `agg` inherits, shadowed by any nearer data member of
 * the name — the getter merge `enrichments.ts` applies to the IR. */
export function inheritedDerived(agg: Aggregate): DerivedProp[] {
  return inheritedOf(
    agg,
    (a) => (a.members ?? []).filter(isDerivedProp),
    (a) =>
      (a.members ?? []).flatMap((m) =>
        isProperty(m) || isContainment(m) || isDerivedProp(m) ? [String(m.name)] : [],
      ),
  );
}

/** The shared read-projection field walk for an aggregate OR an entity part
 * (`apiReadFields` wraps it for aggregates; `handlers` calls it directly
 * on a part's members).  A part has no synthetic `id` in its response body
 * either, so — like the aggregate case — no `id` field is emitted. */
export function apiReadFieldsOf(
  members: readonly (AggregateMember | EntityPartMember)[],
  // Extra property fields spliced right after the declared properties (step a)
  // and before containments — the wire-shape slot the macro-added `rowVersion`
  // token occupies (the read rows list it last among the value properties).
  trailingProps: readonly Property[] = [],
  // The owning aggregate's entity-part names, so an entity-typed property is
  // read as the containment it lowers to rather than as a value field.
  partNames: ReadonlySet<string> = new Set(),
  // Fields inherited through `extends`, already merged and shadow-filtered;
  // they lead the property slice exactly as in the enriched field list.
  inherited: readonly Property[] = [],
  // Getters inherited the same way; they lead the derived slice.
  derivedFromBase: readonly DerivedProp[] = [],
): Property[] {
  const out: Property[] = [];
  // (a) inherited then declared value properties, minus internal / secret.
  const props = [
    ...inherited,
    ...members.filter(
      (m): m is Property => isProperty(m) && !isInferredContainmentByName(m, partNames),
    ),
  ];
  for (const m of props) {
    const access = (m as { access?: FieldAccess }).access;
    if (access === "internal" || access === "secret") continue;
    out.push(field(m.name, cloneTypeRef(m.type), { provenanced: !!m.provenanced }));
  }
  out.push(...trailingProps);
  // (b) containments → `<Part>Response` (the sibling record), array/optional
  //     mirroring the wire shape's `containmentTypeFor` + optionality rule.
  for (const m of members) {
    const c = containmentOf(m, partNames);
    if (!c) continue;
    out.push(
      field(
        c.name,
        namedType(`${c.part}Response`, {
          array: c.collection,
          optional: c.optional && !c.collection,
        }),
      ),
    );
  }
  // (c) derived getters minus `inspect` (the debug-string hook kept off the wire).
  for (const m of [...derivedFromBase, ...members]) {
    if (!isDerivedProp(m)) continue;
    if (m.name === "inspect") continue;
    out.push(field(m.name, cloneTypeRef(m.type)));
  }
  return out;
}

/** An object literal expression: `{ field: <expr>, … }` (grammar `ObjectLit` /
 * `ObjectFieldInit`).  The single positional argument a factory call takes —
 * `<Agg>.create({ code: code, status: status })` — which lowers to a
 * `factory-let` (see `matchFactoryCall` in `lower-workflow.ts`).  Each entry's
 * `value` is any Expression (a bare `nameRef(field)` in the scaffold create
 * handler, threading the handler param of the same name into the field). */
export function objectLit(fields: { name: string; value: Expression }[]): ObjectLit {
  const origin = currentOrigin();
  const inits: ObjectFieldInit[] = fields.map((f) => {
    const node: ObjectFieldInit = tag(
      mkObjectFieldInit({ $type: "ObjectFieldInit", name: f.name, value: f.value }),
      origin,
    );
    setContainer(f.value, node, "value");
    return node;
  });
  const lit: ObjectLit = tag(mkObjectLit({ $type: "ObjectLit", fields: inits }), origin);
  inits.forEach((init, i) => {
    setContainer(init, lit, "fields", i);
  });
  return lit;
}

/** A record construction `Record { field: <expr>, … }` (grammar `BuilderCall`):
 *  the scaffolded permission query answers `CanResult { allowed: … }`.  An entry
 *  with no name is positional, as a walker primitive's children are. */
export function builderCall(
  type: string,
  fields: { name?: string; value: Expression }[],
): BuilderCall {
  const origin = currentOrigin();
  const entries = fields.map((f) => {
    const node = tag(
      mkBuilderEntry({
        $type: "BuilderEntry",
        value: f.value,
        ...(f.name === undefined ? {} : { name: f.name }),
      }),
      origin,
    );
    setContainer(f.value, node, "value");
    return node;
  });
  const call = tag(mkBuilderCall({ $type: "BuilderCall", type, entries }), origin);
  entries.forEach((e, i) => {
    setContainer(e, call, "entries", i);
  });
  return call;
}

/** A permission query `can <receiver>.<op>(args)` (grammar `CanExpr`). */
export function canExpr(
  receiver: string,
  op: string,
  args: { name: string; value: Expression }[] = [],
): CanExpr {
  const origin = currentOrigin();
  const recv = nameRef(receiver);
  const callArgs = args.map((a) => {
    const arg = tag(mkCallArg({ $type: "CallArg", ...a }), origin);
    setContainer(a.value, arg, "value");
    return arg;
  });
  const node = tag(mkCanExpr({ $type: "CanExpr", receiver: recv, op, args: callArgs }), origin);
  setContainer(recv, node, "receiver");
  callArgs.forEach((a, i) => {
    setContainer(a, node, "args", i);
  });
  return node;
}

/** A `route <METHOD> <PATH> send Context.Record` api-body binding: the
 * request carries the named `command` / `query` record, whose one handler
 * catches it.  Path placeholders, the query string (GET) and the JSON body
 * bind to the record's fields by name. */
export function sendRoute(
  method: HttpMethod,
  path: string,
  contextName: string,
  recordName: string,
): Route {
  const origin = currentOrigin();
  const sends = tag(
    mkRecordRef({
      $type: "RecordRef",
      context: makeRef<import("../../language/generated/ast.js").BoundedContext>(contextName),
      record: recordName,
    }),
    origin,
  );
  const node: Route = tag(
    mkRoute({ $type: "Route", method, path, sends, binds: [], replies: [] }),
    origin,
  );
  setContainer(sends, node, "sends");
  return node;
}

/** An api-body `httpStatus <Name> -> <code>` clause.  Written with a command
 * record's name it declares the success status of the route that sends it. */
export function httpStatus(name: string, code: number): ApiStatus {
  const origin = currentOrigin();
  return tag(mkApiStatus({ $type: "ApiStatus", error: name, code }), origin);
}

// ---------------------------------------------------------------------------
// Host introspection helpers
// ---------------------------------------------------------------------------
//
// Macros that need to inspect the host's existing members (crud
// reads `target.fields` to know what to assign) go through these
// helpers rather than reaching into the raw AST.  Keeps the API
// surface focused and lets us evolve the host representation
// without breaking macro authors.

/** Plain Property declarations on the aggregate (excludes
 * containments, derived props, operations, entity parts, tests).
 * Lists user-declared fields plus any fields contributed by other
 * macros that ran earlier — call order is the `with` clause's left-to-right
 * order. */
export function targetFields(target: Aggregate): readonly Property[] {
  return (target.members ?? []).filter(isProperty);
}

/** Every value property an instance of `target` holds: the ones it inherits
 * through `extends`, root-most first, then its own ({@link targetFields}). */
export function declaredProperties(target: Aggregate): readonly Property[] {
  return [...inheritedProperties(target), ...targetFields(target)];
}

/** Subset of {@link declaredProperties} suitable for use as `update`-operation
 * parameters.  Two filters compose:
 *
 *   1. **Origin tag** — exclude fields contributed by other macros.
 *      Catches macro-added bookkeeping (createdAt, isDeleted, etc.)
 *      regardless of whether those macros set an access modifier.
 *   2. **Access modifier** — exclude fields whose `access` puts them
 *      outside the editable update payload: `immutable` (create-only),
 *      `managed` (server-owned), `token` (echoed precondition like
 *      `id`/`rowVersion`), `internal` (never client-input).  `secret`
 *      STAYS — write-only fields belong IN update inputs (password
 *      changes etc.).
 *   3. **Stamp target** — exclude fields a visible `stamp onCreate` /
 *      `stamp onUpdate` assigns (aggregate-body or context-level): the
 *      server owns their value at persist time, so admitting them as
 *      update params would let the client overwrite a server-stamped
 *      column (often the very one a row-security `filter` reads).  The
 *      AST twin of enrichment's `promoteStampTargets` → `managed`
 *      promotion — that IR pass runs long after this macro has already
 *      baked the params into the `update` op, so the exclusion must
 *      happen here too.  Capability-spliced stamps need no handling:
 *      the splice runs after `with`-macros, so neither the capability's
 *      field nor its stamp exists when crud reads the host.
 *
 * The filters cover non-overlapping concerns: a user-declared
 * `slug: string immutable` is excluded by (2) alone; a macro-added
 * `createdAt: datetime` is excluded by (1) regardless of whether the
 * macro thought to set `access: "managed"`.
 *
 * Operation-specific name on purpose: a future `writableCreateFields`
 * will keep `immutable` (assignable on create) and exclude the
 * server-owned ones differently.  See the access-modifier matrix in
 * `src/ir/types/loom-ir.ts` (`FieldAccess`) for the canonical semantics. */
export function writableUpdateFields(target: Aggregate): readonly Property[] {
  const stamped = stampTargetNames(target);
  return declaredProperties(target).filter((f) => {
    if ((f as { [ORIGIN_PROP]?: OriginToken })[ORIGIN_PROP] !== undefined) return false;
    if (stamped.has(f.name)) return false;
    const access = (f as { access?: FieldAccess }).access;
    if (
      access === "immutable" ||
      access === "managed" ||
      access === "token" ||
      access === "internal"
    ) {
      return false;
    }
    return true;
  });
}

/** Field names targeted by `stamp onCreate` / `stamp onUpdate`
 * declarations visible at expansion time: the aggregate's own
 * `StampDecl` members plus the enclosing context's (context-level
 * stamps propagate to every aggregate — `collectStamps` in
 * `src/ir/lower/lower-capabilities.ts` merges the same two scopes).
 * A stamp target from EITHER event is server-owned on BOTH create and
 * update, mirroring `promoteStampTargets` (any stamp target →
 * `managed`), so both writable-field helpers consult this set. */
function stampTargetNames(target: Aggregate): ReadonlySet<string> {
  const decls = [
    ...(target.members ?? []).filter(isStampDecl),
    ...(target.$container?.members ?? []).filter(isStampDecl),
  ];
  return new Set(decls.flatMap((s) => s.assignments.map((a) => a.target.head)));
}

/** Subset of `targetFields` suitable for use as `create`-operation
 * parameters.  Same origin-tag filter as `writableUpdateFields` but
 * the access filter is symmetric:
 *
 *   1. **Origin tag** — exclude fields contributed by other macros
 *      (audit timestamps, soft-delete state, etc.).
 *   2. **Access modifier** — exclude `managed`, `token`, and
 *      `internal` (the same three that are excluded on update).
 *      `immutable` is KEPT — it's the whole point: settable on
 *      create, frozen after.  `secret` is KEPT — client supplies
 *      password hashes / API keys at creation time.
 *   3. **Stamp target** — same exclusion as `writableUpdateFields`:
 *      a stamped field's value is server-derived at persist time, so
 *      it is never a create param (`promoteStampTargets` drops it from
 *      the create-input contract; the factory initialises it and the
 *      stamp overwrites at save).
 *
 * Companion to `writableUpdateFields`.  When `crud` grows a
 * `create` operation in a future phase, this is the helper it
 * iterates to derive the request-body shape. */
export function writableCreateFields(target: Aggregate): readonly Property[] {
  return writableCreateFieldsOf(target, targetFields(target));
}

/** The members of `fields` a create may set on `target` (see
 *  {@link writableCreateFields}). */
function writableCreateFieldsOf(target: Aggregate, fields: readonly Property[]): Property[] {
  const stamped = stampTargetNames(target);
  // A field another macro added is bookkeeping; one spliced with the
  // aggregate itself (a macro-synthesized aggregate) is its own declaration.
  const own = (target as { [ORIGIN_PROP]?: OriginToken })[ORIGIN_PROP];
  const parts = entityPartNames(target);
  // A macro that emits the host's `create` owns the fields it spliced beside
  // it: they are the create's own input, as the IR's create-input contract
  // counts them.
  const createOrigins = new Set(
    (target.members ?? [])
      .filter((m) => m.$type === "Create")
      .map((m) => (m as { [ORIGIN_PROP]?: OriginToken })[ORIGIN_PROP]),
  );
  return fields.filter((f) => {
    const origin = (f as { [ORIGIN_PROP]?: OriginToken })[ORIGIN_PROP];
    if (origin !== undefined && origin !== own && !createOrigins.has(origin)) return false;
    if (stamped.has(f.name)) return false;
    // A field holding the aggregate's parts is a containment: no request
    // carries one, whichever way it is spelled.
    if (isInferredContainmentByName(f, parts)) return false;
    const access = (f as { access?: FieldAccess }).access;
    if (access === "managed" || access === "token" || access === "internal") {
      return false;
    }
    return true;
  });
}

/**
 * The fields a create REQUEST carries, as a macro sees them: the aggregate's
 * author-written unnamed `create(p1, p2, …)` narrows the input to exactly its
 * params (the IR's `declaredCreateParamNames`, which this mirrors at the AST
 * layer), otherwise {@link writableCreateFields}.  A macro that builds a
 * create command record or calls `<Agg>.create({ … })` must use this, or it
 * would name fields the declared factory does not take.
 *
 * Mirrors the IR rule: a macro-synthesized create (`has crud`, tagged with
 * an origin token) and an event-sourced aggregate are never narrowed, except
 * the membership invite ({@link macroCreateNarrows}).
 */
export function createInputProperties(
  target: Aggregate,
  opts: { inherited?: boolean } = {},
): readonly Property[] {
  // Inherited fields lead, root-most first, as in the IR's merged field list.
  const writable = [
    ...(opts.inherited ? writableCreateFieldsOf(target, inheritedProperties(target)) : []),
    ...writableCreateFields(target),
  ];
  if ((target as { persistedAs?: string }).persistedAs === "eventLog") return writable;
  const create = (target.members ?? []).find(
    (m) =>
      m.$type === "Create" &&
      !(m as { name?: string }).name &&
      ((m as { [ORIGIN_PROP]?: OriginToken })[ORIGIN_PROP] === undefined ||
        macroCreateNarrows((m as { [ORIGIN_PROP]?: OriginToken })[ORIGIN_PROP]?.macroName)),
  ) as { params?: readonly { name: string }[] } | undefined;
  if (!create?.params || create.params.length === 0) return writable;
  const names = new Set(create.params.map((p) => p.name));
  return writable.filter((f) => names.has(f.name));
}

// ---------------------------------------------------------------------------
// Cross-decl accessors — typed views over Subdomain / BoundedContext
// members, computed on the fly.  Used by ui-targeted macros like
// `scaffold` to walk `mod.aggregates`, `ctx.workflows`, etc.  The
// raw AST has heterogeneous `members` arrays; these helpers do the
// per-type filtering once so macro authors don't reach into
// `$type` discriminators.
// ---------------------------------------------------------------------------

/** Aggregates declared inside a Subdomain (across all its
 * BoundedContexts) or directly inside a BoundedContext. */
export function aggregatesIn(
  parent:
    | import("../../language/generated/ast.js").Subdomain
    | import("../../language/generated/ast.js").BoundedContext,
): readonly Aggregate[] {
  if (isSubdomain(parent)) {
    return (parent.contexts ?? []).flatMap(
      (c) => (c.members ?? []).filter((cm) => cm.$type === "Aggregate") as Aggregate[],
    );
  }
  return (parent.members ?? []).filter((m) => m.$type === "Aggregate") as Aggregate[];
}

/** Workflows declared inside a Subdomain / BoundedContext. */
export function workflowsIn(
  parent:
    | import("../../language/generated/ast.js").Subdomain
    | import("../../language/generated/ast.js").BoundedContext,
): readonly import("../../language/generated/ast.js").Workflow[] {
  type W = import("../../language/generated/ast.js").Workflow;
  if (isSubdomain(parent)) {
    return (parent.contexts ?? []).flatMap(
      (c) => (c.members ?? []).filter((cm) => cm.$type === "Workflow") as W[],
    );
  }
  return (parent.members ?? []).filter((m) => m.$type === "Workflow") as W[];
}

// ---------------------------------------------------------------------------
// Small expression-tree helpers used by capability predicates.
// ---------------------------------------------------------------------------
//
// Capability factories (`contextFilter`, `contextStamp`) embed
// Loom AST expressions.  Authors build those via the existing
// factories (`memberAccess`, `nameRef`, `callExpr` from
// ui-factories) plus the helpers here.  All produce real Langium
// AST nodes (`UnaryExpr`, `NameRef`, etc.) that the IR layer
// lowers through `lowerExpr` after the linker runs.

/** Boolean negation: `!operand`.  Builds a `UnaryExpr` matching
 * the grammar's `(op='!' | op='-') operand=Expression` shape. */
export function not(operand: Expression): UnaryExpr {
  const origin = currentOrigin();
  const u: UnaryExpr = tag(mkUnaryExpr({ $type: "UnaryExpr", op: "!", operand }), origin);
  setContainer(operand, u, "operand");
  return u;
}

/** Bare `this` reference.  Returns a real `ThisRef` AST node (not a
 * `NameRef("this")`) so it lowers to `{ kind: "this" }` via the
 * `isThisRef(expr)` branch in `lower-expr.ts:377`. */
export function thisRef(): import("../../language/generated/ast.js").ThisRef {
  const origin = currentOrigin();
  return tag(mkThisRef({ $type: "ThisRef" }), origin);
}

/** `null` literal.  Loom's grammar models this as a `NullLit` with
 * `value: 'null'` (`src/language/ddd.langium:897`); the lowerer
 * recognises it and emits `{ kind: "literal", lit: "null", value: "null" }`. */
export function nullLit(): import("../../language/generated/ast.js").NullLit {
  const origin = currentOrigin();
  return tag(
    mkNullLit({
      $type: "NullLit",
      value: "null",
    }),
    origin,
  );
}

// String / boolean literals live in `ui-factories.ts` (they were
// added there first, for page menu metadata).  Re-export from
// `index.ts` keeps the public surface single-file.  Aggregate-side
// authors that need them just import from the macro-api index.

// ---------------------------------------------------------------------------
// Capability factories — produce real `FilterDecl` / `StampDecl` /
// `AppliedCapability` AST nodes that the expander splices into the
// host's `members` array, exactly like Property / Operation.  No
// side table, no special bag mechanism — capabilities are first-
// class source members.  These factories are sugar over the same
// AST a user could hand-write inside an aggregate or context block.
// ---------------------------------------------------------------------------

type FilterDeclAst = import("../../language/generated/ast.js").FilterDecl;
type StampDeclAst = import("../../language/generated/ast.js").StampDecl;
type AppliedCapabilityAst = import("../../language/generated/ast.js").AppliedCapability;

/** Construct a `filter <expr>` aggregate / context member.
 * Equivalent to writing `filter <expr>` directly in source. */
export function contextFilter(predicate: Expression): FilterDeclAst & AggregateMember {
  const origin = currentOrigin();
  const node: FilterDeclAst = tag(
    mkFilterDecl({
      $type: "FilterDecl",
      expr: predicate,
    }),
    origin,
  );
  setContainer(predicate, node, "expr");
  return node as FilterDeclAst & AggregateMember;
}

type SavePreconditionAst = import("../../language/generated/ast.js").SavePrecondition;

/** Construct a `precondition <events> <expr> [else <Error>]` aggregate /
 * context member — the save-time guard of an update and/or delete. */
export function savePreconditionDecl(
  events: ("onUpdate" | "onDelete")[],
  expr: Expression,
  error?: string,
): SavePreconditionAst & AggregateMember {
  const origin = currentOrigin();
  const node: SavePreconditionAst = tag(
    mkSavePrecondition({
      $type: "SavePrecondition",
      events,
      expr,
      error,
    }),
    origin,
  );
  setContainer(expr, node, "expr");
  return node as SavePreconditionAst & AggregateMember;
}

/** `observe <events> [when <guard>] { <body> }` — an observer: a body run
 * after the write of each listed join point, in the save's transaction, or for
 * `onRead` / `onDisclose` before an answer is sent. */
export function observeDecl(
  events: readonly ObserveEvent[],
  body: readonly Statement[],
  guard?: Expression,
): ObserveDecl & AggregateMember {
  const origin = currentOrigin();
  const node: ObserveDecl = tag(
    mkAst<ObserveDecl>({
      $type: "ObserveDecl",
      events: [...events],
      tags: [],
      body: [...body],
      ...(guard ? { guard } : {}),
    }),
    origin,
  );
  node.body.forEach((s, i) => {
    setContainer(s, node, "body", i);
  });
  if (guard) setContainer(guard, node, "guard");
  return node as ObserveDecl & AggregateMember;
}

/** One field/value pair inside a `stamp onCreate { ... }` /
 * `stamp onUpdate { ... }` body. */
export interface ContextStampAssignment {
  readonly field: string;
  readonly value: Expression;
}

/** Construct one or two `stamp <event> { ... }` aggregate / context
 * members from the spec.  Each event with at least one assignment
 * yields a StampDecl AST node; the expander splices each separately. */
export function contextStamp(spec: {
  onCreate?: ContextStampAssignment[];
  onUpdate?: ContextStampAssignment[];
}): Array<StampDeclAst & AggregateMember> {
  const out: Array<StampDeclAst & AggregateMember> = [];
  if (spec.onCreate?.length) {
    out.push(buildStamp("onCreate", spec.onCreate));
  }
  if (spec.onUpdate?.length) {
    out.push(buildStamp("onUpdate", spec.onUpdate));
  }
  return out;
}

function buildStamp(
  event: "onCreate" | "onUpdate",
  assignments: ContextStampAssignment[],
): StampDeclAst & AggregateMember {
  const origin = currentOrigin();
  const stmts = assignments.map((a) => assignStmt(a.field, a.value));
  const node: StampDeclAst = tag(
    mkStampDecl({
      $type: "StampDecl",
      events: [event],
      assignments: stmts,
    }),
    origin,
  );
  stmts.forEach((s, i) => {
    setContainer(s, node, "assignments", i);
  });
  return node as StampDeclAst & AggregateMember;
}

/** Construct a capability application — `is <Cap>` on the host — which the
 * expander resolves against the capability inventory and splices in.  It
 * carries the bare capability name in `cap` and no source text; `unfold` prints
 * it as an `is` item in the host's header.  Emitted on a context host it
 * applies the capability to every aggregate in the context. */
export function applyCapability(cap: string): AppliedCapabilityAst & AggregateMember {
  const origin = currentOrigin();
  const node: AppliedCapabilityAst = tag(
    mkAppliedCapability({ $type: "AppliedCapability", cap }),
    origin,
  );
  return node as AppliedCapabilityAst & AggregateMember;
}

// ---------------------------------------------------------------------------
// Context-member declaration factories — whole declarations a `context`-target
// macro returns (an aggregate, an enum, a named policy function, a policy
// block).  Each is the exact node the parser builds for the same source, so
// `unfold` prints it back as editable `.ddd`.
// ---------------------------------------------------------------------------

/** One header item — `name` with no arguments (a capability or an
 *  argument-less macro). */
function macroCall(name: string): MacroCall {
  const origin = currentOrigin();
  return tag(mkAst<MacroCall>({ $type: "MacroCall", name, args: [] }), origin);
}

/** Attach `is <caps…>` to a spliced declaration, the header the parser builds
 *  for the same source, so the expander applies it like a hand-written one. */
function attachIsHeader(
  node: Aggregate | EventDecl,
  caps: readonly string[],
  origin: ReturnType<typeof currentOrigin>,
): void {
  const items = caps.map((name, i) => {
    const call = macroCall(name);
    const item: HeaderItem = tag(
      mkAst<HeaderItem>({
        $type: "HeaderItem",
        word: i === 0 ? "is" : undefined,
        call,
      }),
      origin,
    );
    setContainer(call, item, "call");
    return item;
  });
  const header: DeclHeader = tag(mkAst<DeclHeader>({ $type: "DeclHeader", items }), origin);
  items.forEach((it, i) => {
    setContainer(it, header, "items", i);
  });
  (node as { header?: DeclHeader }).header = header;
  setContainer(header, node, "header");
}

/** `aggregate <name> [is <caps…>] { <members> }`.  The `is` entries are
 *  applied by the expander like hand-written ones (a context-target macro's
 *  aggregate is expanded after it is spliced). */
export function aggregate(
  name: string,
  members: AggregateMember[],
  opts: { is?: readonly string[] } = {},
): Aggregate & ContextMember {
  const origin = currentOrigin();
  const node: Aggregate = tag(
    mkAst<Aggregate>({
      $type: "Aggregate",
      name,
      members,
      isAbstract: false,
      limits: [],
    }),
    origin,
  );
  if (opts.is && opts.is.length > 0) attachIsHeader(node, opts.is, origin);
  members.forEach((m, i) => {
    setContainer(m, node, "members", i);
  });
  return node as Aggregate & ContextMember;
}

/** `enum <name> { <values…> }`. */
export function enumDecl(name: string, values: readonly string[]): EnumDecl & ContextMember {
  const origin = currentOrigin();
  const vals = values.map((v) => tag(mkAst<EnumValue>({ $type: "EnumValue", name: v }), origin));
  const node: EnumDecl = tag(
    mkAst<EnumDecl>({ $type: "EnumDecl", published: false, name, values: vals }),
    origin,
  );
  vals.forEach((v, i) => {
    setContainer(v, node, "values", i);
  });
  return node as EnumDecl & ContextMember;
}

/** `derived <name>: <type> = <expr>` on an aggregate — a computed member that
 *  rides the read wire. */
export function derivedProp(
  name: string,
  type: TypeRef,
  expr: Expression,
): DerivedProp & AggregateMember {
  const origin = currentOrigin();
  const node: DerivedProp = tag(
    mkAst<DerivedProp>({ $type: "DerivedProp", name, type, expr }),
    origin,
  );
  setContainer(type, node, "type");
  setContainer(expr, node, "expr");
  return node as DerivedProp & AggregateMember;
}

/** `invariant [<name>:] <expr>` on an aggregate. */
export function invariant(name: string | undefined, expr: Expression): Invariant & AggregateMember {
  const origin = currentOrigin();
  const node: Invariant = tag(
    mkAst<Invariant>({
      $type: "Invariant",
      expr,
      serverOnly: false,
      ...(name ? { name } : {}),
    }),
    origin,
  );
  setContainer(expr, node, "expr");
  return node as Invariant & AggregateMember;
}

/** `policy <name>(<params>): bool = <body>` — a named policy function (an
 *  authorization predicate inlined where it is called). */
export function policyFn(
  name: string,
  params: Parameter[],
  body: Expression,
): PolicyDecl & ContextMember {
  const origin = currentOrigin();
  const returnType = primType("bool");
  const node: PolicyDecl = tag(
    mkAst<PolicyDecl>({ $type: "PolicyDecl", name, params, returnType, body, rules: [] }),
    origin,
  );
  params.forEach((p, i) => {
    setContainer(p, node, "params", i);
  });
  setContainer(returnType, node, "returnType");
  setContainer(body, node, "body");
  return node as PolicyDecl & ContextMember;
}

/** One rule of a {@link policyBlock}.
 *
 *  - `row`   — `allow [read|write] on <target> as <binding> where <where>`;
 *  - `level` — `allow [write] <level> on <target> [when <when>]`. */
export type PolicyRuleSpec =
  | {
      kind: "row";
      verb?: "read" | "write";
      target: string;
      binding: string;
      where: Expression;
    }
  | { kind: "level"; write?: boolean; level: "local" | "own"; target: string; when?: Expression };

/** `policy [<name>] { <rules…> }` — a policy block. */
export function policyBlock(
  rules: readonly PolicyRuleSpec[],
  opts: { name?: string } = {},
): PolicyDecl & ContextMember {
  const origin = currentOrigin();
  const ruleNodes = rules.map((r) => {
    const node: PolicyReadRule = tag(
      mkAst<PolicyReadRule>(
        r.kind === "row"
          ? {
              $type: "PolicyReadRule",
              effect: "allow",
              ...(r.verb ? { verb: r.verb } : {}),
              target: r.target,
              binding: r.binding,
              row: r.where,
            }
          : {
              $type: "PolicyReadRule",
              effect: "allow",
              ...(r.write ? { verb: "write" } : {}),
              level: r.level,
              target: r.target,
              ...(r.when ? { when: r.when } : {}),
            },
      ),
      origin,
    );
    if (r.kind === "row") setContainer(r.where, node, "row");
    else if (r.when) setContainer(r.when, node, "when");
    return node;
  });
  const node: PolicyDecl = tag(
    mkAst<PolicyDecl>({
      $type: "PolicyDecl",
      ...(opts.name ? { name: opts.name } : {}),
      params: [],
      rules: ruleNodes,
    }),
    origin,
  );
  ruleNodes.forEach((r, i) => {
    setContainer(r, node, "rules", i);
  });
  return node as PolicyDecl & ContextMember;
}

/** `event <name> { <fields…> }` — a domain event declaration;
 *  `published: true` writes `published event`, which other contexts may use. */
export function eventDecl(
  name: string,
  fields: Property[],
  opts: { is?: readonly string[]; published?: boolean } = {},
): EventDecl & ContextMember {
  const origin = currentOrigin();
  const node: EventDecl = tag(
    mkAst<EventDecl>({
      $type: "EventDecl",
      published: opts.published ?? false,
      name,
      fields,
    }),
    origin,
  );
  if (opts.is && opts.is.length > 0) attachIsHeader(node, opts.is, origin);
  fields.forEach((f, i) => {
    setContainer(f, node, "fields", i);
  });
  return node as EventDecl & ContextMember;
}

/** The `<field>: <value>` entries of an `emit` or a `send`. */
function emitFields(
  fields: readonly { name: string; value: Expression }[],
  origin: ReturnType<typeof currentOrigin>,
): EmitField[] {
  return fields.map((f) => {
    const node: EmitField = tag(
      mkAst<EmitField>({ $type: "EmitField", name: f.name, value: f.value }),
      origin,
    );
    setContainer(f.value, node, "value");
    return node;
  });
}

/** `send <Record> { <field>: <value>, … }` — send a command of the enclosing
 *  context, whose one handler makes the change. */
export function sendStmt(
  record: string,
  fields: readonly { name: string; value: Expression }[],
): SendStmt {
  const origin = currentOrigin();
  const inits = emitFields(fields, origin);
  const target: SendTarget = tag(mkAst<SendTarget>({ $type: "SendTarget", record }), origin);
  const rhs: SendRhs = tag(
    mkAst<SendRhs>({ $type: "SendRhs", target, fields: inits, bypassAll: false, bypass: [] }),
    origin,
  );
  setContainer(target, rhs, "target");
  inits.forEach((f, i) => {
    setContainer(f, rhs, "fields", i);
  });
  const node: SendStmt = tag(mkAst<SendStmt>({ $type: "SendStmt", rhs }), origin);
  setContainer(rhs, node, "rhs");
  return node;
}

/** `emit <Event> { <field>: <value>, … }` — raise a declared event. */
export function emitStmt(
  eventName: string,
  fields: readonly { name: string; value: Expression }[],
): EmitStmt {
  const origin = currentOrigin();
  const inits = emitFields(fields, origin);
  const node: EmitStmt = tag(
    mkAst<EmitStmt>({
      $type: "EmitStmt",
      event: makeRef<EventDecl>(eventName) as EmitStmt["event"],
      fields: inits,
    }),
    origin,
  );
  inits.forEach((f, i) => {
    setContainer(f, node, "fields", i);
  });
  return node;
}

/** `exists <aggregate> [for write] as <binding> where <where>` — the
 *  existential quantifier over another aggregate's rows; `forWrite` quantifies
 *  over the rows the caller may write. */
export function existsExpr(
  aggregateName: string,
  binding: string,
  where: Expression,
  opts: { forWrite?: boolean } = {},
): ExistsExpr {
  const origin = currentOrigin();
  const node: ExistsExpr = tag(
    mkAst<ExistsExpr>({
      $type: "ExistsExpr",
      aggregate: makeRef<Aggregate>(aggregateName) as ExistsExpr["aggregate"],
      forWrite: opts.forWrite ?? false,
      binding,
      where,
    }),
    origin,
  );
  setContainer(where, node, "where");
  return node;
}

/** `id` — the enclosing aggregate's own identity (the parser's `IdRef`, not a
 *  name lookup). */
export function selfId(): IdRef {
  return tag(mkAst<IdRef>({ $type: "IdRef" }), currentOrigin());
}

/** `( <inner> )` — an explicit grouping, for an operand whose precedence the
 *  enclosing operator would otherwise rebind. */
export function paren(inner: Expression): ParenExpr {
  const origin = currentOrigin();
  const node: ParenExpr = tag(
    mkAst<ParenExpr>({ $type: "ParenExpr", exposed: false, inner }),
    origin,
  );
  setContainer(inner, node, "inner");
  return node;
}

/** The repository node of `<aggregate>`, named `<name>`: no source spells it. */
export function repositoryDecl(name: string, aggregateName: string): Repository & ContextMember {
  const origin = currentOrigin();
  const node: Repository = tag(
    mkAst<Repository>({
      $type: "Repository",
      name,
      aggregate: linkableRef<Aggregate>(aggregateName) as Repository["aggregate"],
    }),
    origin,
  );
  return node as Repository & ContextMember;
}

/** `criterion <name>(<params>) of <aggregate> = <body>` — a reusable predicate
 *  over one aggregate's rows. */
export function criterionDecl(
  name: string,
  params: Parameter[],
  aggregateName: string | TypeRef,
  body: Expression,
): Criterion & ContextMember {
  const origin = currentOrigin();
  // A `TypeRef` is the candidate as written (the `AuditEntry` keyword).
  const target = typeof aggregateName === "string" ? namedType(aggregateName) : aggregateName;
  if (typeof aggregateName === "string")
    (target.base as { target: unknown }).target = linkableRef<NamedDecl>(aggregateName);
  const node: Criterion = tag(
    mkAst<Criterion>({ $type: "Criterion", name, params, target, body }),
    origin,
  );
  params.forEach((p, i) => {
    setContainer(p, node, "params", i);
  });
  setContainer(target, node, "target");
  setContainer(body, node, "body");
  return node as Criterion & ContextMember;
}

/** `workflow <name> { <members…> }` — members are state fields
 *  ({@link field}) and starters ({@link workflowCreate}). */
export function workflowDecl(
  name: string,
  members: (Property | WorkflowCreateDecl | OnDecl)[],
  /** The header `requires`, which gates the instance reads. */
  gate?: Expression,
): Workflow & ContextMember {
  const origin = currentOrigin();
  const node: Workflow = tag(
    mkAst<Workflow>({
      $type: "Workflow",
      name,
      eventSourced: false,
      members,
      ...(gate ? { gate } : {}),
    }),
    origin,
  );
  if (gate) setContainer(gate, node, "gate");
  members.forEach((m, i) => {
    setContainer(m, node, "members", i);
  });
  return node as Workflow & ContextMember;
}

/** A workflow starter `create(<params>) [by <correlation>] { <body> }`. */
export function workflowCreate(
  params: Parameter[],
  rawBody: Statement[],
  opts: { correlation?: Expression } = {},
): WorkflowCreateDecl {
  const origin = currentOrigin();
  const split = headerGates(rawBody);
  const body = split.body;
  const node: WorkflowCreateDecl = tag(
    mkAst<WorkflowCreateDecl>({
      $type: "WorkflowCreateDecl",
      params,
      gates: split.gates,
      limits: [],
      body,
      private: false,
      extern: false,
      ...(opts.correlation ? { correlation: opts.correlation } : {}),
    }),
    origin,
  );
  params.forEach((p, i) => {
    setContainer(p, node, "params", i);
  });
  if (opts.correlation) setContainer(opts.correlation, node, "correlation");
  attachGates(node, split.gates);
  body.forEach((s, i) => {
    setContainer(s, node, "body", i);
  });
  return node;
}

/** A workflow reactor `on(<name>: <event>) { <body> }`.  Stateless when its
 *  workflow declares no field: the body runs once for each event. */
export function workflowOn(name: string, event: string, rawBody: Statement[]): OnDecl {
  const origin = currentOrigin();
  const split = headerGates(rawBody);
  const node: OnDecl = tag(
    mkAst<OnDecl>({
      $type: "OnDecl",
      param: name,
      event: linkableRef<EventDecl>(event) as never,
      gates: split.gates,
      limits: [],
      body: split.body,
      private: false,
      extern: false,
    }),
    origin,
  );
  attachGates(node, split.gates);
  split.body.forEach((s, i) => {
    setContainer(s, node, "body", i);
  });
  return node;
}

/** `if <cond> { … }` — a conditional block with no `else`. */
export function ifStmt(cond: Expression, thenBody: Statement[]): IfStmt {
  const origin = currentOrigin();
  const node: IfStmt = tag(
    mkAst<IfStmt>({ $type: "IfStmt", cond, thenBody, elseBody: [] }),
    origin,
  );
  setContainer(cond, node, "cond");
  thenBody.forEach((s, i) => {
    setContainer(s, node, "thenBody", i);
  });
  return node;
}

/** `precondition [<name>:] <expr>` — the domain validity check (400). */
export function preconditionStmt(expr: Expression, name?: string): PreconditionStmt {
  const origin = currentOrigin();
  const node: PreconditionStmt = tag(
    mkAst<PreconditionStmt>({ $type: "PreconditionStmt", expr, ...(name ? { name } : {}) }),
    origin,
  );
  setContainer(expr, node, "expr");
  return node;
}

/** `for <var> in <iterable> { <body> }`.  The iterable is a name or a postfix
 *  chain (the grammar's `ForIterable`). */
export function forStmt(variable: string, iterable: Expression, body: Statement[]): ForStmt {
  const origin = currentOrigin();
  const node: ForStmt = tag(
    mkAst<ForStmt>({ $type: "ForStmt", var: variable, iterable, body }),
    origin,
  );
  setContainer(iterable, node, "iterable");
  body.forEach((s, i) => {
    setContainer(s, node, "body", i);
  });
  return node;
}

/** `with <provider> = <value> { <body> }` — reconfigures a provider for the block. */
export function withStmt(provider: string, value: Expression, body: Statement[]): WithStmt {
  const origin = currentOrigin();
  const node: WithStmt = tag(mkAst<WithStmt>({ $type: "WithStmt", provider, value, body }), origin);
  setContainer(value, node, "value");
  body.forEach((s, i) => {
    setContainer(s, node, "body", i);
  });
  return node;
}

/** Add the trailing `ignoring <capabilities…>` clause to a postfix chain
 *  (a repository read), widening it past those capabilities' query filters. */
export function ignoring(chain: PostfixChain, ...capabilities: string[]): PostfixChain {
  chain.bypass.push(...capabilities);
  return chain;
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/** Build a Langium-style unresolved cross-reference.  Langium's
 * Linker phase resolves these against scope; until then, `ref` is
 * undefined and `$refText` carries the textual name. */
/** A cross-reference the Langium linker resolves, for a declaration the
 *  lowering and the validators read through `.ref` (a repository's aggregate, a
 *  criterion's candidate).  The plain {@link makeRef} shape is never linked, so
 *  its `.ref` stays unset; this one carries the `_ref` slot the linker fills and
 *  exposes the result through the same `ref` / `error` accessors a parsed
 *  reference has. */
function linkableRef<T extends object>(
  name: string,
): {
  $refText: string;
  ref: T | undefined;
  _ref: unknown;
  error: unknown;
  $nodeDescription: undefined;
} {
  const isNode = (r: unknown): r is T => typeof r === "object" && r !== null && "$type" in r;
  return {
    $refText: name,
    _ref: undefined as unknown,
    get ref(): T | undefined {
      return isNode(this._ref) ? this._ref : undefined;
    },
    get error(): unknown {
      return this._ref && !isNode(this._ref) && typeof this._ref === "object"
        ? this._ref
        : undefined;
    },
    get $nodeDescription(): undefined {
      return undefined;
    },
  };
}

function makeRef<T>(name: string): { $refText: string; ref: T | undefined } {
  return { $refText: name, ref: undefined };
}
