import type {
  AggregateIR,
  ExprIR,
  FunctionBodyIR,
  FunctionIR,
  StmtIR,
} from "../../../ir/types/loom-ir.js";
import { walkExprDeep, walkStmtExprsDeep } from "../../../ir/util/walk.js";
import { elixirLocal, escapeElixirIdent, snake, upperFirst } from "../../../util/naming.js";
import { exprUsesParam, exprUsesReceiver } from "../domain/predicates.js";
import { type RenderCtx, renderExpr, renderTypespec } from "../render-expr.js";
import { appModuleOf, guardRaiseLine } from "./denial.js";
import { renderElixirIfStmt } from "./if-stmt-emit.js";

// ---------------------------------------------------------------------------
// Body-variant helpers (domain-services.md rev. 4 — `function` block body).
//
// The expression form (`= Expression`) renders byte-identically to before;
// the block form (`{ Statement* }`) is a PURE Elixir function — `let x = …`
// becomes a binding, `precondition`/`requires` become bug-/auth-regime raises,
// and the final `return`/expression supplies the bare value the function
// yields.  No `{:ok, …}` tuple wrapping: a `function` returns its value
// directly (unlike a returning `operation`).
// ---------------------------------------------------------------------------

/** Every expression a function body reaches into — the single body expr, or
 *  every statement's expressions in the block form.  Lets the
 *  param-/receiver-/money-usage predicates treat both variants uniformly. */
function bodyExprs(body: FunctionBodyIR): ExprIR[] {
  if ("expr" in body) return [body.expr];
  const out: ExprIR[] = [];
  // Rides `walkStmtExprsDeep` rather than a hand-rolled `switch (s.kind)`: the
  // hand-rolled version listed five kinds and had no `if` arm, so once
  // M-T6.59 let an `if` into a `function` body, a parameter read ONLY inside a
  // branch was invisible to `bodyUsesParam` — the emitter then underscored the
  // parameter and the branch referenced an undefined variable.  The
  // `ir-walk-census` rule exists for exactly this drift.
  for (const s of body.stmts) walkStmtExprsDeep(s, (e) => out.push(e));
  return out;
}

export function bodyUsesParam(body: FunctionBodyIR, name: string): boolean {
  return bodyExprs(body).some((e) => exprUsesParam(e, name));
}

export function bodyUsesReceiver(body: FunctionBodyIR): boolean {
  return bodyExprs(body).some((e) => exprUsesReceiver(e));
}

/** The body lines for a function — the single trailing-value line for the
 *  expression form, or the rendered pure block for the block form. */
export function renderFunctionBodyLines(body: FunctionBodyIR, rc: RenderCtx): string[] {
  if ("expr" in body) return [`    ${renderExpr(body.expr, rc)}`];
  return renderPureBlock(body.stmts, rc);
}

/** Render a pure block-body function as Elixir: binding/guard lines followed
 *  by a trailing bare value (the last `return`'s value, or the final
 *  expression).  Each line is two-space indented under the `def … do`. */
function renderPureBlock(stmts: StmtIR[], rc: RenderCtx): string[] {
  const lines: string[] = [];
  for (const s of stmts) {
    switch (s.kind) {
      case "let":
        lines.push(`    ${escapeElixirIdent(snake(s.name))} = ${renderExpr(s.expr, rc)}`);
        break;
      case "precondition":
      case "requires":
        // The typed `<App>.Kernel.GuardError` — its `:kind` field is what the
        // controller rescue routes on, so `:message` is free text: a named
        // rule's text, else the domain-floor sentence.
        lines.push(guardRaiseLine(s, renderExpr(s.expr, rc), appModuleOf(rc.contextModule)));
        break;
      case "return":
        // A `function` yields its value directly (no `{:ok, …}` wrap).  A
        // `return` is always the last statement of its block (lowering's
        // branch-total form), so its value is the block's value.
        lines.push(`    ${renderExpr(s.value, rc)}`);
        break;
      case "expression":
        lines.push(`    ${renderExpr(s.expr, rc)}`);
        break;
      case "if":
        // A pure `function` body is a TAIL-VALUE body: its value is its last
        // expression.  Lowering puts every `return` in tail position of its
        // block (branch-total form), so a tail `if` whose branches `return`
        // renders exactly as the function's result, and a guard in a branch
        // raises in place exactly as a top-level one does.
        lines.push(
          renderElixirIfStmt(s, {
            indent: "    ",
            cond: renderExpr(s.cond, rc),
            renderInner: (inner) => renderPureBlock([...inner], rc),
          }),
        );
        break;
      case "call": {
        // A bare call to another aggregate `function` — pure, but it can still
        // raise from its own guard, so it runs (result discarded) exactly as
        // the operation emitter renders it.  Every other call target mutates
        // and is refused by `loom.function-block-impure#call-stmt`.
        if (s.target !== "function") {
          throw new Error(
            `internal: a '${s.target}' call statement reached the vanilla function emitter; ` +
              "loom.function-block-impure refuses it at validation.",
          );
        }
        const args = [rc.thisName, ...s.args.map((a) => renderExpr(a, rc))];
        lines.push(`    _ = ${snake(s.name)}(${args.join(", ")})`);
        break;
      }
      case "assign":
      case "add":
      case "remove":
      case "emit":
        // Refused in a `function` body, at any depth, by `loom.function-block-impure`.
        throw new Error(
          `internal: a '${s.kind}' statement reached the vanilla function emitter; ` +
            "loom.function-block-impure refuses it at validation.",
        );
      case "variant-match":
        // A statement `match` is refused in a `function` body: `loom.variant-match-placement`.
        throw new Error(
          "internal: a 'variant-match' statement reached the vanilla function emitter; " +
            "loom.variant-match-placement refuses it at validation.",
        );
      case "append":
        // Phase ⑦ refuses an `observe` member on this target.
        throw new Error(
          "internal: an `append` statement reached a frozen emitter; phase ⑦ refuses `observe` on this target",
        );
      case "for-each":
        // Phase ⑦ refuses a `for` in an operation on this target.
        throw new Error("internal: a `for` in an operation reached a frozen emitter");
      default: {
        const _exhaustive: never = s;
        void _exhaustive;
      }
    }
  }
  return lines;
}

// ---------------------------------------------------------------------------
// Aggregate `function` members (vanilla Ecto/Phoenix backend) — gap §11b.
//
// An aggregate `function passed(): bool = total > 100` is a PURE domain helper
// usable from op / precondition / derived bodies (`precondition passed()`).  The
// other backends carry it as a method on the rich-domain object, so the call
// site renders `this.passed()` (TS) / `record.Passed()` (.NET).  Vanilla has no
// class, so the call lowers (render-expr `callKind: "function"`) to
// `passed(record, <args>)` — a module-level function taking the aggregate
// struct as its first argument.  This module emits that function, without which
// `mix compile` fails on the undefined reference.
//
// It is emitted into the SAME module the referencing op bodies render into — the
// context-facade module (`<App>.<Ctx>`), where `<op>_<agg>(record, params)`
// lives.  A struct-guarded clause head (`def passed(%Agg{} = record, …)`) lets
// two aggregates in one context that both declare a same-named function coexist
// (Elixir dispatches by the struct guard) without redefining each other — once
// the clauses sit together (`collidingFacadeFunctions` below).  The
// body renders through `ELIXIR_TARGET` with `thisName: "record"` — exactly the
// receiver the call site binds.
// ---------------------------------------------------------------------------

/** True when the aggregate declares at least one `function` member. */
export function aggHasFunctions(agg: AggregateIR): boolean {
  return (agg.functions?.length ?? 0) > 0;
}

/** One aggregate `function` placed in a context-facade module, with the
 *  carrier flag its clause head needs (`doc` → the `%<Agg>.Data{}` embed). */
export interface FacadeFunction {
  agg: AggregateIR;
  fn: FunctionIR;
  doc: boolean;
}

/** Elixir identifies a function by name AND arity — the receiver is the first
 *  positional argument, so the arity is `params + 1`. */
function functionKey(fn: FunctionIR): string {
  return `${snake(fn.name)}/${fn.params.length + 1}`;
}

/** The facade functions whose `name/arity` more than one aggregate of the same
 *  context declares, keyed by `name/arity`, members in declaration order.
 *
 *  Each renders as a struct-guarded clause, so the clauses dispatch correctly —
 *  but emitted inside their own aggregate's block they are SEPARATED by the
 *  other aggregate's façade functions, which `mix compile --warnings-as-errors`
 *  rejects ("clauses with the same name and arity (number of arguments) must
 *  be grouped together", plus "redefining @doc attribute previously set" for
 *  the second clause's `@doc`).  {@link renderAggregateFunctions} renders each
 *  such group once, together, at its first declaring aggregate. */
export function collidingFacadeFunctions(
  members: readonly { agg: AggregateIR; doc: boolean }[],
): ReadonlyMap<string, readonly FacadeFunction[]> {
  const byKey = new Map<string, FacadeFunction[]>();
  for (const { agg, doc } of members) {
    for (const fn of agg.functions ?? []) {
      const key = functionKey(fn);
      const list = byKey.get(key) ?? [];
      list.push({ agg, fn, doc });
      byKey.set(key, list);
    }
  }
  return new Map([...byKey].filter(([, list]) => new Set(list.map((m) => m.agg)).size > 1));
}

/** Render every `function` member of an aggregate as a module-level Elixir
 *  function (struct-guarded on the aggregate type), two-space indented for the
 *  context-facade module body.  Returns `[]` for a function-less aggregate, so
 *  such an aggregate emits byte-identical output.
 *
 *  `doc` (Route A): a `shape: document` aggregate rehydrates its blob into
 *  a `%<Agg>.Data{}` embedded struct, so its functions take THAT struct (guarded
 *  `%<Agg>.Data{} = record`) and read fields off it (`record.<field>`) in struct
 *  mode — same relational renderer, no `docMap` fork.  The op bodies call them as
 *  `<fn>(record, …)` where `record` is the embed.
 *
 *  `colliding` ({@link collidingFacadeFunctions}): a function another aggregate
 *  of the context also declares is emitted as ONE grouped definition — a single
 *  `@doc`, every clause's `@spec`, then the clauses back to back — at the first
 *  declaring aggregate, and skipped at the others. */
export function renderAggregateFunctions(
  facadeMod: string,
  agg: AggregateIR,
  doc = false,
  colliding: ReadonlyMap<string, readonly FacadeFunction[]> = new Map(),
): string[] {
  if (!aggHasFunctions(agg)) return [];
  const out: string[] = [];
  for (const fn of agg.functions) {
    const group = colliding.get(functionKey(fn));
    if (!group) {
      const c = renderFunction(facadeMod, agg, fn, doc);
      out.push("", c.doc, c.spec, ...c.def);
      continue;
    }
    if (group[0]!.agg !== agg) continue;
    const clauses = group.map((m) => renderFunction(facadeMod, m.agg, m.fn, m.doc));
    const on = group.map((m) => `\`${upperFirst(m.agg.name)}\``).join(", ");
    out.push(
      "",
      `  @doc "Pure domain function \`${fn.name}\` on ${on}."`,
      ...clauses.map((c) => c.spec),
      ...clauses.flatMap((c, i) => (i === 0 ? c.def : ["", ...c.def])),
    );
  }
  return out;
}

function renderFunction(
  facadeMod: string,
  agg: AggregateIR,
  fn: FunctionIR,
  doc: boolean,
): { doc: string; spec: string; def: string[] } {
  const aggModule = `${facadeMod}.${upperFirst(agg.name)}`;
  const rc: RenderCtx = {
    thisName: "record",
    contextModule: facadeMod,
    ...(doc ? { docStruct: true } : {}),
  };
  const fnSnake = snake(fn.name);
  // The call site renders `passed(record, arg1, …)` — positional args after the
  // struct.  Underscore-prefix a param the body never reads so an unused binding
  // never trips `mix compile --warnings-as-errors`.
  const params = fn.params.map((p) =>
    bodyUsesParam(fn.body, p.name) ? elixirLocal(p.name) : `_${snake(p.name)}`,
  );
  // Underscore-prefix the receiver when the body never reads it (e.g.
  // `function noop()`), else the struct-guarded clause head trips
  // `mix compile --warnings-as-errors` on an unused receiver binding.  On the
  // document path the receiver is the `%<Agg>.Data{}` embed; the relational path
  // guards the aggregate struct.  Either way it's a struct-guarded `record`.
  const used = bodyUsesReceiver(fn.body);
  const recv = used ? "record" : "_record";
  const structMod = doc ? `${aggModule}.Data` : aggModule;
  const recvHead = `%${structMod}{} = ${recv}`;
  const sig = params.length > 0 ? `${recvHead}, ${params.join(", ")}` : recvHead;
  const ret = renderTypespec(fn.returnType, facadeMod);
  const specArgs = [
    `${structMod}.t()`,
    ...fn.params.map((p) => renderTypespec(p.type, facadeMod)),
  ].join(", ");
  const aggLeaf = aggModule.split(".").pop() ?? aggModule;
  // Expression form keeps its single trailing-value line (byte-identical);
  // block form (rev. 4) renders its pure statements.
  const bodyLines = renderFunctionBodyLines(fn.body, rc);
  return {
    doc: `  @doc "Pure domain function \`${fn.name}\` on \`${aggLeaf}\`."`,
    spec: `  @spec ${fnSnake}(${specArgs}) :: ${ret}`,
    def: [`  def ${fnSnake}(${sig}) do`, ...bodyLines, "  end"],
  };
}

// ---------------------------------------------------------------------------
// Value-object `function` members.
//
// A value object is a plain map on this backend, so `total.plus(other)` has no
// method to dispatch to.  Each VO function is a module function on the value
// object's own module (`<App>.<Ctx>.<Vo>`), taking the value as its first
// argument; the call site (render-expr's value-object method-call arm) renders
// `<App>.<Ctx>.<Vo>.plus(total, other)`.  The body reads the VO's own fields
// off that first argument (`vo.amount`): a value object reaching a domain body
// is atom-keyed (a loaded column, a constructor literal, a cast param).
// ---------------------------------------------------------------------------

/** Every `function` of a value object as a module function on the VO's own
 *  module, two-space indented.  `[]` when the value object declares none. */
export function renderValueObjectFunctions(
  facadeMod: string,
  vo: { name: string; functions?: readonly FunctionIR[] },
): string[] {
  const out: string[] = [];
  for (const fn of vo.functions ?? []) {
    const rc: RenderCtx = { thisName: "vo", contextModule: facadeMod };
    const params = fn.params.map((p) =>
      bodyUsesParam(fn.body, p.name) ? elixirLocal(p.name) : `_${snake(p.name)}`,
    );
    const recv = bodyUsesValueObjectSelf(fn.body) ? "vo" : "_vo";
    const sig = [recv, ...params].join(", ");
    out.push(
      "",
      `  @doc "Pure domain function \`${fn.name}\` on \`${upperFirst(vo.name)}\`."`,
      `  def ${snake(fn.name)}(${sig}) do`,
      ...renderFunctionBodyLines(fn.body, rc),
      "  end",
    );
  }
  return out;
}

/** True when a value-object function body reads the value itself — one of its
 *  own fields, or another of its functions (which takes the value first). */
function bodyUsesValueObjectSelf(body: FunctionBodyIR): boolean {
  return bodyExprs(body).some((e) => {
    let found = false;
    walkExprDeep(e, (x) => {
      if (x.kind === "this") found = true;
      if (x.kind === "ref" && (x.refKind === "this-vo-prop" || x.refKind === "this-prop"))
        found = true;
      if (x.kind === "call" && x.callKind === "function") found = true;
    });
    return found;
  });
}
