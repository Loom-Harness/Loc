import type { EnumIR, ValueObjectIR } from "../../../ir/types/loom-ir.js";
import { lines } from "../../../util/code-builder.js";
import { upperFirst } from "../../../util/naming.js";
import { ruleCode, ruleText } from "../../_i18n/rule-text.js";
import { DOMAIN_NAMES } from "../../_symbols/plan.js";
import { csMemberScope, csParamIdent, typeMemberNames } from "../bcl-collision.js";
import { sortedCsUsings } from "../cs-symbols.js";
import { ROLE_ROOT } from "../layout.js";
import {
  collectCsExprUsings,
  collectCsTypeUsings,
  renderCsExpr,
  renderCsType,
} from "../render-expr.js";
import { collectCsStmtUsings, renderCsStatements } from "../render-stmt.js";
import { csRuleParams } from "../wire-policy-cs.js";

// Enum → C# enum.  Value object → sealed record with explicit
// constructors (so invariants always run; positional records would
// skip the invariant block).

export function renderEnum(e: EnumIR, ns: string): string {
  const valueLines = e.values.map(
    (v, i) => `    ${DOMAIN_NAMES.csharp.binding(v)}${i < e.values.length - 1 ? "," : ""}`,
  );
  return (
    lines(
      "// Auto-generated.",
      `namespace ${ns}.${ROLE_ROOT.Domain}.Enums;`,
      "",
      `public enum ${e.name}`,
      "{",
      ...valueLines,
      "}",
    ) + "\n"
  );
}

export function renderValueObject(vo: ValueObjectIR, ns: string): string {
  // Non-implicit namespaces this value object's rendered expressions
  // reach into (e.g. System.Text.RegularExpressions for an invariant
  // using `value.matches(...)`), collected over the same invariant /
  // derived / function bodies rendered below.
  const usings = new Set<string>();
  for (const inv of vo.invariants) {
    collectCsExprUsings(inv.expr, usings, ns);
    if (inv.guard) collectCsExprUsings(inv.guard, usings, ns);
  }
  for (const d of vo.derived) collectCsExprUsings(d.expr, usings, ns);
  for (const fn of vo.functions) {
    if ("expr" in fn.body) collectCsExprUsings(fn.body.expr, usings, ns);
    else collectCsStmtUsings(fn.body.stmts, usings, ns);
  }
  // …and the namespaces its rendered TYPES name.  The expression collectors
  // above see only what a BODY reaches into, but every position below renders
  // a `TypeIR` too — the property declarations, the constructor parameter
  // list, the derived-property types and each function's params/return.  An
  // enum-typed field (`country: Country`) renders a bare `Country` in three of
  // them and lives in `<ns>.Domain.Enums`, a namespace no expression here
  // mentions: without this the file does not compile (CS0246), which is
  // exactly what the ERP example's `Address` / `Quantity` hit.  Collected
  // rather than added unconditionally so a VO with no enum/id field keeps a
  // using-clean header under `/warnaserror` (CS8019).
  for (const f of vo.fields) collectCsTypeUsings(f.type, usings, ns);
  for (const d of vo.derived) collectCsTypeUsings(d.type, usings, ns);
  for (const fn of vo.functions) {
    collectCsTypeUsings(fn.returnType, usings, ns);
    for (const p of fn.params) collectCsTypeUsings(p.type, usings, ns);
  }
  // A field spelled like a static receiver (`Math`, `Regex`, the `System`
  // root, …) shadows it inside the record — see bcl-collision.ts.
  const renderCtx = { thisName: "this", memberScope: csMemberScope(typeMemberNames(vo), ns) };
  // An enum leaf serialises as its member NAME, not System.Text.Json's default
  // ordinal, for every serializer of the value object (a document snapshot, an
  // outbox payload), matching the wire's global `JsonStringEnumConverter` and
  // the text an enum column stores; a stored ordinal still reads back.
  const propLines = vo.fields.flatMap((f) => {
    const leaf = f.type.kind === "optional" ? f.type.inner : f.type;
    return [
      ...(leaf.kind === "enum"
        ? [
            `    [System.Text.Json.Serialization.JsonConverter(typeof(System.Text.Json.Serialization.JsonStringEnumConverter<${renderCsType(leaf)}>))]`,
          ]
        : []),
      `    public ${renderCsType(f.type)} ${upperFirst(f.name)} { get; init; }`,
    ];
  });
  // A field spelled with a capital (`Guid: string`) would give a constructor
  // parameter identical to its property — `Guid = Guid;` assigns the parameter
  // to itself (CS1717 + CS8618) — so such a parameter is renamed (`guid`).
  // `csParamIdent` is the identity for an ordinary lower-case field; a field
  // spelled like a C# keyword (`static`) takes the verbatim prefix (`@static`).
  const ctorParam = (name: string): string =>
    renderCtx.memberScope.members.has(name)
      ? csParamIdent(name, renderCtx.memberScope)
      : DOMAIN_NAMES.csharp.binding(name);
  const ctorParams = vo.fields
    .map((f) => `${renderCsType(f.type)} ${ctorParam(f.name)}`)
    .join(", ");
  const ctorAssignments = vo.fields.map(
    (f) => `        ${upperFirst(f.name)} = ${ctorParam(f.name)};`,
  );
  const invariantLines = vo.invariants.map((inv) => {
    const check = inv.guard
      ? `if ((${renderCsExpr(inv.guard, renderCtx)}) && !(${renderCsExpr(inv.expr, renderCtx)}))`
      : `if (!(${renderCsExpr(inv.expr, renderCtx)}))`;
    const text = ruleText(inv);
    // Its own exception, answered with an errors[] entry; it carries the same
    // `code` the wire rung does (a named rule's identity key, else the generic
    // key of an unnamed one) and a named rule's read values.
    const params = inv.message ? csRuleParams(inv, (e) => renderCsExpr(e, renderCtx)) : undefined;
    const code = `, ${JSON.stringify(ruleCode(inv))}${params ? `, ${params}` : ""}`;
    return `        ${check} throw new ValueObjectInvariantException(${JSON.stringify(vo.name)}, ${JSON.stringify(text)}${code});`;
  });
  const efCtorAssignments = vo.fields.map((f) => `        ${upperFirst(f.name)} = default!;`);
  const derivedLines = vo.derived.map(
    (d) =>
      `    public ${renderCsType(d.type)} ${upperFirst(d.name)} => ${renderCsExpr(d.expr, renderCtx)};`,
  );
  const fnLines = vo.functions.flatMap((fn) => {
    const params = fn.params
      .map((p) => `${renderCsType(p.type)} ${csParamIdent(p.name, renderCtx.memberScope)}`)
      .join(", ");
    // Public: a value object's function is called from the aggregates and
    // workflows that hold the value (`Total.Plus(tip)`), never only from inside.
    const head = `    public ${renderCsType(fn.returnType)} ${upperFirst(fn.name)}(${params})`;
    if ("expr" in fn.body) {
      return [`${head} => ${renderCsExpr(fn.body.expr, renderCtx)};`];
    }
    const body = renderCsStatements(fn.body.stmts, renderCtx);
    return [head, "    {", ...(body.length > 0 ? [body] : []), "    }"];
  });

  const extraUsings = sortedCsUsings(usings);
  return (
    lines(
      "// Auto-generated.",
      "using System;",
      ...extraUsings,
      `using ${ns}.${ROLE_ROOT.Domain}.Common;`,
      "",
      `namespace ${ns}.${ROLE_ROOT.Domain}.ValueObjects;`,
      "",
      `public sealed record ${vo.name}`,
      "{",
      ...propLines,
      `    public ${vo.name}(${ctorParams})`,
      "    {",
      ...ctorAssignments,
      ...invariantLines,
      "    }",
      "",
      "    /// <summary>Parameterless constructor reserved for EF Core / serializers.</summary>",
      `    private ${vo.name}()`,
      "    {",
      ...efCtorAssignments,
      "    }",
      "",
      // Loading trusts the store: a value read back from its columns is the
      // value that was written, so its invariants are not re-run (a tightened
      // invariant must not make stored rows unreadable).
      "    /// <summary>The value as stored, composed without re-running its invariants.</summary>",
      `    public static ${vo.name} FromStored(${ctorParams}) => new()`,
      "    {",
      ...vo.fields.map((f) => `        ${upperFirst(f.name)} = ${ctorParam(f.name)},`),
      "    };",
      "",
      ...derivedLines,
      ...fnLines,
      "}",
    ) + "\n"
  );
}
