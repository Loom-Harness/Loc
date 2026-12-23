import type { BoundedContextIR, EnumIR, TypeIR, ValueObjectIR } from "../../../ir/types/loom-ir.js";
import { forApiRead } from "../../../ir/util/wire-access.js";
import { lines } from "../../../util/code-builder.js";
import { lowerFirst } from "../../../util/naming.js";
import { ruleCode, ruleText } from "../../_i18n/rule-text.js";
import { tsImportSlot } from "../../_imports/ts.js";
import { DOMAIN_NAMES } from "../../_symbols/plan.js";
import { barrel, NODE_MODULES } from "../layout.js";
import { renderTsExpr, renderTsType } from "../render-expr.js";
import { renderTsStatements } from "../render-stmt.js";
import { refsTsSymbol, T } from "../ts-symbols.js";
import { tsRuleParams } from "../wire-policy-ts.js";

// ---------------------------------------------------------------------------
// Enums + value objects emitted into one file.  Enums become
// `as const` objects + a literal-union type; value objects become
// classes with constructor-based invariant checks, VALUE equality
// (`equals()` — S9: a VO's defining property; reference identity is
// the entity semantics), getter-style `derived`, and public methods
// per `function`.
// ---------------------------------------------------------------------------

export function renderEnumsAndValueObjects(ctx: BoundedContextIR): string {
  // The body is rendered FIRST so the import header can key on what it actually
  // spells.  Both importable symbols reach this file two ways, and a scan that
  // sees only one of them ships a file naming a symbol it never imports:
  //
  //   TYPE positions   `renderTsType` maps `money` → `Decimal` and an `id` →
  //                    `Ids.<Agg>Id`, in the field declarations, the ctor
  //                    parameter list, the `derived` getter signatures and each
  //                    `function`'s params/return alike.  Scanning only the
  //                    FIELDS is how `valueobject Berth { ship: Ship id }`
  //                    shipped a file with zero imports and two
  //                    `TS2503: Cannot find namespace 'Ids'`.
  //   EXPRESSION       an invariant / `derived` / `function` body renders
  //   positions        `new Decimal(…)` for any money-valued sub-expression,
  //                    with no money FIELD in sight:
  //                    `invariant money(rate) > money("5.00")` on an `int`
  //                    field emitted `new Decimal(this.rate)` unimported —
  //                    `TS2304: Cannot find name 'Decimal'`.
  //
  // Freight audit D3 / M-T6.64.  The .NET emitter (`emit/enums-vos.ts`) has
  // always collected over BOTH — `collectCsExprUsings` over the bodies and
  // `collectCsTypeUsings` over the same four type positions — which is why only
  // node was broken; this brings the two emitters to the same rule.
  //
  // The body scan strips string literals first (the `domain-service.ts` /
  // python-repository convention), so an invariant MESSAGE that happens to
  // contain the word `Decimal` cannot mint a dead import.  Collected rather
  // than added unconditionally so a scalar-only value object — nearly every one
  // in the corpus — keeps a byte-identical clean header.
  const body = [...ctx.enums.flatMap(renderEnum), ...ctx.valueObjects.flatMap(renderValueObject)];
  const scan = body.join("\n").replace(/"(?:\\.|[^"\\])*"/g, '""');
  const usage: TsTypeUsage = { usesMoney: false };
  for (const v of ctx.valueObjects) for (const t of renderedTypes(v)) visitTsTypeUsage(t, usage);
  const usesMoney = usage.usesMoney || refsTsSymbol(scan, "Decimal");
  return (
    lines(
      "// Auto-generated.",
      usesMoney ? 'import Decimal from "decimal.js";' : null,
      // A VALUE import, matching `emit/aggregate.ts`: `domain/ids.ts` exports
      // the brand constructors alongside the branded types, so this stays
      // correct for the body-scan half — an expression that renders `Ids.x()`
      // needs the runtime binding, which `import type` would erase.
      tsImportSlot(barrel("ids")),
      // A value object's invariant raises `ValueObjectInvariantError` (a
      // DomainError the routers answer with an errors[] entry); a plain
      // `DomainError` stays where the body still spells one.
      tsImportSlot(NODE_MODULES.errors, { order: ["DomainError", "ValueObjectInvariantError"] }),
      "",
      ...body,
    ) + "\n"
  );
}

/** Whether a rendered `TypeIR` reaches decimal.js `Decimal` (`money`). */
interface TsTypeUsage {
  usesMoney: boolean;
}

/** Every `TypeIR` `renderValueObject` puts through `renderTsType` below.  Kept
 *  next to that function so a new rendered type position cannot be added
 *  without the import header seeing it. */
/** The value object and enum names `valueObjects` name in their rendered
 *  types — what a module declaring them must have in scope. */
export function valueTypesNamed(valueObjects: readonly ValueObjectIR[]): Set<string> {
  const out = new Set<string>();
  const visit = (t: TypeIR): void => {
    switch (t.kind) {
      case "valueobject":
      case "enum":
        out.add(t.name);
        break;
      case "array":
        visit(t.element);
        break;
      case "optional":
        visit(t.inner);
        break;
      case "genericInstance":
        visit(t.arg);
        break;
      case "union":
        for (const v of t.variants) visit(v);
        break;
      case "action":
        if (t.arg) visit(t.arg);
        break;
      case "id":
      case "entity":
      case "primitive":
      case "none":
      case "slot":
        break;
      default:
        t satisfies never;
    }
  };
  for (const v of valueObjects) for (const t of renderedTypes(v)) visit(t);
  return out;
}

function* renderedTypes(v: ValueObjectIR): Generator<TypeIR> {
  for (const f of v.fields) yield f.type;
  for (const d of v.derived) yield d.type;
  for (const fn of v.functions) {
    yield fn.returnType;
    for (const p of fn.params) yield p.type;
  }
}

/** Accumulate a rendered type's import needs.  Mirrors the recursion in
 *  `renderTypeWith` (`../_type/target.ts`) over the arms that carry a
 *  sub-type — `money` inside `money[]`, `money?`, a generic argument or a
 *  union variant renders `Decimal` just the same. */
function visitTsTypeUsage(t: TypeIR, acc: TsTypeUsage): void {
  switch (t.kind) {
    case "primitive":
      if (t.name === "money") acc.usesMoney = true;
      return;
    case "array":
      visitTsTypeUsage(t.element, acc);
      return;
    case "optional":
      visitTsTypeUsage(t.inner, acc);
      return;
    case "genericInstance":
      visitTsTypeUsage(t.arg, acc);
      return;
    case "union":
      for (const v of t.variants) visitTsTypeUsage(v, acc);
      return;
    default:
      return;
  }
}

function renderEnum(e: EnumIR): string[] {
  const valueLines = e.values.map((v, i) => `  ${v}: "${v}"${i < e.values.length - 1 ? "," : ""}`);
  const unionLiteral = e.values.map((v) => `"${v}"`).join(" | ");
  return [
    `export const ${e.name} = {`,
    ...valueLines,
    "} as const;",
    `export type ${e.name} = ${unionLiteral};`,
    "",
  ];
}

function renderValueObject(v: ValueObjectIR): string[] {
  // Explicit field declarations + constructor assignments, not TypeScript
  // parameter properties — the latter is non-erasable sugar the type
  // checker must desugar, which Node's `--experimental-strip-types` /
  // unflagged type stripping (Node 24) rejects outright
  // (`ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX`); see docs/debugging.md
  // (the generated TypeScript must stay erasable). Semantically identical output otherwise.
  const fieldDecls = v.fields.map(
    (f) => `  readonly ${DOMAIN_NAMES.ts.field(f.name)}: ${renderTsType(f.type)};`,
  );
  // A constructor PARAMETER is a binding, so a field named after a reserved
  // word (`yield`, a strict-mode reserved word in every ES module) binds under
  // its escaped spelling; the property keeps the declared name — any string is
  // a legal TS property (eval item 6, ruling D2).
  const ctorParams = v.fields.map(
    (f, i) =>
      `    ${DOMAIN_NAMES.ts.binding(f.name)}: ${renderTsType(f.type)}${i < v.fields.length - 1 ? "," : ""}`,
  );
  const ctorAssignments = v.fields.map(
    (f) => `    this.${DOMAIN_NAMES.ts.field(f.name)} = ${DOMAIN_NAMES.ts.binding(f.name)};`,
  );
  // Invariant violations throw DomainError, not a bare Error (S9): a VO
  // tripping on request input must surface through the ProblemDetails
  // taxonomy (400), never as an unclassified 500.
  const invariants = v.invariants.map((inv) => {
    const check = inv.guard
      ? `if ((${renderTsExpr(inv.guard)}) && !(${renderTsExpr(inv.expr)}))`
      : `if (!(${renderTsExpr(inv.expr)}))`;
    const text = ruleText(inv);
    // The rule carries the same `code` the wire rung does (its identity key, or
    // the generic key of an unnamed rule), and a named one the values it read,
    // so the errors[] entry a body-side breach answers can be localised too.
    const params = inv.message ? tsRuleParams(inv, renderTsExpr, v) : undefined;
    const tail = `, ${JSON.stringify(ruleCode(inv))}${params ? `, ${params}` : ""}`;
    return `    ${check} throw new ${T.ValueObjectInvariantError}(${JSON.stringify(v.name)}, ${JSON.stringify(text)}${tail});`;
  });
  const derived = v.derived.map(
    (d) =>
      `  get ${DOMAIN_NAMES.ts.field(d.name)}(): ${renderTsType(d.type)} { return ${renderTsExpr(d.expr)}; }`,
  );
  const fns = v.functions.flatMap((fn) => {
    const params = fn.params
      .map((p) => `${DOMAIN_NAMES.ts.binding(p.name)}: ${renderTsType(p.type)}`)
      .join(", ");
    // Value-object functions are part of the VO's public surface — they're
    // invoked across aggregate boundaries (e.g. `probability.asFraction()`
    // from an aggregate's derived field), so they cannot be `private`.
    const head = `  ${lowerFirst(fn.name)}(${params}): ${renderTsType(fn.returnType)}`;
    if ("expr" in fn.body) {
      return [`${head} { return ${renderTsExpr(fn.body.expr)}; }`];
    }
    return [`${head} {`, renderTsStatements(fn.body.stmts), `  }`];
  });
  // Value equality — field-wise, type-driven (nested VOs recurse through
  // their own `equals`, Decimal/Date compare by value, arrays element-wise).
  const fieldEqs = v.fields.map((f) =>
    fieldEquals(
      `this.${DOMAIN_NAMES.ts.field(f.name)}`,
      `other.${DOMAIN_NAMES.ts.field(f.name)}`,
      f.type,
    ),
  );
  const equalsBody = fieldEqs.length > 0 ? `return ${fieldEqs.join(" && ")};` : "return true;";
  // Loading trusts the store (RS-10): a stored value is rebuilt without the
  // constructor, so a rule tightened after it was written cannot make the row
  // unreadable.  Only a type with rules needs the second door.
  const fromStored =
    v.invariants.length === 0
      ? []
      : [
          "  static _fromStored(",
          ...ctorParams,
          `  ): ${v.name} {`,
          `    return Object.assign(Object.create(${v.name}.prototype) as ${v.name}, {`,
          ...v.fields.map(
            (f) => `      ${DOMAIN_NAMES.ts.field(f.name)}: ${DOMAIN_NAMES.ts.binding(f.name)},`,
          ),
          "    });",
          "  }",
          "",
        ];
  // A serialized value object leaves its `internal` / `secret` fields out, so a
  // body that answers the instance itself discloses what the wire projection
  // does.  Persistence encodes field by field and is not affected.
  const readable = forApiRead(v.fields);
  const toJson =
    readable.length === v.fields.length
      ? []
      : [
          "  toJSON(): Record<string, unknown> {",
          `    return { ${readable.map((f) => `${DOMAIN_NAMES.ts.field(f.name)}: this.${DOMAIN_NAMES.ts.field(f.name)}`).join(", ")} };`,
          "  }",
          "",
        ];
  return [
    `export class ${v.name} {`,
    ...fieldDecls,
    "  constructor(",
    ...ctorParams,
    "  ) {",
    ...ctorAssignments,
    ...invariants,
    "  }",
    "",
    ...toJson,
    ...fromStored,
    `  equals(other: ${v.name}): boolean {`,
    `    ${equalsBody}`,
    "  }",
    "",
    ...derived,
    ...fns,
    "}",
    "",
  ];
}

/** How a repository rebuilds value object `vo` from stored columns. */
export function storedValueObject(
  vo: ValueObjectIR | undefined,
  name: string,
  args: string,
): string {
  return vo && vo.invariants.length > 0 ? `${name}._fromStored(${args})` : `new ${name}(${args})`;
}

/** A boolean expression comparing one VO field by VALUE.  Type-driven:
 *  `===` for primitives / branded ids / enum literals; `.equals(...)` for
 *  nested VOs and `money` (decimal.js `Decimal`); `getTime()` for `Date`;
 *  element-wise recursion for arrays; null-guarded recursion for optionals;
 *  structural JSON comparison for the open-shape `json` primitive. */
function fieldEquals(a: string, b: string, t: TypeIR): string {
  switch (t.kind) {
    case "primitive":
      if (t.name === "money") return `${a}.equals(${b})`;
      if (t.name === "datetime") return `${a}.getTime() === ${b}.getTime()`;
      if (t.name === "json") return `JSON.stringify(${a}) === JSON.stringify(${b})`;
      return `${a} === ${b}`;
    case "valueobject":
    case "entity":
      return `${a}.equals(${b})`;
    case "array":
      return `(${a}.length === ${b}.length && ${a}.every((__e, __i) => ${fieldEquals(
        "__e",
        `${b}[__i]!`,
        t.element,
      )}))`;
    case "optional":
      return `(${a} === null || ${b} === null ? ${a} === ${b} : ${fieldEquals(a, b, t.inner)})`;
    default:
      return `${a} === ${b}`;
  }
}
