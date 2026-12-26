import { createInputFields, isRequiredCreateInput } from "../../../ir/enrich/wire-projection.js";
import { valueObjectBorne, valueObjectParams } from "../../../ir/plan/value-object-params.js";
import type {
  EnrichedAggregateIR,
  ExprIR,
  InvariantIR,
  PayloadIR,
  TypeIR,
  ValueObjectIR,
} from "../../../ir/types/loom-ir.js";
import { emitsRestCreate } from "../../../ir/util/canonical-lifecycle.js";
import { operationNameOf } from "../../../ir/util/declared-request.js";
import {
  type ClassifyContext,
  classifyForWire,
  pickErrorPath,
  type SingleFieldPattern,
  singleFieldShape,
} from "../../../ir/util/invariant-classify.js";
import {
  type MergePatchField,
  mergePatchFields,
  ruleMembers,
} from "../../../ir/util/merge-patch.js";
import { walkExprDeep } from "../../../ir/util/walk.js";
import { fieldCode, fieldLimitChecks, missingFieldMessage } from "../../../ir/util/wire-policy.js";
import { lines } from "../../../util/code-builder.js";
import { upperFirst } from "../../../util/naming.js";
import { javaCodePointLength } from "../../_expr/code-point.js";
import { ruleCode, ruleText } from "../../_i18n/rule-text.js";
import { javaRef } from "../../_imports/java.js";
import { singleFieldMessage } from "../../zod-refine.js";
import { javaLocals, jid, localOf } from "../java-ident.js";
import { J } from "../java-symbols.js";
import { projectTypesImport } from "../layout.js";
import { collectJavaRegexLiterals, renderJavaExpr } from "../render-expr.js";
import { javaRuleParamArgs } from "../wire-policy-java.js";
import { collectWireToDomainImports, wireComponentNullable, wireToDomain } from "./wire.js";

// ---------------------------------------------------------------------------
// Wire-boundary validators — ONE Spring `Validator` per command shape
// (`Create<Agg>Request`, `<Op><Agg>Request`), the .NET FluentValidation analog.
//
// FluentValidation is a PROGRAMMATIC, unified validator: a single
// `AbstractValidator<TCommand>` holds every rule — the single-field
// constraints AND the cross-field `.Must(...)` predicates — run at one seam (the
// Mediator pipeline behavior, before the handler).  The idiomatic Spring mirror
// is Spring's own `org.springframework.validation.Validator` SPI: one validator
// per command, all rules imperative via `errors.rejectValue(field, code, msg)`,
// registered on the controller's `WebDataBinder` (`@InitBinder`) and triggered
// by `@Valid @RequestBody` — surfaced as MethodArgumentNotValidException, mapped
// to the cross-backend 422 `{pointer,message,code?}` envelope by ApiExceptionAdvice.
//
// Rule selection reuses the SHARED classifier
// (`src/ir/util/invariant-classify.ts`): an invariant that became a
// FluentValidation rule on .NET / a Zod refine on Hono becomes the same check
// here — same predicate, same coverage decision.
//
// The validator runs over the request DTO (WIRE types: money / datetime as
// `String`, ids as their value type), so referenced scalar fields are parsed to
// their domain value first (`wireToDomain`: `new BigDecimal(...)` /
// `Instant.parse(...)` / `new XId(...)`) exactly as the service does; value-
// object fields keep their wire record (nested accessors work directly), which
// is why they are never re-parsed here.
// ---------------------------------------------------------------------------

export interface JavaCommandValidator {
  /** e.g. `CreateOrderValidator` — the Spring `Validator` class. */
  className: string;
  /** the `@RequestBody` DTO it validates, e.g. `CreateOrderRequest`. */
  requestType: string;
  content: string;
}

interface CommandSpec {
  className: string;
  requestType: string;
  /** `nullable` is the DTO record's own answer for this slot: true when the
   *  request component is a Java REFERENCE, so `name == null` compiles AND can
   *  be true.  Carried rather than re-derived here because the boxing decision
   *  differs per command shape (an operation body boxes every non-optional
   *  param per RS-26; a create body does not) — see `wireComponentNullable`. */
  params: { name: string; type: TypeIR; optional?: boolean; nullable: boolean }[];
  invariants: InvariantIR[];
  available: ReadonlySet<string>;
  /** VO-invariant → 422: the request's value-object-typed fields whose VO
   *  carries its own invariant.  Each nest-invokes a `<VO>Validator` over the
   *  wire request field (before the service constructs the throwing domain VO). */
  voFields: { field: string; voClass: string; each: boolean }[];
  /** A merge-patch update's members (RS-47) — see `mergePatchChecks`. */
  mergePatch?: readonly MergePatchField[];
  /** Classes this validator names from another package (a `<Vo>Request`
   *  record an aggregate's application package emits). */
  extraImports?: readonly string[];
}

/** Names the generated `validate(Object target, Errors errors)` method spells
 *  itself.  A command field whose parse-local would land on one of them (a
 *  field named `request` → `var request = request.request();`) binds to a
 *  `_`-suffixed local instead (`javaLocals`); the `rejectValue` path and the
 *  `request.<field>()` accessor keep the record-component name. */
const VALIDATOR_METHOD_NAMES: ReadonlySet<string> = new Set(["target", "errors", "request"]);

/** The parse-local each command field binds to (collision-safe). */
function validatorLocals(spec: CommandSpec): ReadonlyMap<string, string> {
  return javaLocals(
    spec.params.map((p) => p.name),
    VALIDATOR_METHOD_NAMES,
  );
}

/** Render context for an invariant predicate over the parse-locals: `bareProps`
 *  renders `this.x` as the local, routed through the collision-safe map. */
function localRenderCtx(spec: CommandSpec, regexFields: Map<string, string>) {
  const locals = validatorLocals(spec);
  const lookup = (n: string): string | undefined => locals.get(n);
  return {
    thisName: "this",
    bareProps: true,
    regexFields,
    propExpr: lookup,
    paramExpr: lookup,
  } as const;
}

function eff(t: TypeIR, optional: boolean): TypeIR {
  return optional && t.kind !== "optional" ? { kind: "optional", inner: t } : t;
}

/** True when a value object carries at least one wire-boundary rule. */
export function voHasWireRules(vo: ValueObjectIR): boolean {
  const available = new Set(vo.fields.map((f) => f.name));
  return vo.invariants.some((inv) => classifyForWire(inv, { available }));
}

/** True when a value object, or a value object nested in it at any depth,
 *  carries a wire rule — so `route: Outer { origin: UnLocode }` validates
 *  `/route/origin/value` at the wire like a top-level `tag: UnLocode` does,
 *  instead of reaching the constructor and answering the domain floor. */
function voValidatesAtWire(
  vo: ValueObjectIR,
  voByName: ReadonlyMap<string, ValueObjectIR>,
  seen: Set<string> = new Set(),
): boolean {
  if (seen.has(vo.name)) return false;
  seen.add(vo.name);
  if (voHasWireRules(vo)) return true;
  return vo.fields.some((f) => {
    const borne = valueObjectBorne(f.type);
    const inner = borne ? voByName.get(borne.name) : undefined;
    return inner !== undefined && voValidatesAtWire(inner, voByName, seen);
  });
}

/** The VO-typed request fields whose VO validates at the wire — the nested
 *  validators a command validator invokes (empty ⇒ none). */
function voRequestFields(
  params: { name: string; type: TypeIR }[],
  voByName: ReadonlyMap<string, ValueObjectIR>,
): { field: string; voClass: string; each: boolean }[] {
  const out: { field: string; voClass: string; each: boolean }[] = [];
  for (const p of params) {
    const borne = valueObjectBorne(p.type);
    if (!borne) continue;
    const vo = voByName.get(borne.name);
    if (!vo || !voValidatesAtWire(vo, voByName)) continue;
    out.push({ field: p.name, voClass: `${borne.name}Validator`, each: borne.each });
  }
  return out;
}

function commandSpecs(
  agg: EnrichedAggregateIR,
  voByName: ReadonlyMap<string, ValueObjectIR>,
  payloads: readonly PayloadIR[],
): CommandSpec[] {
  const specs: CommandSpec[] = [];
  const createInputs = createInputFields(agg);
  // A create validator exists only when there's a field-derived Create<Agg>Request
  // to validate.  Skip when there's no REST create at all, and for event-sourced
  // aggregates, whose create request is keyed by the `create` action's params
  // rather than the field set (`!ctx.esCreateParams`).
  if (emitsRestCreate(agg) && agg.persistedAs !== "eventLog") {
    specs.push({
      className: `Create${agg.name}Validator`,
      requestType: `Create${agg.name}Request`,
      // The create record leaves required inputs UNBOXED, so an `int` slot is
      // a primitive here and a `Money` slot a record — `wireComponentNullable`
      // is fed the same `!isRequiredCreateInput(f)` boxing dto.ts uses.
      params: createInputs.map((f) => ({
        name: f.name,
        type: f.type,
        optional: f.optional,
        nullable: wireComponentNullable(f.type, !isRequiredCreateInput(f)),
      })),
      invariants: agg.invariants,
      available: new Set(createInputs.map((f) => f.name)),
      voFields: voRequestFields(createInputs, voByName),
    });
  }
  for (const op of agg.operations) {
    // A paramless op has no request body → nothing rides `@Valid`; its
    // preconditions (over aggregate state, not wire input) stay on the domain
    // floor, exactly as before (they never classified for the wire).
    if (op.params.length === 0) continue;
    const preconditions: InvariantIR[] = [];
    for (const s of op.statements) {
      if (s.kind === "precondition")
        preconditions.push({ expr: s.expr, source: s.source, message: s.message });
    }
    specs.push({
      className: `${upperFirst(op.name)}${agg.name}Validator`,
      requestType: `${operationNameOf(payloads, agg, op.name)}Request`,
      // RS-26: an operation body BOXES every non-optional param, so even an
      // `int qty` slot is an `Integer` that can arrive null.
      params: op.params.map((p) => ({
        name: p.name,
        type: p.type,
        nullable: wireComponentNullable(p.type, true),
      })),
      // Field-level invariants (SYS-1): a mutating op's validator gets the SAME
      // wire constraints as create, plus its own preconditions; `available =
      // op.params` drops invariants over fields the op doesn't take.
      invariants: [...agg.invariants, ...preconditions],
      available: new Set(op.params.map((p) => p.name)),
      voFields: voRequestFields(op.params, voByName),
      mergePatch: mergePatchFields(op) ?? undefined,
    });
  }
  return specs;
}

/** Build the `<VO> → ValueObjectIR` lookup a validator emit needs to resolve a
 *  request field's VO invariants. */
function voLookup(vos: readonly ValueObjectIR[]): Map<string, ValueObjectIR> {
  return new Map(vos.map((v) => [v.name, v]));
}

export function renderJavaCommandValidators(
  agg: EnrichedAggregateIR,
  pkg: string,
  basePkg: string,
  /** The context's value objects — a VO-typed request field carrying its own
   *  invariant nest-invokes a `<VO>Validator` (VO→422).  Defaults to none for
   *  callers predating the VO path (behaviour-preserving). */
  vos: readonly ValueObjectIR[] = [],
  payloads: readonly PayloadIR[] = [],
): JavaCommandValidator[] {
  const voByName = voLookup(vos);
  const out: JavaCommandValidator[] = [];
  for (const spec of commandSpecs(agg, voByName, payloads)) {
    const content = renderValidatorClass(spec, pkg, basePkg);
    if (content) out.push({ className: spec.className, requestType: spec.requestType, content });
  }
  return out;
}

/** The `<VO>Validator implements Validator` classes for every value object
 *  (used by this aggregate's requests) that carries its own invariant — the
 *  nested validators the command validators invoke.  Reuses the command
 *  validator renderer with the VO's own fields/invariants as the "command". */
export function renderJavaVoValidators(
  agg: EnrichedAggregateIR,
  vos: readonly ValueObjectIR[],
  pkg: string,
  basePkg: string,
  payloads: readonly PayloadIR[] = [],
): JavaCommandValidator[] {
  const voByName = voLookup(vos);
  const wanted = new Set<string>();
  const want = (voClass: string): void => {
    const name = voClass.slice(0, -"Validator".length);
    if (wanted.has(name)) return;
    wanted.add(name);
    const vo = voByName.get(name);
    if (vo) for (const f of voRequestFields(vo.fields, voByName)) want(f.voClass);
  };
  for (const spec of commandSpecs(agg, voByName, payloads))
    for (const f of spec.voFields) want(f.voClass);
  const out: JavaCommandValidator[] = [];
  for (const name of wanted) {
    const vo = voByName.get(name);
    if (!vo) continue;
    const content = renderValidatorClass(
      {
        className: `${vo.name}Validator`,
        requestType: `${vo.name}Request`,
        params: vo.fields.map((f) => ({
          name: f.name,
          type: f.type,
          nullable: wireComponentNullable(f.type, f.optional),
        })),
        invariants: vo.invariants,
        available: new Set(vo.fields.map((f) => f.name)),
        voFields: voRequestFields(vo.fields, voByName),
      },
      pkg,
      basePkg,
    );
    if (content)
      out.push({ className: `${vo.name}Validator`, requestType: `${vo.name}Request`, content });
  }
  return out;
}

/** The wire validators of a context's workflow `create` requests — one
 *  `<Wf>Validator` per workflow whose params bear a rule-carrying value object
 *  (`valueObjectParams`), plus the `<Vo>Validator`s they nest-invoke, all in the
 *  workflows package.  The controller registers each `<Wf>Validator` on its
 *  `WebDataBinder`, so a breach is the wire 422 at `/<param>/<member>` an
 *  operation param answers, not the domain floor the body's constructor
 *  raises.  `voRequestPkgOf` names the package of a `<Vo>Request` record an
 *  aggregate emits (`null`: the workflows package emits it itself). */
export function renderJavaWorkflowValidators(
  workflows: readonly { name: string; params: readonly { name: string; type: TypeIR }[] }[],
  vos: readonly ValueObjectIR[],
  pkg: string,
  basePkg: string,
  voRequestPkgOf: (vo: string) => string | null | undefined,
): JavaCommandValidator[] {
  const voByName = voLookup(vos);
  const importOf = (vo: string): string[] => {
    const at = voRequestPkgOf(vo);
    return at && at !== pkg ? [`${at}.${vo}Request`] : [];
  };
  const out: JavaCommandValidator[] = [];
  const wanted = new Set<string>();
  const want = (voClass: string): void => {
    const name = voClass.slice(0, -"Validator".length);
    if (wanted.has(name)) return;
    wanted.add(name);
    const vo = voByName.get(name);
    if (vo) for (const f of voRequestFields(vo.fields, voByName)) want(f.voClass);
  };
  for (const wf of workflows) {
    const params = valueObjectParams(wf.params).map(({ param }) => param);
    const voFields = voRequestFields(params, voByName);
    if (voFields.length === 0) continue;
    for (const f of voFields) want(f.voClass);
    const className = `${upperFirst(wf.name)}Validator`;
    const requestType = `${upperFirst(wf.name)}Request`;
    const content = renderValidatorClass(
      {
        className,
        requestType,
        params: wf.params.map((p) => ({ name: p.name, type: p.type, nullable: true })),
        invariants: [],
        available: new Set(wf.params.map((p) => p.name)),
        voFields,
      },
      pkg,
      basePkg,
    );
    if (content) out.push({ className, requestType, content });
  }
  for (const name of [...wanted].sort()) {
    const vo = voByName.get(name);
    if (!vo) continue;
    const content = renderValidatorClass(
      {
        className: `${vo.name}Validator`,
        requestType: `${vo.name}Request`,
        params: vo.fields.map((f) => ({
          name: f.name,
          type: f.type,
          nullable: wireComponentNullable(f.type, f.optional),
        })),
        invariants: vo.invariants,
        available: new Set(vo.fields.map((f) => f.name)),
        voFields: voRequestFields(vo.fields, voByName),
        extraImports: importOf(vo.name),
      },
      pkg,
      basePkg,
    );
    if (content)
      out.push({ className: `${vo.name}Validator`, requestType: `${vo.name}Request`, content });
  }
  return out;
}

/** The (className, requestType) of every command validator actually emitted for
 *  the aggregate — the controller uses these to register them on its
 *  `WebDataBinder` (`@InitBinder`).  A cheap re-derivation (validators are tiny),
 *  mirroring the old `opHasWireValidator` render-and-check. */
export function javaCommandValidatorNames(
  agg: EnrichedAggregateIR,
  vos: readonly ValueObjectIR[] = [],
  payloads: readonly PayloadIR[] = [],
): { className: string; requestType: string }[] {
  return renderJavaCommandValidators(agg, "_", "_", vos, payloads).map(
    ({ className, requestType }) => ({
      className,
      requestType,
    }),
  );
}

/** The `<VO>Validator` nested-invoke blocks for a command's VO-typed fields —
 *  each pushes the field's nested error path, runs the VO validator over the
 *  wire request field, and pops (so a `qty.value` error surfaces as `/qty/value`).
 *  A collection field iterates with an indexed nested path. */
function voNestedInvokes(spec: CommandSpec): string[] {
  const out: string[] = [];
  for (const f of spec.voFields) {
    const accessor = `request.${jid(f.field)}()`;
    if (f.each) {
      out.push(
        `        if (${accessor} != null) {`,
        `            for (int i = 0; i < ${accessor}.size(); i++) {`,
        `                errors.pushNestedPath("${jid(f.field)}[" + i + "]");`,
        `                ${VALIDATION_UTILS}.invokeValidator(new ${f.voClass}(), ${accessor}.get(i), errors);`,
        `                errors.popNestedPath();`,
        `            }`,
        `        }`,
      );
    } else {
      out.push(
        `        if (${accessor} != null) {`,
        `            errors.pushNestedPath("${jid(f.field)}");`,
        `            ${VALIDATION_UTILS}.invokeValidator(new ${f.voClass}(), ${accessor}, errors);`,
        `            errors.popNestedPath();`,
        `        }`,
      );
    }
  }
  return out;
}

const VALIDATION_UTILS = javaRef("org.springframework.validation", "ValidationUtils");

function renderValidatorClass(spec: CommandSpec, pkg: string, basePkg: string): string | null {
  const imports = new Set<string>(spec.extraImports ?? []);
  const regexFields = new Map<string, string>();
  const checks = buildChecks(spec, regexFields);
  const voInvokes = voNestedInvokes(spec);
  if (checks.length === 0 && voInvokes.length === 0) return null;

  // Parse-locals only for fields the checks actually reference (bare names),
  // mirroring the service's wire→domain parse so predicates run over the domain
  // value (a money field becomes a `BigDecimal` local, etc.).
  // The checks render through `renderJavaExpr`, which spells a keyword-named
  // param with its MANGLED host identifier (`do` → `do_`), so the reference
  // probe has to look for the same spelling — `\bdo\b` never matches `do_`.
  const locals = validatorLocals(spec);
  const referenced = spec.params.filter((p) =>
    new RegExp(`\\b${localOf(locals, p.name)}\\b`).test(checks.join("\n")),
  );
  const lets = referenced.map((p) => {
    collectWireToDomainImports(eff(p.type, !!p.optional), imports, basePkg);
    return `        var ${localOf(locals, p.name)} = ${validatorLocal(eff(p.type, !!p.optional), `request.${jid(p.name)}()`, `/${p.name}`)};`;
  });

  const patternFields = [...regexFields].map(
    ([pat, name]) =>
      `    private static final ${J.Pattern} ${name} = ${J.Pattern}.compile(${JSON.stringify(pat)});`,
  );

  return lines(
    `package ${pkg};`,
    ``,
    ...[...imports].sort().map((i) => `import ${i};`),
    imports.size > 0 ? `` : null,
    `import org.springframework.validation.Errors;`,
    `import org.springframework.validation.Validator;`,
    ``,
    projectTypesImport(basePkg),
    projectTypesImport(basePkg),
    projectTypesImport(basePkg),
    ``,
    `/** Wire-boundary validator (422) — one Spring Validator holding every rule`,
    ` *  (single-field + cross-field) for this command, run at the \`@Valid\` seam.`,
    ` *  The .NET FluentValidation analog: one AbstractValidator, one seam. */`,
    `public final class ${spec.className} implements Validator {`,
    ...(patternFields.length > 0 ? [...patternFields, ``] : []),
    `    @Override`,
    `    public boolean supports(Class<?> clazz) {`,
    `        return ${spec.requestType}.class.equals(clazz);`,
    `    }`,
    ``,
    `    @Override`,
    `    public void validate(Object target, Errors errors) {`,
    `        var request = (${spec.requestType}) target;`,
    ...lets,
    ...checks,
    ...voInvokes,
    `    }`,
    `}`,
    ``,
  );
}

/** The parse expression for a referenced field's local.  Scalars/ids parse to
 *  their domain value (`wireToDomain`); a value-object-bearing field keeps its
 *  wire record (its `to<VO>` parser is service-private, and nested accessors
 *  read the same shape) so member predicates resolve without it. */
function validatorLocal(type: TypeIR, expr: string, pointer: string): string {
  // The validator runs at the `@Valid` seam, before the service, so a parse it
  // refuses (a malformed money) is the refusal the client sees: it carries the
  // field's own wire pointer.
  return bearsValueObject(type) ? expr : wireToDomain(type, expr, pointer);
}

function bearsValueObject(type: TypeIR): boolean {
  switch (type.kind) {
    case "valueobject":
      return true;
    case "array":
      return bearsValueObject(type.element);
    case "optional":
      return bearsValueObject(type.inner);
    default:
      return false;
  }
}

/** The `if (!(predicate)) errors.rejectValue(...)` lines for one command's
 *  classified invariants — single-field shapes via `patternCheck`, everything
 *  else via a rendered generic predicate. */
function buildChecks(spec: CommandSpec, regexFields: Map<string, string>): string[] {
  const ctx: ClassifyContext = { available: spec.available };
  const checks: string[] = [];
  const typeOf = (field: string): TypeIR | undefined =>
    spec.params.find((p) => p.name === field)?.type;
  const nullableOf = (field: string): boolean =>
    spec.params.find((p) => p.name === field)?.nullable ?? false;

  // A merge-patch update (RS-47): an explicit `null` on a required member is
  // refused as missing, and each rule below runs only when the body carried
  // every member it reads — otherwise the domain floor judges the merged state.
  const patch = spec.mergePatch;
  for (const f of patch ?? []) {
    if (f.nullable) continue;
    checks.push(
      `        if (request.has(${JSON.stringify(f.name)}) && ${localOf(validatorLocals(spec), f.name)} == null) errors.rejectValue(${JSON.stringify(jid(f.name))}, "NotNull", ${JSON.stringify(missingFieldMessage(f.name))});`,
    );
  }
  const carriedOnly = (inv: InvariantIR, ruleLines: string[]): string[] => {
    const members = patch ? ruleMembers(inv, spec.available) : [];
    if (members.length === 0) return ruleLines;
    return [
      `        if (${members.map((m) => `request.has(${JSON.stringify(m)})`).join(" && ")}) {`,
      ...ruleLines.map((l) => `    ${l}`),
      `        }`,
    ];
  };
  for (const inv of spec.invariants) {
    if (!classifyForWire(inv, ctx)) continue;
    const message = ruleText(inv);
    const code = ruleCode(inv);
    const args = inv.message
      ? javaRuleParamArgs(inv, (e) => renderJavaExpr(e, localRenderCtx(spec, regexFields)))
      : undefined;
    const single = singleFieldShape(inv);
    if (single && spec.available.has(single.field)) {
      checks.push(
        ...carriedOnly(
          inv,
          patternCheck(
            single.field,
            single.pattern,
            typeOf(single.field),
            nullableOf(single.field),
            // An unnamed single-field rule answers node's synthesized
            // sentence, not the generic refine default every other shape uses
            // (D-MESSAGELESS-RULE-WIRE-MESSAGE).
            inv.message ? message : singleFieldMessage(single.field, single.pattern),
            code,
            regexFields,
            localOf(validatorLocals(spec), single.field),
            args,
          ),
        ),
      );
      continue;
    }
    // Generic predicate over the command values — the .NET `.Must(...)` arm.
    // `bareProps` renders `this.x` refs as the parsed local names declared above.
    const path = pickErrorPath(inv) ?? spec.params[0]?.name ?? "";
    // A GUARDED invariant (`invariant P when G`) is the implication `G -> P`,
    // NOT `P`.  Rendering only the consequent turns a conditional rule into an
    // unconditional one and 422-refuses a body the domain layer itself accepts
    // — so the guard rides here exactly as it does on .NET
    // (`.Must(x => !(guard) || (body))`, dotnet/validator-emit.ts), node
    // (`.refine(d => !(guard) || …)`) and python.  `singleFieldShape` returns
    // null for every guarded invariant (ir/util/invariant-classify.ts), so
    // this arm is the only one a guard can reach: nothing else re-enforces it.
    // Regex literals are collected from BOTH halves — the guard is
    // rendered source like any other, and a `Pattern` field it needs is
    // otherwise never declared.  Body first, so an UNGUARDED invariant keeps
    // its existing `MATCHES_PATTERN_<n>` numbering byte-identically.
    const literals = [
      ...collectJavaRegexLiterals(inv.expr),
      ...(inv.guard ? collectJavaRegexLiterals(inv.guard) : []),
    ];
    for (const p of literals) {
      if (!regexFields.has(p)) regexFields.set(p, `MATCHES_PATTERN_${regexFields.size}`);
    }
    const renderOpts = localRenderCtx(spec, regexFields);
    const body = renderJavaExpr(inv.expr, renderOpts);
    // #2857 (F19): a guarded invariant crosses the wire WITH its guard; C0.2a
    // (F31): a nullable operand skips the bound rather than dereferencing null.
    // Both compose — the null-skip wraps the guarded predicate, and its member
    // walk covers the guard as well as the body.
    const predicate = inv.guard ? `!(${renderJavaExpr(inv.guard, renderOpts)}) || (${body})` : body;
    checks.push(
      ...carriedOnly(inv, [
        reject(path, code, message, nullSkipRefs(predicate, spec, inv, regexFields), args),
      ]),
    );
  }
  return checks;
}

/** F23's null-skip on the GENERIC-predicate arm.
 *
 *  `patternCheck` guards the single-field shapes, but an invariant whose
 *  expression DEREFERENCES a nullable command value — `balance.amount >= 0`,
 *  where `balance` is a required `Money` — falls through to the rendered
 *  predicate, which had no guard at all:
 *
 *      var balance = request.balance();
 *      if (!(balance.amount().compareTo(new BigDecimal("0")) >= 0)) …
 *          NullPointerException: Cannot invoke "MoneyRequest.amount()"
 *                                because "balance" is null            → 500
 *
 *  for a body the record's own `@NotNull` was about to answer 422. This
 *  validator is a Spring `Validator` that Bean Validation runs ALONGSIDE those
 *  annotations, not after them, so the predicate reaches the null first.
 *  Skipping leaves the absence to the annotation that describes it — the same
 *  decision F23 took for the single-field arms.
 *
 *  Guarded values are the REFERENCE-typed params the predicate names (a
 *  primitive can never be null and `int == null` does not compile). An
 *  invariant that mentions `null` ITSELF is left alone: it is asking about
 *  absence, so skipping on absence would delete the check. */
function nullSkipRefs(
  predicate: string,
  spec: CommandSpec,
  inv: InvariantIR,
  regexFields: Map<string, string>,
): string {
  if (mentionsNullLiteral(inv.expr) || (inv.guard && mentionsNullLiteral(inv.guard)))
    return predicate;
  const locals = validatorLocals(spec);
  const guards = new Map<number, Set<string>>();
  const add = (depth: number, g: string): void => {
    const at = guards.get(depth) ?? new Set<string>();
    at.add(g);
    guards.set(depth, at);
  };
  for (const p of spec.params) {
    const local = localOf(locals, p.name);
    if (p.nullable && new RegExp(`\\b${local}\\b`).test(predicate)) add(0, `${local} == null`);
  }
  // …and every MEMBER STEP along a chain rooted at one of those params.
  // `balance == null` alone still left `balance.amount()` returning null into
  // `.compareTo(...)`: `{"balance": {"currency": ""}}` (the required `amount`
  // simply omitted) threw
  //   NullPointerException: … because the return value of
  //   "MoneyRequest.amount()" is null
  // — the nested `@NotNull` was about to answer 422 with `/balance/amount`.
  const render = (e: ExprIR): string => renderJavaExpr(e, localRenderCtx(spec, regexFields));
  // The guard (`invariant … when <guard>`, #2857) is rendered into the same
  // predicate, so its chains need the same skips.
  for (const root of [inv.expr, inv.guard]) {
    if (!root) continue;
    walkExprDeep(root, (e) => {
      if (e.kind !== "member") return;
      // A member off a SCALAR receiver is an intrinsic (`note.length`, rendered
      // `((int) note.codePoints().count())`), not a record field: the depth-0
      // param guard already covers its receiver, and `int == null` does not
      // compile. Only record fields (VO / entity receivers) get a step guard.
      const recv = e.receiverType.kind === "optional" ? e.receiverType.inner : e.receiverType;
      if (recv.kind === "primitive") return;
      const depth = chainDepth(e, spec);
      if (depth === null) return;
      // A PRIMITIVE accessor can never be null and `int == null` does not compile.
      if (!wireComponentNullable(e.memberType, false)) return;
      add(depth, `${render(e)} == null`);
    });
  }
  // Shallow first: the guard for `a` has to short-circuit before `a.b()` runs.
  const ordered = [...guards.entries()].sort((x, y) => x[0] - y[0]).flatMap(([, set]) => [...set]);
  return ordered.length === 0 ? predicate : `${ordered.join(" || ")} || ${predicate}`;
}

/** How many member steps from a nullable command param this access sits at, or
 *  null when the chain is not rooted at one (a literal, `this`, a call). */
function chainDepth(e: ExprIR, spec: CommandSpec): number | null {
  let depth = 1;
  let cur: ExprIR = e;
  for (;;) {
    if (cur.kind !== "member") break;
    cur = cur.receiver;
    depth++;
  }
  if (cur.kind !== "ref") return null;
  const param = spec.params.find((p) => p.name === cur.name);
  return param?.nullable ? depth : null;
}

/** True when the expression asks about absence anywhere: a `null` literal,
 *  or a `??` (which answers its fallback for an absent left). */
function mentionsNullLiteral(expr: ExprIR): boolean {
  let found = false;
  walkExprDeep(expr, (e) => {
    if ((e.kind === "literal" && e.lit === "null") || e.kind === "coalesce") found = true;
  });
  return found;
}

/** `if (!(cond)) errors.rejectValue("field", "code", "message");` — the Spring
 *  `Errors` analog of FluentValidation's `.WithName(...).WithMessage(...)
 *  .WithErrorCode(...)`.  `field` is the property path (no leading slash; the
 *  advice re-prefixes `/`), `code` the wire code (or the unnamed sentinel),
 *  `message` the resolved default text. */
function reject(field: string, code: string, message: string, cond: string, args?: string): string {
  // `rejectValue` names the JAVA property — `AbstractBindingResult` reads the
  // field's actual value off the bound record to build the error, so a wire
  // spelling that has no such accessor throws `NotReadablePropertyException`.
  // The wire spelling is restored one layer out, in the advice's `pointerOf`
  // (M-T6.36).
  const argv = args === undefined ? "" : `new Object[] {${args}}, `;
  return `        if (!(${cond})) errors.rejectValue(${JSON.stringify(jid(field))}, ${JSON.stringify(code)}, ${argv}${JSON.stringify(message)});`;
}

function patternCheck(
  field: string,
  pattern: SingleFieldPattern,
  type: TypeIR | undefined,
  nullable: boolean,
  message: string,
  code: string,
  regexFields: Map<string, string>,
  local: string = jid(field),
  args?: string,
): string[] {
  const moneyLike =
    type?.kind === "primitive" && (type.name === "money" || type.name === "decimal");
  const cmp = (op: string, n: number): string =>
    moneyLike
      ? `${local}.compareTo(new java.math.BigDecimal("${n}")) ${op} 0`
      : `${local} ${op} ${n}`;
  // A NULL field SKIPS its bound rather than failing it (F23). This validator
  // is a Spring `Validator` that Bean Validation runs ALONGSIDE the record's
  // own `@NotNull`, not after it — so with `{"sku": null}` the length check
  // reached `sku.codePoints()` first and threw:
  //
  //     NullPointerException: Cannot invoke "String.codePoints()" because "sku" is null
  //       at CreateOrderValidator.validate(CreateOrderValidator.java:23)
  //
  // → a 500 for a body `@NotNull` was about to reject with a 422. Skipping
  // leaves the absence to the annotation that describes it, which is exactly
  // what .NET's FluentValidation arms already do (`v == null || …`, and its
  // built-in length validators return true for null).
  //
  // Only where the Java type is a REFERENCE — `int == null` would not compile.
  // That question is the DTO record's to answer, not this switch's: the first
  // cut asked it of the PATTERN (`money`/`len-*`/`regex` are nullable, the rest
  // are not), which is true of a create body's unboxed `int qty` and false of
  // an operation body's, where RS-26 boxes every non-optional param. So
  // `qty >= 1` on an `Integer qty` that arrived null unboxed to
  // `Integer.intValue()` and threw — F23's 500 one command shape over (W11/W12
  // on `POST /api/orders/{id}/add_line`). `nullable` is now carried from the
  // record's own boxing decision (`wireComponentNullable`).
  const nullSkip = (cond: string): string => (nullable ? `${local} == null || ${cond}` : cond);
  const fail = (cond: string): string => reject(field, code, message, nullSkip(cond), args);
  const regexName = (source: string): string => {
    let name = regexFields.get(source);
    if (!name) {
      name = `MATCHES_PATTERN_${regexFields.size}`;
      regexFields.set(source, name);
    }
    return name;
  };
  // An UNNAMED rule is a declared field limit: one check per side
  // (`fieldLimitChecks`), each refused under its own `field.<limit>` code with
  // its bound as the `rejectValue` arguments (name, value pairs — the advice's
  // `ruleParams` reads them as the wire `params`).  A named rule keeps its one
  // check under its identity key.
  if (code === fieldCode("rule")) {
    return fieldLimitChecks(pattern).map((check) => {
      const n = check.bound ?? 0;
      const bound = Object.entries(check.params)
        .map(([k, v]) => `${JSON.stringify(k)}, ${v}`)
        .join(", ");
      const limit = (cond: string): string =>
        reject(field, fieldCode(check.reason), message, nullSkip(cond), bound || undefined);
      switch (check.reason) {
        case "min":
          return limit(cmp(">=", n));
        case "greater-than":
          return limit(cmp(">", n));
        case "max":
          return limit(cmp("<=", n));
        case "less-than":
          return limit(cmp("<", n));
        // CODE POINTS, not `String.length()`'s UTF-16 code units — the same
        // count the emitted OpenAPI publishes as `minLength`/`maxLength`
        // (src/generator/_expr/code-point.ts).
        case "min-length":
          return limit(`${javaCodePointLength(local)} >= ${n}`);
        case "max-length":
          return limit(`${javaCodePointLength(local)} <= ${n}`);
        case "length":
          return limit(`${javaCodePointLength(local)} == ${n}`);
        case "pattern":
          return limit(`${regexName(check.regex ?? "")}.matcher(${local}).find()`);
        default: {
          const unknown: never = check.reason;
          return unknown;
        }
      }
    });
  }
  switch (pattern.kind) {
    case "min":
      // Exclusive (`weight > 0.5` on a decimal/money field) → strict `>`; the
      // `cmp` helper routes decimal/money through `BigDecimal.compareTo`.
      return [fail(cmp(pattern.exclusive ? ">" : ">=", pattern.n))];
    case "max":
      return [fail(cmp(pattern.exclusive ? "<" : "<=", pattern.n))];
    case "between":
      return [fail(`${cmp(">=", pattern.lo)} && ${cmp("<=", pattern.hi)}`)];
    // CODE POINTS, not `String.length()`'s UTF-16 code units — the same count
    // the emitted OpenAPI publishes as `minLength`/`maxLength`
    // (src/generator/_expr/code-point.ts).
    case "len-min":
      return [fail(`${javaCodePointLength(local)} >= ${pattern.n}`)];
    case "len-max":
      return [fail(`${javaCodePointLength(local)} <= ${pattern.n}`)];
    case "len-eq":
      return [fail(`${javaCodePointLength(local)} == ${pattern.n}`)];
    case "len-range":
      return [
        fail(
          `${javaCodePointLength(local)} >= ${pattern.lo} && ${javaCodePointLength(local)} <= ${pattern.hi}`,
        ),
      ];
    case "regex":
      return [fail(`${regexName(pattern.pattern)}.matcher(${local}).find()`)];
  }
}
