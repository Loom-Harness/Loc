// The form of a formula its id is hashed over (`snapshotIdFor`).
//
// Stored rows carry the id, so it may depend on what a formula says and on nothing
// else.  Three things follow.
//
//   - The form is read off the syntax tree, not off the text: spacing, comments and
//     a parenthesis that groups what is grouped anyway leave it alone.
//   - It has a vocabulary of its own.  The tables below give each expression and
//     statement of the grammar a tag and an ordered list of parts, and each operator
//     a word, so a node, a property or an operator renamed in the grammar changes a
//     key here and nothing in the output.
//   - A name is written as resolved: `price` and `this.price` are both the field
//     `Order.price`, `open` and `Status.open` the same value of `Status`, and an
//     argument stands under its parameter's name, wherever the call puts it.
//
// The words and the order of the parts are final once an app stores an id:
// `test/language/canonical-form.test.ts` pins every shape.

import { type AstNode, AstUtils, type Reference } from "langium";
import { catalogueEntry } from "./catalogue.js";
import { enumArmName, enumValueNamed, matchedEnum } from "./enum-match.js";
import {
  type BaseType,
  type BinaryChain,
  type CallArg,
  type Criterion,
  type DomainServiceOperation,
  type Expression,
  type FunctionDecl,
  isBoundedContext,
  isCriterion,
  isDerivedProp,
  isDomainServiceOperation,
  isEntityPart,
  isFunctionDecl,
  isMemberSuffix,
  isNameRef,
  isParenExpr,
  isPolicyDecl,
  isProperty,
  isValueObject,
  type MemberSuffix,
  type NameRef,
  type Operation,
  type Parameter,
  type PolicyDecl,
  type PostfixChain,
  type Property,
  type SendRhs,
  type Statement,
  type TypeAtom,
  type TypeRef,
  type UnaryExpr,
  type VariantArm,
  type VariantStmtArm,
} from "./generated/ast.js";
import {
  callableInScope,
  declarationOf,
  isRecordMember,
  memberDeclaration,
  qualifiedName,
  serviceNamed,
} from "./named-declaration.js";
import { isAnyOperation } from "./operation-decl.js";
import { envForNode } from "./type-system.js";
import { typingFor } from "./typing/shared.js";

const say = (tag: string, ...parts: (string | undefined)[]): string =>
  `${tag}(${parts.filter((p) => p !== undefined).join(",")})`;
const quote = (text: string): string => JSON.stringify(text);
const named = (name: string, form: string): string => `${name}=${form}`;
/** Named parts whose order says nothing. */
const byName = (parts: string[]): string[] => [...parts].sort();

/** The word of each operator, by its spelling in the grammar. */
const OPERATOR: Record<BinaryChain["ops"][number], string> = {
  "&&": "and",
  "||": "or",
  "??": "else",
  "==": "eq",
  "!=": "ne",
  "<": "lt",
  "<=": "le",
  ">": "gt",
  ">=": "ge",
  "+": "add",
  "-": "sub",
  "*": "mul",
  "/": "div",
  "%": "mod",
};
const PREFIX: Record<UnaryExpr["op"], string> = { "!": "not", "-": "neg" };
type Forms<N extends { $type: string }> = {
  [T in N["$type"]]: (n: Extract<N, { $type: T }>) => string;
};

const EXPRESSION: Forms<Expression> = {
  // `exposed(…)` groups like plain parentheses and changes no value.
  ParenExpr: (e) => expr(e.inner),
  UnaryExpr: (e) => say(PREFIX[e.op], expr(e.operand)),
  BinaryChain: (e) => chain(e.head, e.ops, e.rest),
  PostfixChain: postfix,
  NameRef: (e) => name(e),
  ThisRef: () => "this",
  IdRef: () => say("member", "this", "id"),
  IntLit: (e) => say("int", String(e.value)),
  DecLit: (e) => say("dec", String(e.value)),
  StringLit: (e) => say("text", quote(e.value)),
  BoolLit: (e) => say("bool", e.value),
  NullLit: () => "null",
  NowExpr: () => "now",
  TernaryExpr: (e) => say("if", expr(e.cond), expr(e.thenExpr), expr(e.elseExpr)),
  MatchExpr: (e) =>
    say(
      "match",
      e.subject && expr(e.subject),
      ...e.arms.map((a) => say("when", expr(a.cond), expr(a.value))),
      ...e.varArms.map((a) => say("is", armCase(a), a.binding ?? "", expr(a.value))),
      e.elseExpr && say("otherwise", expr(e.elseExpr)),
    ),
  Lambda: (e) => say("fn", e.param, e.body ? body(e.body) : block(e.stmts)),
  ListLit: (e) => say("list", ...e.elements.map(expr)),
  ObjectLit: (e) => say("record", ...byName(e.fields.map((f) => named(f.name, expr(f.value))))),
  BuilderCall: (e) => {
    const type = typingFor(e).synthAt(e);
    const decl =
      type?.kind === "valueobject"
        ? type.ref
        : type?.kind === "record" && type.shape.of === "part"
          ? type.shape.ref
          : undefined;
    const fields =
      decl && (isValueObject(decl) || isEntityPart(decl)) ? decl.members.filter(isProperty) : [];
    return say(
      "new",
      e.type,
      ...byName(
        e.entries.map((x, i) => named(x.name ?? fields[i]?.name ?? String(i), expr(x.value))),
      ),
    );
  },
  WithExpr: (e) =>
    say(
      "with",
      expr(e.value),
      ...e.changes.map((c) =>
        say("change", ...byName(c.fields.map((f) => named(f.name, expr(f.value))))),
      ),
    ),
  TemplateStr: (e) =>
    say(
      "template",
      ...e.strings.flatMap((s, i) => {
        const hole = e.holes[i];
        return [quote(s), hole && say("hole", expr(hole.value), hole.format)];
      }),
    ),
  PrimitiveConversion: (e) => say("to", e.target ?? "", e.value && expr(e.value)),
  ExistsExpr: (e) =>
    say(
      e.forWrite ? "existsForWrite" : "exists",
      reference(e.aggregate, e),
      e.binding,
      expr(e.where),
    ),
  CanExpr: (e) => say("can", name(e.receiver), e.op, ...args(e.args)),
  ModelText: (e) => say("modelText", e.kind ?? "", e.path.join(".")),
  AwaitExpr: (e) => say("await", expr(e.inner)),
};

const STATEMENT: Forms<Statement> = {
  LetStmt: (s) => say("let", s.name, s.expr ? expr(s.expr) : s.send && send(s.send)),
  AssignOrCallStmt: (s) => {
    const { target } = s;
    const path = [target.head, ...target.tail].join(".");
    if (s.value) return say(assignment(s.op), path, expr(s.value));
    const callee = target.tail.length === 0 ? callableInScope(s, target.head) : undefined;
    return say("do", path, ...args(target.args, paramsOf(callee)));
  },
  ReturnStmt: (s) => say(s.fail ? "fail" : "return", expr(s.value)),
  // `else if` is an `else` that holds an `if`.
  IfStmt: (s) =>
    say("if", expr(s.cond), block(s.thenBody), block(s.elseIf ? [s.elseIf] : s.elseBody)),
  MatchStmt: (s) =>
    say(
      "match",
      expr(s.subject),
      ...s.varArms.map((a) => say("is", armCase(a), a.binding ?? "", block(a.body))),
      say("otherwise", block(s.elseBody)),
    ),
  PreconditionStmt: (s) => say("precondition", expr(s.expr)),
  RequiresStmt: (s) => say("requires", expr(s.expr)),
  EmitStmt: (s) =>
    say(
      "emit",
      reference(s.event, s),
      ...byName(s.fields.map((f) => named(f.name, expr(f.value)))),
    ),
  ForStmt: (s) => say("for", s.var, expr(s.iterable), block(s.body)),
  IfLetStmt: (s) => say("ifLet", s.var, expr(s.source), block(s.thenBody), block(s.elseBody)),
  WithStmt: (s) => say("within", s.provider, expr(s.value), block(s.body)),
  StepStmt: (s) => say(s.final ? "finalStep" : "step", s.name, block(s.body), block(s.undo)),
  SendStmt: (s) => send(s.rhs),
  NotFoundStmt: () => "notFound",
};

/** Every node type the form has a row for (`canonical-form.test.ts`). */
export const CANONICAL_NODE_TYPES: ReadonlySet<string> = new Set([
  ...Object.keys(EXPRESSION),
  ...Object.keys(STATEMENT),
]);

/** The form of `field + v` / `field - v`, `v` being a form already. */
export function sumOnto(field: Property, op: "+" | "-", v: string): string {
  return say(OPERATOR[op], say("member", "this", qualifiedName(field, field.name)), v);
}

/** The form of an expression, or of a declaration that holds a formula. */
export function canonicalForm(node: AstNode): string {
  if (isFunctionDecl(node))
    return define(node.params, node.returnType, node.body ? body(node.body) : block(node.block), [
      ...node.gates,
      ...(node.when ? [node.when] : []),
    ]);
  if (isAnyOperation(node))
    return define(node.params, node.returnType, block(node.body), [
      ...node.gates,
      ...(node.when ? [node.when] : []),
    ]);
  if (isDomainServiceOperation(node))
    return define(node.params, node.returnType, block(node.stmts), [
      ...node.gates,
      ...(node.when ? [node.when] : []),
    ]);
  if (isPolicyDecl(node)) return define(node.params, node.returnType, body(node.body!), []);
  if (isCriterion(node)) return define(node.params, node.target, body(node.body), []);
  if (isDerivedProp(node)) return define([], node.type, body(node.expr), []);
  return expr(node as Expression);
}

function define(
  params: readonly Parameter[],
  type: TypeRef | undefined,
  content: string,
  gates: readonly Expression[],
): string {
  return say(
    "def",
    say("params", ...params.map((p) => named(p.name, typeRef(p.type)))),
    type && typeRef(type),
    ...gates.map((g) => say("requires", expr(g))),
    content,
  );
}

function expr(e: Expression): string {
  return (EXPRESSION[e.$type] as (x: Expression) => string)(e);
}

function block(statements: readonly Statement[]): string {
  return say("do", ...statements.map((s) => (STATEMENT[s.$type] as (x: Statement) => string)(s)));
}

/** `= e` is a block that returns `e`. */
function body(e: Expression): string {
  return say("do", say("return", expr(e)));
}

function assignment(op: string | undefined): string {
  return op === "+=" ? "append" : op === "-=" ? "remove" : "set";
}

function send(rhs: SendRhs): string {
  return say(
    "send",
    [rhs.target.context && reference(rhs.target.context, rhs), rhs.target.record]
      .filter((p) => p)
      .join("."),
    ...byName(rhs.fields.map((f) => named(f.name, expr(f.value)))),
  );
}

// ---------------------------------------------------------------------------
// Names, member reads and calls
// ---------------------------------------------------------------------------

/** What a bare name says: a binding by its name, a field through `this`, an enum's
 *  value with its enum, a predicate as the call it is. */
function name(ref: NameRef): string {
  const decl = declarationOf(ref);
  if (decl) {
    if (isCallable(decl)) return call(decl, ref.name, undefined, []);
    if (isRecordMember(decl)) return say("member", "this", qualifiedName(decl, ref.name));
    return say("local", ref.name);
  }
  const type = typingFor(ref).typeAt(ref);
  if (type?.kind === "enum" && type.name !== ref.name)
    return say("enum", `${type.name}.${ref.name}`);
  const entry = catalogueEntry(ref.name, ref);
  if (entry?.kind === "role") return say("role", entry.decl.name);
  if (entry?.kind === "permission")
    return say("permission", `${entry.sub.name}.${entry.decl.name}`);
  return say("name", ref.name);
}

type Callable = Criterion | DomainServiceOperation | FunctionDecl | Operation | PolicyDecl;

function isCallable(decl: AstNode): decl is Callable {
  return (
    isFunctionDecl(decl) ||
    isAnyOperation(decl) ||
    isDomainServiceOperation(decl) ||
    isCriterion(decl) ||
    isPolicyDecl(decl)
  );
}

function paramsOf(decl: AstNode | undefined): readonly Parameter[] | undefined {
  return decl && isCallable(decl) ? decl.params : undefined;
}

/** A call of a declared function: its own name, the record it is asked of, and each
 *  argument under its parameter's name. */
function call(
  decl: AstNode,
  written: string,
  receiver: string | undefined,
  given: readonly CallArg[],
): string {
  const on = receiver ?? (isRecordMember(decl) ? "this" : undefined);
  return say("call", qualifiedName(decl, written), on, ...args(given, paramsOf(decl)));
}

function args(given: readonly CallArg[], params?: readonly Parameter[]): string[] {
  if (!params) return given.map((a) => (a.name ? named(a.name, expr(a.value)) : expr(a.value)));
  const at = (a: CallArg, i: number): number =>
    a.name ? params.findIndex((p) => p.name === a.name) : i;
  return given
    .map((a, i) => ({ i: at(a, i), form: expr(a.value) }))
    .sort((a, b) => a.i - b.i)
    .map(({ i, form }) => named(params[i]?.name ?? String(i), form));
}

function postfix(e: PostfixChain): string {
  const [first] = e.suffixes;
  let at = 0;
  let form: string;
  if (isNameRef(e.head) && first && !isMemberSuffix(first)) {
    const decl = declarationOf(e.head);
    form =
      decl && isCallable(decl)
        ? call(decl, e.head.name, undefined, first.args)
        : say("call", e.head.name, ...args(first.args));
    at = 1;
  } else if (isNameRef(e.head) && first && isMemberSuffix(first) && namesNoValue(e.head)) {
    const service = serviceNamed(e.head);
    const type = typingFor(first).typeAt(first);
    if (service) {
      const decl = memberDeclaration(first);
      form = decl
        ? call(decl, first.member, undefined, first.args)
        : say("call", `${service.name}.${first.member}`, ...args(first.args));
      at = 1;
    } else if (type?.kind === "enum" && type.name === e.head.name && !first.call) {
      form = say("enum", `${type.name}.${first.member}`);
      at = 1;
    } else form = expr(e.head as Expression);
  } else form = expr(e.head as Expression);
  for (const s of e.suffixes.slice(at))
    form = isMemberSuffix(s) ? memberOf(form, s) : say("call", form, ...args(s.args));
  if (e.bypassAll || e.bypass.length > 0)
    form = say("ignoring", form, ...(e.bypassAll ? ["*"] : [...e.bypass].sort()));
  return form;
}

/** Whether nothing in scope is called like `head`: it names a type or a service. */
function namesNoValue(head: NameRef): boolean {
  return !envForNode(head).resolve(head.name);
}

function memberOf(receiver: string, s: MemberSuffix): string {
  const decl = memberDeclaration(s);
  if (decl && isCallable(decl)) return call(decl, s.member, receiver, s.args);
  const written = decl && isRecordMember(decl) ? qualifiedName(decl, s.member) : s.member;
  const extra = [
    ...s.sort.map((x) =>
      say("by", x.path.segments.map((p) => p.name).join("."), x.direction ?? "asc"),
    ),
    ...(s.throwKind ? [s.throwKind] : []),
  ];
  // A builtin without arguments reads the same with and without its parentheses.
  return s.args.length === 0 && extra.length === 0
    ? say("member", receiver, written)
    : say("call", written, receiver, ...args(s.args), ...extra);
}

// ---------------------------------------------------------------------------
// Operators and types
// ---------------------------------------------------------------------------

/** `a - b - c` is `sub(sub(a,b),c)` whether its parentheses are written or not; `??`
 *  groups to the right, and `and` / `or` take all their operands at once, since
 *  grouping them changes no result. */
function chain(head: Expression, ops: BinaryChain["ops"], rest: readonly Expression[]): string {
  const operands = [head, ...rest];
  const first = OPERATOR[ops[0]!];
  if (first === "and" || first === "or")
    return say(first, ...operands.flatMap((e) => operandsOf(e, first)));
  if (first === "else")
    return operands
      .slice(0, -1)
      .reduceRight((right, e) => say(first, expr(e), right), expr(operands.at(-1)!));
  return rest.reduce((left, e, i) => say(OPERATOR[ops[i]!], left, expr(e)), expr(head));
}

/** The operands `e` adds to a chain of `op`: its own when it is one too. */
function operandsOf(e: Expression, op: string): string[] {
  if (isParenExpr(e)) return operandsOf(e.inner, op);
  return e.$type === "BinaryChain" && OPERATOR[e.ops[0]!] === op
    ? [e.head, ...e.rest].flatMap((x) => operandsOf(x, op))
    : [expr(e)];
}

const BASE_TYPE: Forms<BaseType> = {
  PrimitiveType: (t) => t.name,
  NamedType: (t) => reference(t.target, t),
  IdType: (t) => `${reference(t.target, t)} id`,
  SelfType: () => "Self",
  SlotType: () => "slot",
  ActionType: () => "action",
};

/** The declaration `ref` names, with its context where that is not the one `from`
 *  stands in: `Country` inside `Geo` and `Geo.Country` inside it are the same. */
function reference(ref: Reference<AstNode & { name?: string }>, from: AstNode): string {
  const target = ref.ref;
  if (!target?.name) return ref.$refText;
  const home = AstUtils.getContainerOfType(target, isBoundedContext);
  return home && home !== AstUtils.getContainerOfType(from, isBoundedContext)
    ? `${home.name}.${target.name}`
    : target.name;
}

/** What an arm of a `match` stands for: a variant type, or, over an enum, the value it
 *  names as a formula would (`Draft` and `Status.Draft` alike) or `null`. */
function armCase(arm: VariantArm | VariantStmtArm): string {
  if (arm.absent) return "null";
  const matched = matchedEnum(arm.$container);
  const written = matched && enumArmName(arm);
  if (written) return say("enum", `${matched.name}.${enumValueNamed(written, matched.name)}`);
  return arm.varType ? typeAtom(arm.varType) : (arm.valueName ?? "");
}

function typeAtom(t: Pick<TypeAtom, "base" | "array" | "optional" | "ctors">): string {
  const base = (BASE_TYPE[t.base.$type] as (x: BaseType) => string)(t.base);
  return `${[base, ...t.ctors].join(" ")}${t.array ? "[]" : ""}${t.optional ? "?" : ""}`;
}

function typeRef(t: TypeRef): string {
  return [typeAtom(t), ...t.alternatives.map(typeAtom)].join("|");
}
