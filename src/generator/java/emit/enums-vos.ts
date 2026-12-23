// Enum → Java enum (constants keep the DSL casing — the wire serialises
// `name()`, so casing IS the cross-backend wire contract).  Value object
// → record with a compact constructor running the invariants (compact-
// constructor parameters carry the values; `this` is not yet available
// there, hence `bareProps`).

import type { EnumIR, TypeIR, ValueObjectIR } from "../../../ir/types/loom-ir.js";
import { lines } from "../../../util/code-builder.js";
import { ruleCode, ruleText } from "../../_i18n/rule-text.js";
import { JAVA_IMPORTS, javaProjectRef, javaRef } from "../../_imports/java.js";
import { DOMAIN_NAMES } from "../../_symbols/plan.js";
import { isMangled } from "../java-ident.js";
import { kernelPkg, projectTypesImport } from "../layout.js";
import {
  buildJavaRegexFields,
  collectJavaRegexLiterals,
  renderJavaExpr,
  renderJavaType,
} from "../render-expr.js";
import { renderJavaStatements } from "../render-stmt.js";
import { javaRuleParamsTail } from "../wire-policy-java.js";

const JSON_PROPERTY = javaRef("com.fasterxml.jackson.annotation", "JsonProperty");

/** `@JsonProperty("<name>") ` for a mangled `.ddd` name (the original spelling
 *  pinned back onto the JSON property), else nothing — `jsonProp`'s shape. */
function jsonPropRef(name: string): string {
  return isMangled(name) ? `@${JSON_PROPERTY}("${name}") ` : "";
}

export function renderJavaEnum(e: EnumIR, pkg: string): string {
  // M-T6.36 — a `.ddd` enum VALUE named after a Java reserved word cannot be an
  // enum constant (`public enum Kind { case }` does not compile), so the
  // constant is mangled.  Two wire contracts then have to be restored, because
  // the constant NAME is both of them:
  //
  //   * JSON — `@JsonProperty("case")` on the constant (Jackson honours it in
  //     both directions for enums), so the request/response body and the
  //     springdoc `enum` list keep the `.ddd` spelling.
  //   * the COLUMN — `@Enumerated(EnumType.STRING)` persists `Enum.name()`,
  //     which would write `case_` where every other backend (and this project's
  //     own seed SQL) writes `case`.  The enum therefore carries a JPA
  //     `AttributeConverter` (`<Enum>.Codec`) over an explicit wire table, and
  //     `jpaFieldAnnotations` selects `@Convert` instead of `@Enumerated` for
  //     exactly the enums that need it (`JpaOpts.mangledEnums`).
  //
  // An enum with no reserved-word value emits byte-identically to before.
  const mangled = e.values.some((v) => isMangled(v));
  const valueLines = e.values.map(
    (v, i) =>
      `    ${mangled ? `@${JSON_PROPERTY}(${JSON.stringify(v)}) ` : ""}${DOMAIN_NAMES.java.binding(v)}${i < e.values.length - 1 ? "," : ";"}`,
  );
  // The trailing separator differs: a plain enum ends its last constant with
  // nothing, a codec-carrying one needs the `;` that opens the class body.
  if (!mangled && valueLines.length > 0) {
    valueLines[valueLines.length - 1] = valueLines[valueLines.length - 1]!.replace(/;$/, "");
  }
  return lines(
    `package ${pkg};`,
    ``,
    JAVA_IMPORTS,
    // A named OpenAPI component (`$ref`), as every backend publishes an enum.
    `@io.swagger.v3.oas.annotations.media.Schema(enumAsRef = true)`,
    `public enum ${e.name} {`,
    ...valueLines,
    mangled ? enumWireCodec(e) : null,
    `}`,
    ``,
  );
}

/** The `<Enum>.Codec` JPA converter + its wire table, emitted only for an enum
 *  whose Java constants had to be mangled.  Keyed by ORDINAL, so the java
 *  constant order and the `.ddd` value order cannot drift apart. */
function enumWireCodec(e: EnumIR): string[] {
  return [
    ``,
    `    /** The .ddd spelling per constant, by ordinal — the value that reaches`,
    `     *  the column and the JSON wire. */`,
    `    private static final String[] __WIRE_NAMES = { ${e.values.map((v) => JSON.stringify(v)).join(", ")} };`,
    ``,
    `    /** Persists the .ddd spelling rather than the mangled name(), so the`,
    `     *  column value matches every other backend and this project's seed SQL. */`,
    `    @jakarta.persistence.Converter`,
    `    public static class Codec implements jakarta.persistence.AttributeConverter<${javaProjectRef(e.name, "enum")}, String> {`,
    `        @Override`,
    `        public String convertToDatabaseColumn(${javaProjectRef(e.name, "enum")} value) {`,
    `            return value == null ? null : __WIRE_NAMES[value.ordinal()];`,
    `        }`,
    ``,
    `        @Override`,
    `        public ${javaProjectRef(e.name, "enum")} convertToEntityAttribute(String column) {`,
    `            if (column == null) return null;`,
    `            for (${javaProjectRef(e.name, "enum")} value : values()) {`,
    `                if (__WIRE_NAMES[value.ordinal()].equals(column)) return value;`,
    `            }`,
    `            throw new IllegalArgumentException("unknown ${e.name}: " + column);`,
    `        }`,
    `    }`,
  ];
}

/** The persistence annotation on an enum record component.  When the record is
 *  `@Embedded` its columns are `TEXT CHECK (… IN (names))`, and Hibernate
 *  defaults an enum to ORDINAL — a 23514 on write — so the component names the
 *  mapping exactly as a root aggregate's enum field does (`jpaFieldAnnotations`).
 *  A record component's annotation propagates to the field Hibernate reads;
 *  Jackson ignores it, so the jsonb-embedded and element-collection uses are
 *  unaffected. */
function enumColumnAnnotation(type: TypeIR, mangledEnums: ReadonlySet<string>): string {
  const t = type.kind === "optional" ? type.inner : type;
  // An enum ARRAY component is one native `text[]` column; it maps exactly as
  // the root aggregate's array arm does (`jpaFieldAnnotations`): the element is
  // stored by name, and a reserved-word enum's codec is a scalar converter that
  // cannot convert a list, so that crossing keeps the plain array mapping.
  if (t.kind === "array" && t.element.kind === "enum") {
    const byName = mangledEnums.has(t.element.name) ? "" : "@Enumerated(EnumType.STRING) ";
    return `${byName}@JdbcTypeCode(SqlTypes.ARRAY) `;
  }
  if (t.kind !== "enum") return "";
  return mangledEnums.has(t.name)
    ? `@Convert(converter = ${javaProjectRef(t.name, "enum")}.Codec.class) `
    : "@Enumerated(EnumType.STRING) ";
}

export function renderJavaValueObject(
  vo: ValueObjectIR,
  basePkg: string,
  pkg: string,
  mangledEnums: ReadonlySet<string> = new Set(),
): string {
  // Hoist `string.matches("…")` regex literals (invariants / derived / pure
  // expr-functions) into `private static final Pattern` fields so the compact
  // constructor — which runs on every construction AND Hibernate hydration —
  // reuses the compiled pattern instead of recompiling it.
  const regexLiterals = new Set<string>();
  for (const inv of vo.invariants) {
    collectJavaRegexLiterals(inv.expr, regexLiterals);
    if (inv.guard) collectJavaRegexLiterals(inv.guard, regexLiterals);
  }
  for (const d of vo.derived) collectJavaRegexLiterals(d.expr, regexLiterals);
  for (const fn of vo.functions) {
    if ("expr" in fn.body) collectJavaRegexLiterals(fn.body.expr, regexLiterals);
  }
  const regex = buildJavaRegexFields(regexLiterals);

  // Compact-constructor scope: parameters by bare name.
  const ctorCtx = { thisName: "this", bareProps: true, regexFields: regex.fields };
  // Method scope (derived / functions): accessors + fields are available.
  const methodCtx = { thisName: "this", regexFields: regex.fields };

  // A VO record component is a WIRE name twice over: Hibernate's JSON
  // FormatMapper serialises the record into a jsonb column (`shape: embedded`,
  // VO arrays) and Jackson serialises it wherever the record reaches a
  // response.  `jid` mangles only a Java reserved word, and `jsonProp` pins
  // the original spelling back onto the JSON property when it does.
  const params = vo.fields
    .map(
      (f) =>
        `${enumColumnAnnotation(f.type, mangledEnums)}${jsonPropRef(f.name)}${renderJavaType(f.type)} ${DOMAIN_NAMES.java.binding(f.name)}`,
    )
    .join(", ");
  const invariantLines = vo.invariants.map((inv) => {
    const check = inv.guard
      ? `if ((${renderJavaExpr(inv.guard, ctorCtx)}) && !(${renderJavaExpr(inv.expr, ctorCtx)}))`
      : `if (!(${renderJavaExpr(inv.expr, ctorCtx)}))`;
    const text = ruleText(inv);
    // A DomainException subclass the advice answers with an errors[] entry; a
    // named rule carries the wire rung's identity-key code.
    const code = `, ${JSON.stringify(ruleCode(inv))}${inv.message ? javaRuleParamsTail(inv, (e) => renderJavaExpr(e, ctorCtx), javaRef(kernelPkg(basePkg), "ValueObjectInvariantException")) : ""}`;
    return `        ${check} throw new ${javaRef(kernelPkg(basePkg), "ValueObjectInvariantException")}(${JSON.stringify(vo.name)}, ${JSON.stringify(text)}${code});`;
  });
  const derivedLines = vo.derived.flatMap((d) => [
    `    public ${renderJavaType(d.type)} ${DOMAIN_NAMES.java.method(d.name)}() {`,
    `        return ${renderJavaExpr(d.expr, methodCtx)};`,
    `    }`,
    ``,
  ]);
  const fnLines = vo.functions.flatMap((fn) => {
    const fnParams = fn.params
      .map((p) => `${renderJavaType(p.type)} ${DOMAIN_NAMES.java.binding(p.name)}`)
      .join(", ");
    // Public: a value object's function is called from the aggregates and
    // workflows that hold the value (`total.plus(tip)`), never only from inside.
    const open = `    public ${renderJavaType(fn.returnType)} ${DOMAIN_NAMES.java.method(fn.name)}(${fnParams}) {`;
    const bodyLine =
      "expr" in fn.body
        ? `        return ${renderJavaExpr(fn.body.expr, methodCtx)};`
        : renderJavaStatements(fn.body.stmts, methodCtx);
    return [open, bodyLine, `    }`, ``];
  });

  const body = [...derivedLines, ...fnLines];
  while (body.length > 0 && body[body.length - 1] === "") body.pop();

  return lines(
    `package ${pkg};`,
    ``,
    `import jakarta.persistence.Convert;`,
    `import jakarta.persistence.Embeddable;`,
    `import jakarta.persistence.EnumType;`,
    `import jakarta.persistence.Enumerated;`,
    `import org.hibernate.annotations.JdbcTypeCode;`,
    `import org.hibernate.type.SqlTypes;`,
    `import org.jmolecules.ddd.annotation.ValueObject;`,
    ``,
    `import ${kernelPkg(basePkg)}.DomainException;`,
    projectTypesImport(basePkg),
    projectTypesImport(basePkg),
    ``,
    // @Embeddable: Hibernate 6.2+ maps records as embedded components,
    // running the compact constructor (and so the invariants) on
    // hydration — same behaviour as the .NET explicit-ctor records.
    `@Embeddable`,
    `@ValueObject`,
    `public record ${vo.name}(${params}) {`,
    regex.decls.length > 0 ? regex.decls.map((d) => `    ${d}`) : null,
    regex.decls.length > 0 ? `` : null,
    vo.invariants.length > 0 ? `    public ${vo.name} {` : null,
    vo.invariants.length > 0 ? invariantLines : null,
    vo.invariants.length > 0 ? `    }` : null,
    body.length > 0 && vo.invariants.length > 0 ? `` : null,
    ...body,
    `}`,
    ``,
  );
}
