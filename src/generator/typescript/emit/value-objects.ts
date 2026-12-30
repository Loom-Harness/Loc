import type {
  BoundedContextIR,
  EnumIR,
  ExprIR,
  FieldIR,
  TypeIR,
  ValueObjectIR,
} from "../../../ir/types/loom-ir.js";
import { forApiRead } from "../../../ir/util/wire-access.js";
import { lines } from "../../../util/code-builder.js";
import { lowerFirst } from "../../../util/naming.js";
import { ruleCode, ruleText } from "../../_i18n/rule-text.js";
import { tsImportSlot } from "../../_imports/ts.js";
import { DOMAIN_NAMES } from "../../_symbols/plan.js";
import { barrel, NODE_MODULES } from "../layout.js";
import {
  holdsDates,
  ownValue,
  ownValueOf,
  readOnlyListType,
  type TsRenderContext,
} from "../render-expr.js";
import {
  type DomainTypeHome,
  domainTypesFrom,
  renderModuleExpr,
  renderModuleType,
} from "../render-module-expr.js";
import { renderTsStatements } from "../render-stmt.js";
import { T } from "../ts-symbols.js";
import { tsAndOperand, tsNot } from "../ts-syntax.js";
import { refusalWith, tsRuleParams } from "../wire-policy-ts.js";

// ---------------------------------------------------------------------------
// Enums + value objects emitted into one file.  Enums become
// `as const` objects + a literal-union type; value objects become
// classes with constructor-based invariant checks, VALUE equality
// (`equals()` — S9: a VO's defining property; reference identity is
// the entity semantics), getter-style `derived`, and public methods
// per `function`.
// ---------------------------------------------------------------------------

/** `home` names the module that declares each value object and enum the
 *  context can use: one of this module's own is spelled bare, any other is
 *  imported from there. */
export function renderEnumsAndValueObjects(ctx: BoundedContextIR, home: DomainTypeHome): string {
  return (
    lines(
      "// Auto-generated.",
      tsImportSlot("decimal.js"),
      tsImportSlot(barrel("ids")),
      // A value object's invariant raises `ValueObjectInvariantError` (a
      // DomainError the routers answer with an errors[] entry); a plain
      // `DomainError` stays where the body still spells one.
      tsImportSlot(NODE_MODULES.errors, { order: ["DomainError", "ValueObjectInvariantError"] }),
      "",
      ...ctx.enums.flatMap(renderEnum),
      ...ctx.valueObjects.flatMap((v) => renderValueObject(v, ctx, home)),
    ) + "\n"
  );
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

function renderValueObject(
  v: ValueObjectIR,
  ctx: BoundedContextIR,
  home: DomainTypeHome,
): string[] {
  const exprCtx: TsRenderContext = { thisName: "this", ...domainTypesFrom(home) };
  const expr = (e: ExprIR): string => renderModuleExpr(e, exprCtx);
  const type = (t: TypeIR): string => renderModuleType(t, home);
  const fieldType = (t: TypeIR): string => readOnlyListType(type(t), t);
  // Explicit field declarations + constructor assignments, not TypeScript
  // parameter properties — the latter is non-erasable sugar the type
  // checker must desugar, which Node's `--experimental-strip-types` /
  // unflagged type stripping (Node 24) rejects outright
  // (`ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX`); see docs/debugging.md
  // (the generated TypeScript must stay erasable). Semantically identical output otherwise.
  const fieldDecls = v.fields.map(
    (f) =>
      `  readonly ${DOMAIN_NAMES.ts.field(f.name)}${holdsDates(f.type) ? "!" : ""}: ${fieldType(f.type)};`,
  );
  // A constructor PARAMETER is a binding, so a field named after a reserved
  // word (`yield`, a strict-mode reserved word in every ES module) binds under
  // its escaped spelling; the property keeps the declared name — any string is
  // a legal TS property (eval item 6, ruling D2).
  const ctorParams = v.fields.map(
    (f, i) =>
      `    ${DOMAIN_NAMES.ts.binding(f.name)}: ${fieldType(f.type)}${i < v.fields.length - 1 ? "," : ""}`,
  );
  // A date can be changed in place, so each read of one gives a new date.  An own
  // property rather than a getter of the class: a copy, a comparison and
  // `JSON.stringify` see it like any other field.
  const dated = v.fields.filter((f) => holdsDates(f.type));
  const dateProperty = (f: FieldIR): string =>
    `{ enumerable: true, get: () => ${ownValue(DOMAIN_NAMES.ts.binding(f.name), f.type)} }`;
  const ctorAssignments = v.fields.flatMap((f) => {
    const [field, given] = [DOMAIN_NAMES.ts.field(f.name), DOMAIN_NAMES.ts.binding(f.name)];
    const own = ownValue(given, f.type);
    return holdsDates(f.type)
      ? [
          `    ${given} = ${own};`,
          `    Object.defineProperty(this, ${JSON.stringify(field)}, ${dateProperty(f)});`,
        ]
      : [`    this.${field} = ${own};`];
  });
  // Invariant violations throw DomainError, not a bare Error (S9): a VO
  // tripping on request input must surface through the ProblemDetails
  // taxonomy (400), never as an unclassified 500.
  const invariants = v.invariants.map((inv) => {
    const check = inv.guard
      ? `if (${tsAndOperand(expr(inv.guard), inv.guard)} && ${tsNot(expr(inv.expr))})`
      : `if (${tsNot(expr(inv.expr))})`;
    const text = ruleText(inv);
    // The rule carries the same `code` the wire rung does (its identity key, or
    // the generic key of an unnamed rule), and a named one the values it read,
    // so the errors[] entry a body-side breach answers can be localised too.
    const params = inv.message ? tsRuleParams(inv, expr, v, ctx) : undefined;
    const tail = `, ${JSON.stringify(ruleCode(inv))}`;
    const refusal = (given: string): string =>
      `new ${T.ValueObjectInvariantError}(${JSON.stringify(v.name)}, ${JSON.stringify(text)}${tail}${given})`;
    return `    ${check} throw ${refusalWith(params, refusal)};`;
  });
  const derived = v.derived.map(
    (d) =>
      `  get ${DOMAIN_NAMES.ts.field(d.name)}(): ${type(d.type)} { return ${holdsDates(d.type) ? ownValueOf(expr(d.expr), d.expr, d.type) : expr(d.expr)}; }`,
  );
  const fns = v.functions.flatMap((fn) => {
    const params = fn.params
      .map((p) => `${DOMAIN_NAMES.ts.binding(p.name)}: ${type(p.type)}`)
      .join(", ");
    // Value-object functions are part of the VO's public surface — they're
    // invoked across aggregate boundaries (e.g. `probability.asFraction()`
    // from an aggregate's derived field), so they cannot be `private`.
    const head = `  ${lowerFirst(fn.name)}(${params}): ${type(fn.returnType)}`;
    if ("expr" in fn.body) {
      const { expr: value } = fn.body;
      const text = expr(value);
      return [
        `${head} { return ${holdsDates(fn.returnType) ? ownValueOf(text, value, fn.returnType) : text}; }`,
      ];
    }
    return [`${head} {`, renderTsStatements(fn.body.stmts, false, undefined, exprCtx), `  }`];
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
          `    ${dated.length > 0 ? "const stored =" : "return"} Object.assign(Object.create(${v.name}.prototype) as ${v.name}, {`,
          ...v.fields.map(
            (f) => `      ${DOMAIN_NAMES.ts.field(f.name)}: ${DOMAIN_NAMES.ts.binding(f.name)},`,
          ),
          "    });",
          ...dated.map(
            (f) =>
              `    Object.defineProperty(stored, ${JSON.stringify(DOMAIN_NAMES.ts.field(f.name))}, ${dateProperty(f)});`,
          ),
          ...(dated.length > 0 ? ["    return stored;"] : []),
          "  }",
          "",
        ];
  // A serialized value object leaves its `internal` / `secret` fields out, so a
  // body that answers the instance itself discloses what the wire projection
  // does.  Persistence encodes field by field and is not affected.
  // It also writes the model's name for a field the class spells another way.
  const readable = forApiRead(v.fields);
  const toJson =
    readable.length === v.fields.length &&
    v.fields.every((f) => DOMAIN_NAMES.ts.field(f.name) === f.name)
      ? []
      : [
          "  toJSON(): Record<string, unknown> {",
          `    return { ${readable.map((f) => `${f.name}: this.${DOMAIN_NAMES.ts.field(f.name)}`).join(", ")} };`,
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
    case "optional": {
      // `tsc` forgets in the callback of a list's `every` that `b` is there.
      const there = t.inner.kind === "array" ? `${b}!` : b;
      return `(${a} === null || ${b} === null ? ${a} === ${b} : ${fieldEquals(a, there, t.inner)})`;
    }
    default:
      return `${a} === ${b}`;
  }
}
