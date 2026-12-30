import { listEqualityPlan } from "../../ir/plan/list-equality.js";
import { numericOpPlan } from "../../ir/plan/numeric-op.js";
import { sortKeyOf } from "../../ir/plan/sort-order.js";
import { unionInstanceName } from "../../ir/stdlib/unions.js";
import type { BinOp, ExprIR, LiteralKind, TypeIR } from "../../ir/types/loom-ir.js";
import { nullComparison } from "../../ir/util/comparison-operands.js";
import type { ExistsReadNode } from "../../ir/util/in-app-exists.js";
import { bodyTypeOf } from "../../util/expr-body-type.js";
import { formatTokens, patternFromRenderedLiteral } from "../../util/format-pattern.js";
import { intrinsicKey } from "../../util/intrinsics.js";
import {
  escapePythonIdent,
  pythonIdent,
  pythonWireIdent,
  snake,
  upperFirst,
  workflowFnSnake,
} from "../../util/naming.js";
import {
  checkedBinaryKind,
  checkedUnaryKind,
  DECLARED_INT_RANGE,
  type IntegralKind,
} from "../_expr/checked-int.js";
import {
  type CallExpr,
  type ExprTarget,
  type MemberExpr,
  type MethodCallExpr,
  type NewExpr,
  type RefExpr,
  renderExprWith,
} from "../_expr/target.js";
import { pyRef } from "../_imports/python.js";
import { renderTypeWith, type TypeTarget } from "../_type/target.js";
import { PY_CALENDAR_DATE } from "./emit/calendar-date.js";
import { numericHelper } from "./emit/numeric.js";
import { PYM, vDomainService, vRepo } from "./layout.js";
import { PY, pyIdType, pyNewId, pyVoOrEnum } from "./py-symbols.js";

// ---------------------------------------------------------------------------
// Expression renderer for the Python backend.
//
// Same shape as the TS / .NET renderers — consumes fully-resolved Loom
// ExprIR; output is idiomatic Python 3.13.  The 17-arm dispatch +
// recursion live in `../_expr/target.ts`; this file is the Python leaf
// table (`PY_TARGET`) plus the thin `renderPyExpr` entry point.
//
// Naming: the DSL's lowerCamelCase folds to snake_case on every
// identifier the backend owns (fields, params, lets, methods) — the
// Python analogue of .NET's `upperFirst` pascalisation.  Class-ish
// names (enums, VOs, events, parts) keep their DSL casing.
//
// Privacy: DSL `function`s and private operations render as
// `_`-prefixed methods; public operations are bare snake_case.  Both
// `callKind`s that can appear inside a body (`function` /
// `private-operation`) target the `_`-prefixed spelling.
// ---------------------------------------------------------------------------

export interface PyRenderContext {
  /** Rendered name for the implicit receiver (`self` by default). */
  thisName: string;
  /** Override for a `current-user` ref — the local the ambient principal was
   *  read into.  The read-mask projection (`to_wire_masked`) sets it so its
   *  fail-closed predicate reads a narrowed local, not a bare `current_user`
   *  that would clash with the ambient getter of the same name. */
  currentUserExpr?: string;
  /** Variant-`match` binding side-channel (variant-match.md) — maps a bound
   *  name to the scrutinee text it aliases inside an arm's value. */
  matchBindings?: ReadonlyMap<string, string>;
  /** Render `this`-family field refs as the VERBATIM (camelCase) wire name
   *  off `thisName` — `self.commitSha` — instead of the snake_case domain
   *  spelling.  Set when rendering a predicate against a request DTO (the
   *  Pydantic `@model_validator` for cross-field invariants), whose fields
   *  keep the wire casing. */
  wireField?: boolean;
  /* (There is no `fnPrefix` seam any more.  It existed because aggregate
   *  `function`s were emitted `def _<name>` while VO functions were public,
   *  so the VO emitter had to pass `""` to cancel it.  Aggregate functions
   *  are public too now — the same members the routes and workflows already
   *  called by their unprefixed name — so both sides spell one name and the
   *  only remaining `_` is a genuinely `private` OPERATION, keyed off
   *  `targetPrivate` at the one call site that needs it.) */
  /** Handler record-param names (M-T5.10 handler-param rewrite): a
   *  `command`/`query` request RECORD param is FLATTENED into its fields as
   *  local `def` params, so a `cmd.<field>` member access in the handler body
   *  must resolve to the flat field local (`<snake(field)>`), NOT attribute
   *  access on a `cmd` object.  Set only by the explicit-handler emitter; the
   *  aggregate / workflow render contexts leave it undefined (byte-identical). */
  recordParamNames?: ReadonlySet<string>;
  /** Read-repo handle expressions to PREPEND to a `domain-service` call's
   *  arguments (domain-services.md rev. 4 — the `reading` tier).  A
   *  `reading` service operation takes one read-repo parameter per repository
   *  it reads; the orchestrating caller (a `workflow`) supplies the matching
   *  repo handle here, keyed by `<service>.<op>`.  Returns `[]` (or is absent)
   *  for a PURE service call, which therefore stays byte-identical.  Only the
   *  workflow path wires this — aggregate-op render contexts leave it undefined
   *  (and the validator forbids them calling a non-pure service anyway). */
  readRepoArgs?: (service: string, op: string) => string[];
  /** The repository method a criterion or retrieval read runs
   *  (`queryMethodName` over the body's context).  Set wherever a body may
   *  read a repository. */
  queryMethod?: (retrieval: string) => string;
  /** Text an operation-PARAMETER ref renders as, overriding the default
   *  snake-cased parameter name.  A hoisted `requires` gate (op-gates.ts) is
   *  evaluated by the CALLER, where the operation's arguments are not yet
   *  bound to locals — they live at whatever the call site reads them from
   *  (`body.<name>` on a route).  Unset everywhere the parameters really are
   *  in scope, which keeps every existing render byte-identical. */
  paramExpr?: (name: string) => string | undefined;
}

const DEFAULT: PyRenderContext = { thisName: "self" };

const PY_TARGET: ExprTarget<PyRenderContext> = {
  // Python chains comparisons: bare `a < b == c` reads `a < b and b == c`.
  grouping: { groupNestedComparisons: true },
  // Python double-quoted string literals don't interpolate (that needs an
  // `f"…"` prefix the emitter never uses for a splice) — JSON's escaping is
  // already correct Python syntax (_expr/target.ts).
  escapeStringLiteral: (value) => JSON.stringify(value),
  literal: renderLiteral,
  id: (ctx) => (ctx.thisName === "self" ? "self._id" : `${ctx.thisName}.id`),
  ref: renderRef,
  member: renderMember,
  methodCall: renderMethodCall,
  call: renderCall,
  domainServiceCall(args, serviceRef) {
    // `quote(cart, customer)` — bare module-level function (snake-cased).
    // Written through its import marker: the module that renders the call
    // imports the function (M-T9.84 — replaces the domainServiceImportLines
    // mirror walks).
    return `${pyRef(vDomainService(serviceRef.service), snake(serviceRef.op))}(${args.join(", ")})`;
  },
  lambda(param, body) {
    const p = escapePythonIdent(snake(param));
    if (body !== undefined) return `lambda ${p}: ${body}`;
    return `lambda ${p}: None  # block-body lambda — page metamodel territory`;
  },
  newPart: renderNew,
  // Bare object literals only appear in e2e contexts; in operation bodies
  // this branch is unreachable (the validator rejects them).
  object: (fields) => `{${fields.map((f) => `"${f.name}": ${f.value}`).join(", ")}}`,
  unary: (op, operand, e) => {
    // `!exists …` flips the identity test rather than wrapping it: ruff's E714
    // refuses `not (x is not None)`.
    if (op === "!" && isExistsRead(e.operand) && operand.endsWith(NOT_NONE)) {
      return `${operand.slice(0, -NOT_NONE.length)} is None)`;
    }
    return op === "!" ? `not ${operand}` : pyCheckedInt(`${op}${operand}`, checkedUnaryKind(e));
  },
  binary: renderBinary,
  ternary: (cond, then, otherwise) => `(${then} if ${cond} else ${otherwise})`,
  // A one-element comprehension binds the left once without a walrus (illegal
  // inside a comprehension's iterable, where `all(...)`/`sum(...)` receivers
  // land) and keeps the fallback lazy.  The comprehension scope isolates the
  // name, so nested coalesces cannot collide.
  coalesce: (left, fallback) =>
    `[__value if __value is not None else ${fallback} for __value in (${left},)][0]`,
  convert: (value, e) => renderPyConvert(e.target, e.from, value),
  // Transparent i18n wrapper (M-T1.11) — drop the format, emit the operand.
  i18nFormat: (inner) => inner,
  // A5 temporal: a Loom ABSOLUTE duration value is a stdlib
  // `datetime.timedelta` on this backend, so `duration ± duration` /
  // `duration * int` and `datetime ± duration` all fall through to the
  // native operators in `renderBinary`.  `PY.timedelta` derives the import.
  duration: (unit, amount) => {
    switch (unit) {
      case "days":
        return `${PY.timedelta}(days=(${amount}))`;
      case "hours":
        return `${PY.timedelta}(hours=(${amount}))`;
      case "minutes":
        return `${PY.timedelta}(minutes=(${amount}))`;
    }
  },
  match(arms, otherwise) {
    // Python's `match` is a statement — lower to chained conditional
    // expressions so the result composes in any expression position.
    // Same right-fold as the TS/C# renderers.
    let out = otherwise ?? "None";
    for (const arm of [...arms].reverse()) {
      out = `(${arm.value} if ${arm.cond} else ${out})`;
    }
    return out;
  },
  // Variant-`match` (variant-match.md) — Python has no expression-level
  // pattern match, so (like TS) fold to a chained conditional on the union's
  // `type` discriminator (`subject["type"] == "<tag>"`).  The binding is an
  // alias of the scrutinee dict (`bindingRefText` returns the subject), and a
  // field read off it subscripts (see renderMember).  With no `else`, an
  // exhaustive variant match folds the last arm as the tail (no spurious None).
  matchVariant(m) {
    if (m.arms.length === 0) return m.otherwise ?? "None";
    const arms = [...m.arms];
    let out: string;
    let rest: typeof arms;
    if (m.otherwise !== undefined) {
      out = m.otherwise;
      rest = arms;
    } else {
      out = arms[arms.length - 1]!.value;
      rest = arms.slice(0, -1);
    }
    for (const arm of [...rest].reverse()) {
      out = `(${arm.value} if ${m.subject}["type"] == ${JSON.stringify(arm.tag)} else ${out})`;
    }
    return out;
  },
  // No real bound variable in a conditional expression — the binding aliases
  // the scrutinee dict (the subject text).
  bindingRefText: (_binding, subject) => subject,
  scalarVariantValue: (carrier) => `${carrier}["value"]`,
  // Union-find repos return `Agg | None` (payloads.md §Union finds); `is not
  // None` keeps the emit clean under ruff's default E711 gate.
  absenceCheck: (subject) => `${subject} is not None`,
  list: (elements) => `[${elements.join(", ")}]`,
  // An in-app `exists`: every route takes the request's `session`, so the
  // quantified aggregate's repository is constructed in place, as `_repo` does.
  existsRead: (e, args) => `(${existsReadCall(e, args)} is not None)`,
};

const NOT_NONE = " is not None)";

/** The awaited synthesized-find call behind an in-app `exists`. */
function existsReadCall(e: ExistsReadNode, args: readonly string[]): string {
  const repo = pyRef(vRepo(e.aggregate), `${e.aggregate}Repository`);
  const events = pyRef(PYM.events, "NoopDomainEventDispatcher");
  return `(await ${repo}(session, ${events}()).${snake(e.read.find)}(${args.join(", ")}))`;
}

function isExistsRead(e: ExprIR): boolean {
  const inner = e.kind === "paren" ? e.inner : e;
  return inner.kind === "exists" && inner.read !== undefined;
}

export function renderPyExpr(e: ExprIR, ctx: PyRenderContext = DEFAULT): string {
  return renderExprWith(e, PY_TARGET, ctx);
}

/** The condition for an `if <cond>:` that fires when `e` is FALSE — used by
 *  precondition/requires guards. A `x.contains(y)` membership renders as
 *  `(y in x)`; its negation is `y not in x`, so the guard emits `if y not in x:`
 *  instead of `if not (y in x):` (ruff E713). Everything else falls back to
 *  `not (<rendered>)`. */
export function renderPyNegatedGuard(e: ExprIR, ctx: PyRenderContext = DEFAULT): string {
  if (e.kind === "method-call" && e.isCollectionOp && e.member === "contains") {
    const recv = renderPyExpr(e.receiver, ctx);
    const arg = e.args[0] ? renderPyExpr(e.args[0], ctx) : "None";
    return `${arg} not in ${recv}`;
  }
  // `x == null` / `x != null` negate by FLIPPING the identity test, not by
  // wrapping it: `renderBinary` renders these as `x is None` / `x is not None`
  // (E711), and `not (x is None)` is then ruff **E714** ("test for object
  // identity should be `is not`").  The parentheses do not help — ruff's E714
  // is AST-based, unlike pycodestyle's regex, so it sees `UnaryOp(Not,
  // Compare(Is))` whatever the source spelling.  Two emitted sites hit it: an
  // `operation … when <field> == null` state gate, in the aggregate method AND
  // in its route pre-check (F-015).
  {
    const inner = e.kind === "paren" ? e.inner : e;
    const nullTest =
      inner.kind === "binary" ? nullComparison(inner.op, inner.left, inner.right) : null;
    if (nullTest) {
      // `negated` is `!=` (`is not None`), whose negation is `is None`.
      return `${renderPyExpr(nullTest.operand, ctx)} is ${nullTest.negated ? "" : "not "}None`;
    }
  }
  // An in-app `exists` negates to `is None` for the same reason (E714), and
  // `!exists` back to `is not None`.
  {
    const inner = e.kind === "paren" ? e.inner : e;
    if (inner.kind === "unary" && inner.op === "!" && isExistsRead(inner.operand)) {
      return renderPyExpr(inner.operand, ctx);
    }
    const text = renderPyExpr(e, ctx);
    if (isExistsRead(e) && text.endsWith(NOT_NONE)) {
      return `${text.slice(0, -NOT_NONE.length)} is None)`;
    }
    return `not (${text})`;
  }
}

/**
 * Render an explicit conversion (`string(age)`, `money(x)`, …) for the
 * Python backend.  Per-(from, target) pair so each emit matches the
 * host idiom:
 *   string(x: datetime)  → `x.isoformat()`  (ISO 8601, parity with "O"/.toISOString)
 *   string(x: other)     → `str(x)`
 *   long(x)              → `int(x)`
 *   decimal(x: money)    → `float(x)`       (lossy, explicit — like TS .toNumber())
 *   decimal(x: other)    → `float(x)`
 *   money(x: money)      → `x`              (no-op)
 *   money(x: other)      → `Decimal(str(x))` (str-wrap avoids float artifacts)
 */
function renderPyConvert(target: string, from: string | undefined, v: string): string {
  if (target === "string") {
    if (from === "datetime") return `${v}.isoformat()`;
    // `date.isoformat()` is `YYYY-MM-DD` — the calendar-date wire form.
    if (from === "date") return `${v}.isoformat()`;
    return `str(${v})`;
  }
  if (target === "long") {
    if (from === "long") return v;
    return `int(${v})`;
  }
  if (target === "decimal") {
    if (from === "decimal") return v;
    return `float(${v})`;
  }
  if (target === "money") {
    if (from === "money") return v;
    return `${PY.Decimal}(str(${v}))`;
  }
  return v;
}

function renderLiteral(lit: LiteralKind, value: string): string {
  if (lit === "string") return JSON.stringify(value);
  if (lit === "now") return `${PY.datetime}.now(${PY.UTC})`;
  if (lit === "null") return "None";
  if (lit === "money") return `${PY.Decimal}(${JSON.stringify(value)})`;
  if (lit === "bool") return value === "true" ? "True" : "False";
  // int, long, decimal — value stored as source-compatible string.
  return value;
}

function renderRef(e: RefExpr, ctx: PyRenderContext): string {
  const fromOutside = ctx.thisName !== "self";
  switch (e.refKind) {
    case "let":
    case "lambda":
      // Locals introduced inside the body; escape keyword collisions so the
      // use matches the (also-escaped) binding.
      return escapePythonIdent(snake(e.name));
    case "param":
      // A hoisted `requires` gate (op-gates.ts) is evaluated by the CALLER,
      // where the operation's params are not locals — `paramExpr` names what
      // the call site reads each one from.  Checked first because it is an
      // explicit per-render remap; it is unset everywhere the params really
      // are in scope, including the wire-refine path below.
      if (ctx.paramExpr) {
        const mapped = ctx.paramExpr(e.name);
        if (mapped !== undefined) return mapped;
      }
      // Wire DTO (`wireField`): an operation's params ARE the request model's
      // own fields, carried verbatim in camelCase — exactly like `this-prop`
      // below.  Without this the `@model_validator` refine for a named (or
      // cross-field) PRECONDITION rendered a bare `amount >= 1`, which is an
      // `F821 Undefined name` — a NameError at request time.  It went unseen
      // because an UNNAMED single-field precondition never reaches the
      // refine (it becomes `Field(ge=1)`), and no fixture compiled a named
      // one until `test/fixtures/corpus/validation-messages.ddd`.
      if (ctx.wireField) return `${ctx.thisName}.${pythonWireIdent(e.name)}`;
      return pythonIdent(e.name);
    case "this-prop":
      // Wire DTO: the verbatim camelCase attribute.  Inside the aggregate
      // class: the private backing field.  Outside (row scope, e.g. projection
      // reads): the public property.
      if (ctx.wireField) return `${ctx.thisName}.${pythonWireIdent(e.name)}`;
      return fromOutside ? `${ctx.thisName}.${pythonIdent(e.name)}` : `self._${snake(e.name)}`;
    case "this-vo-prop":
    case "this-derived":
      if (ctx.wireField) return `${ctx.thisName}.${pythonWireIdent(e.name)}`;
      return `${ctx.thisName}.${pythonIdent(e.name)}`;
    case "helper-fn":
      return `${ctx.thisName}.${pythonIdent(e.name)}`;
    case "workflow-fn":
      // Bare reference to a workflow helper — the module-scoped `def` name.
      return workflowFnSnake(e.wfScope!, e.name);
    case "enum-value":
      return `${e.enumName ? pyVoOrEnum(e.enumName) : e.enumName}.${pythonWireIdent(e.name)}`;
    case "match-binding":
      // Variant-`match` binding (variant-match.md): Python has no
      // expression-level pattern binding, so the bound name is an alias of the
      // scrutinee dict — render the subject text installed in `ctx.matchBindings`.
      return ctx.matchBindings?.get(e.name) ?? pythonIdent(e.name);
    case "current-user":
      return ctx.currentUserExpr ?? "current_user";
    default:
      // `refKind === "unknown"` is intentional for some positions
      // (member-chain receivers rendered verbatim) — same contract as
      // the TS/.NET renderers.
      return e.name;
  }
}

function renderMember(recv: string, e: MemberExpr, ctx: PyRenderContext): string {
  // Handler record-param field access (M-T5.10 handler-param rewrite): a
  // `command`/`query` record param is FLATTENED into its fields as local `def`
  // params, so `cmd.<field>` resolves to the flat field local (`<snake(field)>`),
  // not attribute access on a `cmd` object (there is no such local).  Only the
  // explicit-handler emitter installs `recordParamNames`.
  if (
    ctx.recordParamNames &&
    e.receiver.kind === "ref" &&
    e.receiver.refKind === "param" &&
    ctx.recordParamNames.has(e.receiver.name)
  ) {
    return pythonIdent(e.member);
  }
  // Variant-`match` binding (variant-match.md): a union result is the tagged
  // dict `{"type": tag, **fields}` (see render-stmt's union return), so a field
  // read off the bound variant is a subscript, not an attribute.  The key is
  // the verbatim field name the value dict was built with.  `dict[str, object]`
  // subscripting yields `object`, so cast to the resolved member type to keep
  // `mypy --strict` happy.
  if (e.receiver.kind === "ref" && e.receiver.refKind === "match-binding") {
    return `${PY.cast}(${renderPyType(e.memberType)}, ${recv}[${JSON.stringify(e.member)}])`;
  }
  // Collection / string sizes go through the `len` builtin.
  if (e.receiverType.kind === "array" && (e.member === "count" || e.member === "length")) {
    return `len(${recv})`;
  }
  // `distinct` is property-style (no parens, like `count`) — route the
  // member-node form through the shared collection-op table.
  if (e.receiverType.kind === "array" && e.member === "distinct") {
    return PY_COLLECTION_RENDERERS.distinct!(recv, []);
  }
  if (
    e.receiverType.kind === "primitive" &&
    e.receiverType.name === "string" &&
    e.member === "length"
  ) {
    return `len(${recv})`;
  }
  return `${recv}.${pythonIdent(e.member)}`;
}

// Scalar-intrinsic snippet table (src/util/intrinsics.ts) — one arm per
// catalogue row, keyed `<receiver>.<name>`.  Consulted BEFORE the default
// fallthrough below: the default snake-cases the DSL member onto the
// receiver (`.trim()`), which is not a Python string method — the catalogue
// snippet owns the host spelling (`.strip()`).  Exported so the intrinsic
// completeness test can pin that every catalogue row has a Python arm.
export const PY_INTRINSIC_RENDERERS: Record<string, (recv: string, args: string[]) => string> = {
  "string.uncheckedInt": (recv) => `int(${recv})`,
  "string.uncheckedLong": (recv) => `int(${recv})`,
  "string.uncheckedDecimal": (recv) => `float(${recv})`,
  "string.uncheckedDate": (recv) => `${PY.datetime}.fromisoformat(${recv}).date()`,
  "string.trim": (recv) => `${recv}.strip()`,
  "string.toUpper": (recv) => `${recv}.upper()`,
  "string.toLower": (recv) => `${recv}.lower()`,
  // 0-based, clamping, counted in CODE POINTS like `.length` (the catalogue
  // contract) — Python slicing is all three natively.  Space around the slice colon is the
  // black/ruff-format style for non-trivial slice operands.
  "string.substring": (recv, args) =>
    args.length > 1 ? `${recv}[${args[0]} : (${args[0]}) + (${args[1]})]` : `${recv}[${args[0]} :]`,
  "string.startsWith": (recv, args) => `${recv}.startswith(${args[0]})`,
  "string.endsWith": (recv, args) => `${recv}.endswith(${args[0]})`,
  // String-receiver `contains` is the intrinsic (lowering keys
  // `isCollectionOp` off the receiver type) — parenthesised so the `in`
  // expression composes in any position (`not (x in s)`).
  "string.contains": (recv, args) => `(${args[0]} in ${recv})`,
  "string.replace": (recv, args) => `${recv}.replace(${args[0]}, ${args[1]})`,
  "string.split": (recv, args) => `${recv}.split(${args[0]})`,
  // ---- numerics (A3 math batch) -------------------------------------------
  // abs/min/max are Python builtins that work uniformly across int (int/long),
  // float (decimal), and Decimal (money) receivers.
  "int.abs": (recv) => `abs(${recv})`,
  "long.abs": (recv) => `abs(${recv})`,
  "decimal.abs": (recv) => `abs(${recv})`,
  "money.abs": (recv) => `abs(${recv})`,
  // Truncating integer division (toward zero) — `int(a / b)`, NOT `//` (which
  // floors negatives); `int()` on the float quotient truncates toward zero.
  // `int(a / b)` would round-trip through a float — exact only below 2**53, and
  // Python's ints are arbitrary precision, so the loss is real and silent.  `//`
  // is exact but FLOORS, which disagrees with java/.NET/elixir/node on negative
  // operands.  `trunc_div` (app/kernel/numeric.py, imported where it is
  // used) is both exact and truncating — the intrinsic's whole
  // contract is a deterministic cross-backend truncating division.
  "int.divTrunc": (recv, args) => `${numericHelper("trunc_div")}(${recv}, ${args[0]})`,
  "long.divTrunc": (recv, args) => `${numericHelper("trunc_div")}(${recv}, ${args[0]})`,
  "int.min": (recv, args) => `min(${recv}, ${args[0]})`,
  "long.min": (recv, args) => `min(${recv}, ${args[0]})`,
  "decimal.min": (recv, args) => `min(${recv}, ${args[0]})`,
  "money.min": (recv, args) => `min(${recv}, ${args[0]})`,
  "int.max": (recv, args) => `max(${recv}, ${args[0]})`,
  "long.max": (recv, args) => `max(${recv}, ${args[0]})`,
  "decimal.max": (recv, args) => `max(${recv}, ${args[0]})`,
  "money.max": (recv, args) => `max(${recv}, ${args[0]})`,
  // `round(places?)` is HALF-EVEN by catalogue contract, on the exact decimal
  // value — Python's builtin round() works on the binary float, so it must NOT
  // appear here.
  // `decimal` is a `float` in the domain, but rounding is decimal ARITHMETIC
  // (RS-37): the float path (`floor(|x|·10^p + 0.5)`) rounded a tie the double
  // cannot represent — `1.005` is 1.00499… in binary.  Quantize the
  // shortest-repr `Decimal` half-even and narrow back to `float`.
  "decimal.round": (recv, args) =>
    `float(${PY.Decimal}(str(${recv})).quantize(${PY.Decimal}(1).scaleb(-(${args[0] ?? "0"})), rounding="ROUND_HALF_EVEN"))`,
  // Decimal path: quantize to 10^-places with the explicit ROUND_HALF_EVEN
  // mode (never the ambient context's).  Stays Decimal.
  "money.round": (recv, args) =>
    `${recv}.quantize(${PY.Decimal}(1).scaleb(-(${args[0] ?? "0"})), rounding="ROUND_HALF_EVEN")`,
  // floor/ceil KEEP the receiver type (catalogue contract): float-wrapped on
  // the float-backed decimal (math.floor/ceil return int), to_integral_value
  // on money so the result stays Decimal.
  "decimal.floor": (recv) => `float(${PY.math}.floor(${recv}))`,
  "decimal.ceil": (recv) => `float(${PY.math}.ceil(${recv}))`,
  "money.floor": (recv) => `${recv}.to_integral_value(rounding="ROUND_FLOOR")`,
  "money.ceil": (recv) => `${recv}.to_integral_value(rounding="ROUND_CEILING")`,
  // ---- datetime — midnight UTC of the receiver's day (catalogue contract).
  // Columns are `DateTime(timezone=True)`, so the value is tz-aware;
  // `astimezone(UTC)` makes the day boundary UTC regardless of the incoming
  // offset before the fields are zeroed.
  "datetime.startOfDay": (recv) =>
    `${recv}.astimezone(${PY.UTC}).replace(hour=0, minute=0, second=0, microsecond=0)`,
  // The UTC calendar date of the (tz-aware) instant.
  "datetime.toDate": (recv) => `${recv}.astimezone(${PY.UTC}).date()`,
  // ---- date — `datetime.date`; subtracting two dates is a `timedelta` whose
  // `.days` is the exact signed whole-day distance.
  "date.year": (recv) => `${recv}.year`,
  "date.month": (recv) => `${recv}.month`,
  "date.day": (recv) => `${recv}.day`,
  "date.daysUntil": (recv, args) => `((${args[0]}) - (${recv})).days`,
  // Calendar arithmetic with the catalogue's end-of-month clamp.  `t` is the
  // target month as a running month count (year * 12 + 0-based month), so
  // floor division and modulo give its year and month for a negative step too.
  "date.addDays": (recv, args) => `((${recv}) + ${PY.timedelta}(days=(${args[0]})))`,
  "date.addMonths": (recv, args) => pyShiftMonths(recv, `(${args[0]})`),
  "date.addYears": (recv, args) => pyShiftMonths(recv, `(${args[0]}) * 12`),
  "date.startOfMonth": (recv) => `(${recv}).replace(day=1)`,
  "date.endOfMonth": (recv) =>
    `(lambda __day: __day.replace(day=${PY.calendar}.monthrange(__day.year, __day.month)[1]))(${recv})`,
  "date.monthsUntil": (recv, args) =>
    `(lambda __start, __end: (lambda __months, __last_day: __months - (1 if __months > 0 and __last_day > __end.day else 0) + (1 if __months < 0 and __last_day < __end.day else 0))((__end.year - __start.year) * 12 + __end.month - __start.month, min(__start.day, ${PY.calendar}.monthrange(__end.year, __end.month)[1])))(${recv}, ${args[0]})`,
  // ---- duration — a `timedelta`.  Its exact microsecond count, divided with
  // truncation toward zero (Python's `//` floors, so a negative count is
  // divided by magnitude and the sign restored).
  "duration.toDays": (recv) => pyTruncUnits(recv, 86_400_000_000),
  "duration.toHours": (recv) => pyTruncUnits(recv, 3_600_000_000),
  "duration.toMinutes": (recv) => pyTruncUnits(recv, 60_000_000),
  // ---- formatting — invariant text (the catalogue contract).  `len` counts
  // code points, the unit of `.length`.
  "string.padStart": (recv, args) =>
    `(lambda __text, __width, __fill: (__fill * __width)[:__width] + __text)(${recv}, max(0, (${args[0]}) - len(${recv})), ${args[1]})`,
  "string.padEnd": (recv, args) =>
    `(lambda __text, __width, __fill: __text + (__fill * __width)[:__width])(${recv}, max(0, (${args[0]}) - len(${recv})), ${args[1]})`,
  "date.format": (recv, args) => pyDateFormat(`(${recv})`, args[0]!),
  "datetime.format": (recv, args) => pyDateFormat(`(${recv}).astimezone(${PY.UTC})`, args[0]!),
  "decimal.format": (recv, args) => pyFixed(`${PY.Decimal}(str(${recv}))`, args[0]!),
  "money.format": (recv, args) => pyFixed(`(${recv})`, args[0]!),
};

function renderMethodCall(
  recv: string,
  args: string[],
  e: MethodCallExpr,
  _ctx: PyRenderContext,
): string {
  if (e.isCollectionOp) {
    return renderCollectionOp(recv, e.member, args, e);
  }
  // `string.matches(pattern)` → `re.search(...) is not None` (search
  // semantics match TS `.test` / C# `Regex.IsMatch`).
  if (
    e.member === "matches" &&
    e.receiverType.kind === "primitive" &&
    e.receiverType.name === "string" &&
    args.length === 1
  ) {
    return `${PY.re}.search(${args[0]}, ${recv}) is not None`;
  }
  if (e.receiverType.kind === "primitive") {
    const intrinsic = PY_INTRINSIC_RENDERERS[intrinsicKey(e.receiverType.name, e.member)];
    if (intrinsic) return intrinsic(recv, args);
  }
  return `${recv}.${pythonIdent(e.member)}(${args.join(", ")})`;
}

/** True iff a `sum` reduction accumulates MONEY (Python `Decimal`) — the λ-body
 *  type for `sum(λ)`, the receiver's element type for a no-arg `money[]` sum.
 *  Loom `decimal` renders as a Python `float` and is deliberately excluded: it
 *  needs no explicit start.  Elixir's `sumBodyIsDecimalStruct` is the same probe
 *  with a wider net (money AND decimal are both `%Decimal{}` there). */
export function sumIsMoney(e: MethodCallExpr | undefined): boolean {
  if (!e) return false;
  const lam = e.args[0];
  if (lam?.kind === "lambda" && lam.body) {
    const bodyT = bodyTypeOf(lam.body);
    return bodyT?.kind === "primitive" && bodyT.name === "money";
  }
  const rt = e.receiverType.kind === "optional" ? e.receiverType.inner : e.receiverType;
  const elem = rt.kind === "array" ? rt.element : undefined;
  return elem?.kind === "primitive" && elem.name === "money";
}

/** True iff a `sum` reduction accumulates a plain `decimal` (a Python `float`
 *  in the domain) — the `decimal` twin of `sumIsMoney`, folded exactly
 *  (RS-37). */
export function sumIsDecimal(e: MethodCallExpr | undefined): boolean {
  if (!e) return false;
  const lam = e.args[0];
  const bodyT =
    lam?.kind === "lambda" && lam.body
      ? bodyTypeOf(lam.body)
      : (() => {
          const rt = e.receiverType.kind === "optional" ? e.receiverType.inner : e.receiverType;
          return rt.kind === "array" ? rt.element : undefined;
        })();
  return bodyT?.kind === "primitive" && bodyT.name === "decimal";
}

/** True iff `e.args[1]` is the boolean literal `true` (a `sortBy(λ, true)`
 *  descending flag — the only collection op carrying a 2nd arg). */
function isDescendingSort(e: MethodCallExpr): boolean {
  const flag = e.args[1];
  return flag?.kind === "literal" && flag.lit === "bool" && flag.value === "true";
}

/** Keyed renderer table — one entry per collection op (see the completeness
 *  pin `test/generator/collection-op-completeness.test.ts`).  Collection
 *  lambdas arrive rendered as `lambda x: …`; comprehension shapes apply them
 *  to a hygienic loop variable via `applied`. */
export const PY_COLLECTION_RENDERERS: Record<
  string,
  (recv: string, args: string[], e?: MethodCallExpr) => string
> = {
  count: (recv) => `len(${recv})`,
  // A money sum needs an explicit `Decimal(0)` start.  Bare `sum(...)` seeds
  // the accumulator with int `0`, which typeshed reflects as
  // `Decimal | Literal[0]` — a `mypy --strict` failure where the result feeds
  // a `Decimal`, and at runtime an EMPTY collection yields int `0` where Java
  // gives `BigDecimal.ZERO` and .NET `0m`.  int/long/decimal need no start:
  // Loom `decimal` is a Python `float`, and `float | Literal[0]` collapses to
  // `float` under mypy's numeric tower.
  sum: (recv, args, e) => {
    // A generator expression must be parenthesised when it isn't the sole
    // argument, hence the two spellings.
    // A `decimal` fold is decimal ARITHMETIC (RS-37): `sum` over floats is
    // binary (`[0.1, 0.2]` → 0.30000000000000004).  Lift each element through
    // `Decimal(str(…))`, fold from `Decimal(0)`, narrow once.
    if (sumIsDecimal(e)) {
      const elem = args.length === 1 ? `(${args[0]})(__item)` : "__item";
      return `float(sum((${PY.Decimal}(str(${elem})) for __item in ${recv}), ${PY.Decimal}(0)))`;
    }
    if (!sumIsMoney(e)) {
      return args.length === 1 ? `sum((${args[0]})(__item) for __item in ${recv})` : `sum(${recv})`;
    }
    return args.length === 1
      ? `sum(((${args[0]})(__item) for __item in ${recv}), ${PY.Decimal}(0))`
      : `sum(${recv}, ${PY.Decimal}(0))`;
  },
  all: (recv, args) =>
    args.length === 1 ? `all((${args[0]})(__item) for __item in ${recv})` : "True",
  any: (recv, args) =>
    args.length === 1 ? `any((${args[0]})(__item) for __item in ${recv})` : `len(${recv}) > 0`,
  contains: (recv, args) => `${args[0] ?? "None"} in ${recv}`,
  where: (recv, args) =>
    args.length === 1 ? `[__item for __item in ${recv} if (${args[0]})(__item)]` : `list(${recv})`,
  first: (recv) => `${recv}[0]`,
  firstOrNull: (recv) => `(${recv}[0] if ${recv} else None)`,
  map: (recv, args) => `[(${args[0]})(__item) for __item in ${recv}]`,
  // The one sort order (`src/ir/plan/sort-order.ts`): `sorted` is stable and
  // `reverse=True` keeps ties in order; `str` compares by code point and a
  // `StrEnum` member by its name.  An absent key sorts last ascending: the key
  // becomes `(absent, value)`, which also keeps `None` from ever meeting `<`
  // (no walrus: it is refused inside the comprehension a `map` wraps this in).
  sortBy: (recv, args, e) => {
    const lam = e?.args[0];
    const keyType = lam?.kind === "lambda" && lam.body ? bodyTypeOf(lam.body) : undefined;
    const key = sortKeyOf(keyType).optional
      ? `lambda __item: (lambda __key: (__key is None, __key))((${args[0]})(__item))`
      : args[0];
    return e && isDescendingSort(e)
      ? `sorted(${recv}, key=${key}, reverse=True)`
      : `sorted(${recv}, key=${key})`;
  },
  distinct: (recv) => `list(dict.fromkeys(${recv}))`,
  take: (recv, args) => `${recv}[:${args[0]}]`,
  skip: (recv, args) => `${recv}[${args[0]}:]`,
  join: (recv, args) => `${args[0]}.join(${recv})`,
  // min/max return the PROJECTED value, empty → None (default=None).
  min: (recv, args) => `min(((${args[0]})(__item) for __item in ${recv}), default=None)`,
  max: (recv, args) => `max(((${args[0]})(__item) for __item in ${recv}), default=None)`,
};

function renderCollectionOp(recv: string, name: string, args: string[], e: MethodCallExpr): string {
  const render = PY_COLLECTION_RENDERERS[name];
  if (render) return render(recv, args, e);
  return `${recv}.${snake(name)}(${args.join(", ")})`;
}

function renderCall(args: string[], e: CallExpr, ctx: PyRenderContext): string {
  const argList = args.join(", ");
  switch (e.callKind) {
    case "value-object-ctor":
      return `${pyVoOrEnum(e.name)}(${argList})`;
    case "function":
      // Public, like the `def` site (`def is_draft`) and like a VO function.
      return `${ctx.thisName}.${pythonIdent(e.name)}(${argList})`;
    case "workflow-fn":
      // A workflow's own `function` — a module-scoped `def`, namespaced by its
      // workflow (workflows share the generated file).  Same derivation as the
      // def site (`workflowFnSnake`).
      return `${workflowFnSnake(e.wfScope!, e.name)}(${argList})`;
    case "private-operation": {
      // Operations are emitted as PUBLIC methods (`def reserve`) unless declared
      // `private` (`def _reserve`) — so a sibling-operation self-call only gets
      // the `_` prefix when the target is actually private.
      const prefix = e.targetPrivate ? "_" : "";
      return `${ctx.thisName}.${prefix}${pythonIdent(e.name)}(${argList})`;
    }
    case "remote-api-op": {
      // A typed in-system call (M-T4.8).  `app/platform/resources/api_clients.py`
      // exports one `<resource>_<operation_id>` per operation the callee
      // exposes; awaited inline like `resource-op`.
      const op = e.remoteApiOp!;
      return `(await ${snake(op.resourceName)}_${snake(op.operationId)}(${argList}))`;
    }
    case "resource-op": {
      // Resource adapters land with the extern/auth slice (S16); the
      // call shape mirrors TS's awaited helper.
      const op = e.resourceOp!;
      return `(await ${snake(op.resourceName)}_${snake(op.verb)}(${argList}))`;
    }
    case "domain-service": {
      // `quote(cart, customer)` — the generated Python service module exports
      // bare module-level functions (snake-cased), imported by name.  A
      // `reading`-tier service op takes read-repo handle(s) AHEAD of the user
      // args; the orchestrating caller supplies them via `ctx.readRepoArgs`
      // (domain-services.md rev. 4).  A PURE service has no ports →
      // no prepend, no `await` → byte-identical.  A reading op is `async` (it
      // awaits its repo reads), so its call is `(await op(handle, …))` —
      // parenthesised so it composes in any expression position (a precondition,
      // a comparison), exactly like a `repo-read`.
      const ref = e.serviceRef!;
      const ports = ctx.readRepoArgs?.(ref.service, ref.op) ?? [];
      const all = [...ports, ...args].join(", ");
      // Written through its import marker — every calling module imports the
      // function it spells (M-T9.84; the hoisted-gate import hole F2-CB-C7 was
      // this call missing from a hand walk).
      const fn = pyRef(vDomainService(ref.service), snake(ref.op));
      const call = `${fn}(${all})`;
      return ports.length > 0 ? `(await ${call})` : call;
    }
    case "repo-read": {
      // A read-only repository query in a `reading` domain-service body
      // (domain-services.md rev. 4).  Renders against the THREADED
      // read-repo handle — `snake(repo)` (`Accounts` → `accounts`), the param
      // the service declaration takes and the orchestrating workflow supplies —
      // exactly the var the workflow's own repo reads use
      // (`await accounts.by_holder(holder)`).  `await`-wrapped in parens so it
      // composes in any expression position (`(await …) is None`).  The method
      // is the resolved repo method, snake-cased to the generated Python repo's
      // method name (`byHolder` → `by_holder`, `getById` → `get_by_id`).  A
      // criterion / retrieval read (`find`/`findAll`/`run`) renders against the
      // synthesized retrieval's method (`queryMethodName`, the same one the workflow
      // `repo-run` uses) so the criterion actually filters the query instead of
      // dropping to the whole-table `find_all`; a single-result `find` takes the
      // first row.
      const read = e.repoRead!;
      const handle = pythonIdent(read.repo);
      if (read.retrievalName) {
        if (!ctx.queryMethod) {
          throw new Error(
            `repository read '${read.retrievalName}' rendered outside a reading body`,
          );
        }
        const call = `${handle}.${pythonIdent(ctx.queryMethod(read.retrievalName))}(${argList})`;
        return read.op === "select-one"
          ? `((lambda __rows: __rows[0] if __rows else None)(await ${call}))`
          : `(await ${call})`;
      }
      return `(await ${handle}.${snake(read.method)}(${argList}))`;
    }
    case "action":
    // Sibling action call (Proposal A Stage 1) — frontend-only; never lowered
    // into a backend domain expression.  Plain call keeps the switch total.
    case "page-api-op":
    // A page api call — frontend-only; never lowered into a backend domain expression.
    case "part-operation":
    // An operation of a part — refused on this target (`loom.target-frozen-unsupported`),
    // as the next one is.
    case "port-op":
    // A port call — refused on this target (`loom.target-frozen-unsupported`); the
    // plain-call fall-through keeps the switch total.
    case "store-action":
    // `<Store>.<action>()` call (Stage 5) — frontend-only; plain-call fall-through.
    case "free":
      return `${snake(e.name)}(${argList})`;
  }
}

function renderNew(
  fields: { name: string; value: string }[],
  e: NewExpr,
  ctx: PyRenderContext,
): string {
  // A NESTED part's enclosing parent has no id yet at construction — its FK is
  // stamped from tree position on save — so omit the construction-time parent_id
  // (the ambient `self` id would be the wrong parent).  Root-level parts keep it.
  const parentRef = ctx.thisName === "self" ? "self._id" : `${ctx.thisName}.id`;
  const inits = [
    `id=${pyNewId(e.partName)}()`,
    ...(e.nested ? [] : [`parent_id=${parentRef}`]),
    ...fields.map((f) => `${pythonIdent(f.name)}=${f.value}`),
  ];
  return `${e.partName}._create(${inits.join(", ")})`;
}

function renderBinary(left: string, right: string, e: Extract<ExprIR, { kind: "binary" }>): string {
  // Which numeric operation this is was decided once (`numericOpPlan`); this
  // backend only spells it.  `money` is a `decimal.Decimal` here and `decimal`
  // a `float` (the representation rule on `PY_TYPE_TARGET`).
  // `==` / `!=` between two lists (ruling 456): Python's list `==` already
  // compares element by element, each element by its own `__eq__` — a
  // `Decimal` by value, a dataclass value object field by field.
  if (listEqualityPlan(e) !== undefined) return `${left} ${pyBinOp(e.op)} ${right}`;
  const plan = numericOpPlan(e);
  switch (plan.kind) {
    // `x == null` / `x != null` → Python identity `x is None` / `x is not
    // None`.  A native `== None` is valid Python but trips ruff's E711 (a
    // default-scope rule).  Parity with the union-find `absenceCheck`.
    case "null-test":
      return `${plan.subject === "left" ? left : right} is ${e.op === "!=" ? "not " : ""}None`;
    // Python raises `TypeError` on `None > Decimal(...)`, so an ordering where
    // a side may be absent routes through the emitted `present_order` helper
    // (`emit/numeric.ts`): each operand is evaluated once, and the `None`
    // test runs before the operator.
    case "absent-ordering":
      return `${numericHelper("present_order")}(${left}, ${JSON.stringify(e.op)}, ${right})`;
    case "decimal-arithmetic":
      return renderDecimalArithmetic(left, right, e);
    // `Decimal` overloads the arithmetic operators precisely — but only
    // against `int` and `Decimal`, and a Loom `decimal` is a `float` here, so
    // `money * decimal` raised `TypeError` the moment the decimal came off the
    // WIRE rather than off an ORM column.  The lifted `decimal` side goes
    // through `Decimal(str(…))` — the shortest-repr route, a no-op by value
    // for an operand that already IS a `Decimal` — and an exact decimal chain
    // hands over its un-narrowed `Decimal` (RS-37).  An `int`/`long` side
    // mixes with `Decimal` natively.
    case "money":
      if (plan.lift === "right" && plan.right.family === "decimal") {
        return `${left} ${pyBinOp(e.op)} ${decimalChainOperand(right, e.right) ?? `${PY.Decimal}(str(${right}))`}`;
      }
      if (plan.lift === "left" && plan.left.family === "decimal") {
        return `${decimalChainOperand(left, e.left) ?? `${PY.Decimal}(str(${left}))`} ${pyBinOp(e.op)} ${right}`;
      }
      break;
    case "absent-equality":
    case "decimal-comparison":
    case "native":
      break;
    default: {
      const _exhaustive: never = plan;
      return _exhaustive;
    }
  }
  // Python's `%` is a FLOORED modulo — the result takes the sign of the
  // DIVISOR (`-5 % 3 == 1`).  Every other Loom backend truncates towards
  // zero, so `%` routes through the emitted `trunc_mod` helper
  // (`app/kernel/numeric.py`).  A `decimal` `%` never reaches here: it is
  // decimal arithmetic above, whose `Decimal` remainder already truncates.
  if (e.op === "%") return `${numericHelper("trunc_mod")}(${left}, ${right})`;
  // Same bargain as the money lift above, for the other operand pair Python
  // refuses to combine: `str + datetime`.
  //
  //     >>> "on " + datetime.datetime.now()
  //     TypeError: can only concatenate str (not "datetime.datetime") to str
  //
  // This is reachable from ORDINARY source.  An interpolated template whose
  // hole carries an ICU date/time format — `` `on {startAt, date}` `` — is
  // ACCEPTED by the validator precisely because the format lifts the bare-hole
  // rejection (`loom.interp-hole-type`), and it lowers to a `+`-chain whose
  // datetime operand is NOT wrapped in a `string(…)` convert the way a numeric
  // hole is.  Every other backend's `+` coerces silently (JS `String`, C# /
  // Java `ToString`), so only Python raises — at REQUEST time, on every read of
  // the aggregate, as a 500.
  //
  // `.isoformat()` is exactly what `renderPyConvert` emits for an explicit
  // `string(x: datetime)`, and what this same file's synthesized `inspect`
  // already writes for a datetime field — so the coercion is the backend's own
  // established spelling, not a new one, and the rendered value matches the
  // `"O"` / `.toISOString()` parity note there.
  const dt = datetimeConcatSide(e);
  if (dt === "right") return `${left} ${pyBinOp(e.op)} ${right}.isoformat()`;
  if (dt === "left") return `${left}.isoformat() ${pyBinOp(e.op)} ${right}`;
  return pyCheckedInt(`${left} ${pyBinOp(e.op)} ${right}`, checkedBinaryKind(e));
}

/** Range-check an integer `+ - *` result (RS-48): python ints never overflow,
 *  so the declared int32 / int64 bound is enforced by `check_int`. */
function pyCheckedInt(expr: string, kind: IntegralKind | null): string {
  if (kind === null) return expr;
  const { min, max } = DECLARED_INT_RANGE[kind];
  return `${PY.check_int}(${expr}, ${min}, ${max})`;
}

/**
 * Which operand of a string concatenation is a `datetime` that Python cannot
 * concatenate — or `undefined` when neither is.  Deliberately narrow: only
 * `+`, only when the OTHER side is a `string`, so ordinary temporal
 * arithmetic (`datetime + duration`, which Python's own operators handle) is
 * untouched.
 */
function datetimeConcatSide(e: Extract<ExprIR, { kind: "binary" }>): "left" | "right" | undefined {
  if (e.op !== "+") return undefined;
  // Read each operand's OWN type rather than the binary's `leftType` /
  // `rightType`: a `+` synthesized by template lowering populates neither for
  // the hole side, and the hole is wrapped in the transparent `i18nFormat`
  // node, so the type is one level in.  `bodyTypeOf` sees through both.
  const lt = e.leftType ?? bodyTypeOf(e.left);
  const rt = e.rightType ?? bodyTypeOf(e.right);
  if (isPrim(lt, "string") && isPrim(rt, "datetime")) return "right";
  if (isPrim(lt, "datetime") && isPrim(rt, "string")) return "left";
  return undefined;
}

function isPrim(t: TypeIR | undefined, name: string): boolean {
  return t?.kind === "primitive" && t.name === name;
}

/** True iff a binary is `decimal` ARITHMETIC: an arithmetic operator whose
 *  result types as `decimal` — `decimal ∘ decimal`, the widened `int ∘ decimal`
 *  mixes, and the `int / int` division the type system widens to `decimal`
 *  (D-DECIMAL-EXACT-MOMENT, RS-37). */
export function isDecimalArithmetic(e: ExprIR): boolean {
  return e.kind === "binary" && numericOpPlan(e).kind === "decimal-arithmetic";
}

/** `decimal` arithmetic, computed EXACTLY (RS-37).  A Loom `decimal` is a
 *  Python `float` in this backend's domain (the representation rule on
 *  `PY_TYPE_TARGET`), and float arithmetic answered `0.1 + 0.2` =
 *  `0.30000000000000004` — on the wire and into the `Numeric` column — where
 *  .NET/Java/Elixir answer `0.3`.  Lift each operand through `Decimal(str(…))`
 *  (the shortest-repr route: `str(0.1)` is `"0.1"`, and it is a no-op by value
 *  for an operand that already IS a `Decimal`), compute in the default 28-digit
 *  context, and narrow back to `float` ONCE at the root of the chain: a nested
 *  decimal operand hands over its un-narrowed `Decimal` (`decimalChainOperand`),
 *  so `c * c * c` is one exact product.  The domain/wire type stays `float`
 *  (RS-24) — only the computation moves. */
function renderDecimalArithmetic(
  left: string,
  right: string,
  e: Extract<ExprIR, { kind: "binary" }>,
): string {
  const l = decimalChainOperand(left, e.left) ?? liftDecimal(left, e.left);
  const r = decimalChainOperand(right, e.right) ?? liftDecimal(right, e.right);
  return `float(${l} ${pyBinOp(e.op)} ${r})`;
}

/** A non-chain `decimal` arithmetic operand as a `Decimal`: a numeric literal
 *  is spelled directly (`Decimal("0.1")`), anything else goes through
 *  `Decimal(str(…))`. */
function liftDecimal(text: string, e: ExprIR): string {
  if (e.kind === "literal" && (e.lit === "decimal" || e.lit === "int" || e.lit === "long")) {
    return `${PY.Decimal}(${JSON.stringify(e.value)})`;
  }
  return `${PY.Decimal}(str(${text}))`;
}

/** A `decimal` arithmetic operand's UN-NARROWED `Decimal` text (parenthesised,
 *  since it is an infix expression), or null when the operand is not itself a
 *  decimal arithmetic chain.  Every chain renders as `float(<Decimal expr>)`,
 *  so a parent drops the child's `float(…)` narrowing (through any `paren`
 *  wrappers, which the shared dispatcher renders as `(<inner>)`). */
function decimalChainOperand(text: string, e: ExprIR): string | null {
  if (e.kind === "paren") {
    const inner = decimalChainOperand(text.slice(1, -1), e.inner);
    return inner === null ? null : `(${inner})`;
  }
  if (isDecimalArithmetic(e) && text.startsWith("float(") && text.endsWith(")")) {
    return `(${text.slice("float(".length, -1)})`;
  }
  return null;
}

function pyBinOp(op: BinOp): string {
  if (op === "&&") return "and";
  if (op === "||") return "or";
  return op;
}

// ---------------------------------------------------------------------------
// Type printing
// ---------------------------------------------------------------------------

// Type printing leaf table — the Python arm of the shared `TypeTarget` dispatch
// (`../_type/target.ts`).  Python has no boxing axis, so the `mode` arg is ignored.
//
// THE NUMERIC REPRESENTATION RULE (M-T6.45 / numeric-types audit F8).  This
// backend deliberately holds the two fractional Loom primitives in two
// different Python types:
//
//   money    → `decimal.Decimal`  — exact, RS-12's 4-dp string on the wire
//   decimal  → `float`            — IEEE-754 binary64, RS-24's "a decimal
//                                   ships as a JSON number of a double's
//                                   precision" (parity with node, which
//                                   computes `decimal` in float64 too)
//
// The split is intentional and matches the wire contract, but it means the two
// meet in mixed `money × decimal` arithmetic, where `Decimal.__mul__` refuses a
// `float`.  The arithmetic site is where that is reconciled — `renderBinary`
// lifts the `decimal` operand with `Decimal(str(…))` — NOT here: typing
// `decimal` as `Decimal` would change every request/response DTO and break the
// contract RS-24 pins.  ORM columns declared `decimal` still materialize as a
// `Decimal` regardless of this annotation, which is exactly why the lift is
// written to be value-identical on both provenances.
const PY_TYPE_TARGET: TypeTarget = {
  primitive(name) {
    switch (name) {
      case "int":
      case "long":
        return "int";
      case "decimal":
        return "float";
      case "money":
        // Precise decimal — `decimal.Decimal` (parity with decimal.js
        // on TS / `decimal` on C#).
        return PY.Decimal;
      case "string":
      case "guid":
        return "str";
      case "bool":
        return "bool";
      case "datetime":
        return PY.datetime;
      case "date":
        // `datetime.date`, imported under an alias (`calendar-date.ts`) so a
        // field or parameter NAMED `date` cannot shadow its own annotation.
        return PY_CALENDAR_DATE;
      case "json":
        return "object";
      case "File":
        // Passive wire-only leaf — the shared FileRef pydantic model
        // (emitted once per project; see the http-models emitter).
        return PY.FileRef;
      case "AuditEntry":
        // The entry as the history reader hands it over: the wire dict the
        // history route serves (`read_<agg>_history`).
        return "dict[str, object]";
      case "duration":
        // A5 temporal — absolute duration as `datetime.timedelta`.
        // Expression-only (never a field / wire type).
        return PY.timedelta;
    }
  },
  id: (targetName) => pyIdType(targetName),
  array: (element) => `list[${element}]`,
  optional: (inner) => `${inner} | None`,
  // Carrier-bounded generic (`order paged`) → the generic dataclass
  // the carrier emitter defines (S12), e.g. `Paged[Order]`.
  genericInstance: (t, recur) => `${upperFirst(t.ctor)}[${recur(t.arg)}]`,
  // Discriminated union → the tagged-union alias name (S12 emits it).
  union: (t) => unionInstanceName(t.variants),
  none: () => "None",
  // Enum / value-object classes live in `<context>.contracts` — write the
  // reference through its import marker (M-T9.84).  Entities stay bare: a part
  // lives in its aggregate's module, which the emitters import themselves.
  named: (kind, name) => (kind === "entity" ? name : pyVoOrEnum(name)),
};

export function renderPyType(t: TypeIR): string {
  return renderTypeWith(t, PY_TYPE_TARGET);
}

/** `d` moved by `months` calendar months, the day clamped to the target
 *  month's last day (the catalogue's end-of-month rule). */
function pyShiftMonths(d: string, months: string): string {
  return `(lambda __day, __months: __day.replace(year=__months // 12, month=__months % 12 + 1, day=min(__day.day, ${PY.calendar}.monthrange(__months // 12, __months % 12 + 1)[1])))(${d}, (${d}).year * 12 + (${d}).month - 1 + ${months})`;
}

/** A `timedelta` as a whole number of `unitMicros`-long units, cut toward
 *  zero. */
function pyTruncUnits(td: string, unitMicros: number): string {
  return `(lambda __micros: -(-__micros // ${unitMicros}) if __micros < 0 else __micros // ${unitMicros})((${td}) // ${PY.timedelta}(microseconds=1))`;
}

/** A pattern printed with `%`-formatting over the value's fields (`%04d` /
 *  `%02d`, every literal `%` doubled) — no host locale and no `strftime`
 *  year-padding quirk. */
function pyDateFormat(value: string, pattern: string): string {
  const tokens = formatTokens(patternFromRenderedLiteral(pattern));
  const fmt = tokens
    .map((t) =>
      t.kind === "literal" ? t.text.replace(/%/g, "%%") : t.width === 4 ? "%04d" : "%02d",
    )
    .join("");
  const fields = tokens.flatMap((t) => (t.kind === "field" ? [`__moment.${t.field}`] : []));
  if (fields.length === 0) return JSON.stringify(fmt.replace(/%%/g, "%"));
  return `(lambda __moment: ${JSON.stringify(fmt)} % (${fields.join(", ")},))(${value})`;
}

/** Fixed-point text: half-even, `f` notation (no exponent, no grouping), no
 *  negative zero. */
function pyFixed(dec: string, places: string): string {
  return `(lambda __rounded: format(__rounded if __rounded != 0 else abs(__rounded), "f"))((${dec}).quantize(${PY.Decimal}(1).scaleb(-max(0, ${places})), rounding="ROUND_HALF_EVEN"))`;
}
