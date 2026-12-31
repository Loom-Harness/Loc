import { createInputFields } from "../../ir/enrich/wire-projection.js";
import { valueObjectBorne, valueObjectParams } from "../../ir/plan/value-object-params.js";
import type {
  AggregateIR,
  ExprIR,
  InvariantIR,
  OperationIR,
  PayloadIR,
  TypeIR,
  ValueObjectIR,
} from "../../ir/types/loom-ir.js";
import { emitsRestCreate } from "../../ir/util/canonical-lifecycle.js";
import { operationNameOf } from "../../ir/util/declared-request.js";
import {
  type ClassifyContext,
  classifyForWire,
  pickErrorPath,
  type SingleFieldPattern,
  singleFieldShape,
} from "../../ir/util/invariant-classify.js";
import { isMergePatchUpdate, ruleMembers } from "../../ir/util/merge-patch.js";
import { walkExprDeep } from "../../ir/util/walk.js";
import { type FieldLimitCheck, fieldCode, fieldLimitChecks } from "../../ir/util/wire-policy.js";
import { escapeCsharpIdent, plural, upperFirst } from "../../util/naming.js";
import { nullishOperand } from "../_expr/coalesce.js";
import { csCodePointLength } from "../_expr/code-point.js";
import { groupedOperand, groupedOperands } from "../_expr/grouping.js";
import { ruleCode, ruleText } from "../_i18n/rule-text.js";
import { singleFieldMessage } from "../zod-refine.js";
import { csCalendarDateTryParseExact, csInstantTryParse } from "./codec-spelling.js";
import { CS, CS_NAME, sortedCsUsings } from "./cs-symbols.js";
import { ROLE_ROOT } from "./layout.js";
import { collectCsExprUsings } from "./render-expr.js";
import { isNullableWireDefault } from "./wire-default.js";
import { csRuleParams } from "./wire-policy-cs.js";

// ---------------------------------------------------------------------------
// Per-command FluentValidation `AbstractValidator<TCommand>` emission.
//
// Wire-boundary validator on the .NET side.  The Mediator
// pipeline behavior (registered once in Program.cs) resolves
// `IEnumerable<IValidator<TCommand>>` from DI and runs each before
// the matching handler executes.  Failures throw
// `FluentValidation.ValidationException` which the
// `DomainExceptionFilter` arm catches and converts to a 400 envelope
// carrying `{ error, trace_id, failures: [{ field, message }] }`.
//
// Emission mirrors the TS-side `zod-refine.ts` two-phase split:
//
//   1. Recognised single-field shapes — emitted as idiomatic
//      `RuleFor(x => x.<Field>).<Chain>(...)` calls
//      (`.GreaterThanOrEqualTo`, `.MaximumLength`, `.InclusiveBetween`,
//      `.Length(N, N)` for exact length, etc.).
//
//   2. Cross-field / non-recognised shapes — emitted as
//      `RuleFor(x => x).Must(x => <predicate>).WithName("<Field>")
//      .WithMessage("Invariant violated: ...")` so the failure
//      attaches to the most-referenced field, matching the React
//      side's `path` attribution.
//
// The classifier (`src/ir/invariant-classify.ts`) is shared with 21.A,
// so an invariant that translated to a Zod refine on the frontend
// also translates to a FluentValidation rule here — same predicate,
// same coverage decision.
// ---------------------------------------------------------------------------

interface ValidatorEmission {
  /** Rendered file content; null when no rules apply (no file is
   *  emitted in that case). */
  content: string | null;
  /** True when at least one `RuleFor` line was produced.  Drives
   *  the FluentValidation package gate in Program.cs. */
  nonEmpty: boolean;
}

/** Render the validator file for a Create<Agg>Command. */
export function renderCreateValidator(
  agg: AggregateIR,
  ns: string,
  /** The command the validator guards: `Create<Agg>Command` unless an explicit
   *  route's handler carries the create request under another name. */
  commandName = `Create${agg.name}Command`,
): ValidatorEmission {
  return renderValidatorFile({
    ns,
    aggName: agg.name,
    commandName,
    invariants: agg.invariants,
    // Only create-input fields can be validated on the CreateRequest —
    // an invariant over an excluded field (e.g. a `protected` collection)
    // is enforced in the domain layer, not here, so it must not reference
    // an absent request property.
    available: new Set(createInputFields(agg).map((f) => f.name)),
  });
}

/** Render the validator file for an <Op>Command. */
export function renderOperationValidator(
  agg: { name: string; invariants: InvariantIR[] },
  op: OperationIR,
  ns: string,
  /** The command the validator guards: `<Op>Command` unless an explicit route's
   *  handler carries the operation's request under another name. */
  commandName = `${upperFirst(op.name)}Command`,
  /** How the command carries a merge patch's present keys: `PatchedKeys` always
   *  set (the derived command), or null when the caller sends every key
   *  (an explicit command also built by a workflow `send`). */
  mergePatch: MergePatchMode = isMergePatchUpdate(op),
): ValidatorEmission {
  const preconditions: InvariantIR[] = [];
  for (const s of op.statements) {
    if (s.kind === "precondition") {
      // `message` rides along: a named precondition must reach the
      // `.Must(...).WithMessage(text).WithErrorCode(<Ctx>.<Owner>.rule.<name>)` carrier, exactly
      // as it does on Hono (`preconditionsAsInvariants`) and Java. Dropping it
      // here silently downgraded an authored precondition message to the
      // "Invariant violated: <src>" default — and cost it its wire `code`, so a
      // .NET client could not localise a rule every other backend keyed.
      preconditions.push({ expr: s.expr, source: s.source, message: s.message });
    }
  }
  return renderValidatorFile({
    ns,
    aggName: agg.name,
    commandName,
    // Field-level invariants (SYS-1): a mutating op's command validator gets
    // the SAME wire constraints as Create<Agg>Command, plus the op's own
    // preconditions.  `available = op.params` drops invariants over fields the
    // op doesn't take (mirrors the create-input filter), so an invalid update
    // fails FluentValidation (400 ProblemDetails) instead of the domain floor.
    invariants: [...agg.invariants, ...preconditions],
    available: new Set(op.params.map((p) => p.name)),
    mergePatch,
  });
}

/** `false` for a command that is no merge patch, `true` for one whose
 *  `PatchedKeys` is always set, `"optional"` for one whose `PatchedKeys` may be
 *  null (every key present). */
export type MergePatchMode = boolean | "optional";

/** Namespace passed by the two call sites that only ask `ruleLines.length > 0`
 *  and throw the collected `usings` away.  It never reaches emitted source —
 *  `buildFluentRules`' third argument is required so a real emitter cannot
 *  silently drop a `using`, and this names the one case where there is no
 *  namespace to give. */
const RULE_COUNT_ONLY_NS = "<rule-count-only>";

/** Build the FluentValidation `RuleFor(...)` lines (single-field chains +
 *  cross-field `.Must` carriers) for a set of invariants over `available`.
 *  Shared by the command validators (root `x` = the command) AND the
 *  value-object request validators (root `x` = the `<VO>Request`), since a VO
 *  invariant reads its own fields exactly the way an aggregate invariant reads
 *  the command's — `RuleFor(x => x.<Field>)`. */
function buildFluentRules(
  invariants: InvariantIR[],
  available: ReadonlySet<string>,
  /** Project root namespace, for the `usings` half of the return — see
   *  `RULE_COUNT_ONLY_NS` for the callers that have none. */
  ns: string,
  /** A merge-patch update's command (RS-47): each rule runs only when the body
   *  carried every member it reads (`PatchedKeys`); otherwise the domain floor
   *  judges the merged state. */
  mergePatch: MergePatchMode = false,
): { ruleLines: string[]; usings: Set<string> } {
  const ctx: ClassifyContext = { available };
  const ruleLines: string[] = [];
  // Group recognised single-field patterns per field so multiple
  // invariants on the same field share one `RuleFor(x => x.F)` chain.
  const chainsByField = new Map<string, SingleFieldPattern[]>();
  const remaining: InvariantIR[] = [];
  for (const inv of invariants) {
    if (!classifyForWire(inv, ctx)) continue;
    // A named invariant is kept OUT of the native single-field chain (whose
    // `.MinimumLength(N)` etc. carry FluentValidation's default message) so it
    // renders through the `.Must(...).WithMessage(<text>)` carrier below.
    const single = inv.message ? null : singleFieldShape(inv);
    if (single && available.has(single.field)) {
      const list = chainsByField.get(single.field) ?? [];
      list.push(single.pattern);
      chainsByField.set(single.field, list);
    } else {
      remaining.push(inv);
    }
  }
  const carried = (m: string): string =>
    mergePatch === "optional"
      ? `(x.PatchedKeys?.Contains(${JSON.stringify(m)}) ?? true)`
      : `x.PatchedKeys.Contains(${JSON.stringify(m)})`;
  for (const [field, patterns] of chainsByField) {
    let line = `        RuleFor(x => x.${upperFirst(field)})`;
    for (const p of patterns) line += chainSingleFieldFluent(p, field);
    if (mergePatch) line += `.When(x => ${carried(field)})`;
    ruleLines.push(`${line};`);
  }
  // Tracks namespaces this validator's `.Must(x => …)` predicates
  // reach into beyond the SDK's implicit-usings set (e.g.
  // System.Text.RegularExpressions for Regex.IsMatch).  The single-
  // field shapes use FluentValidation's own `.Matches(...)` so no
  // tracking is needed for those — only the `remaining` `.Must`
  // predicates rendered below contribute.
  const usings = new Set<string>();
  for (const inv of remaining) {
    collectCsExprUsings(inv.expr, usings, ns);
    if (inv.guard) collectCsExprUsings(inv.guard, usings, ns);
    dateLocal = 0;
    const predicate = renderFluentPredicate(inv.expr);
    const ruled = inv.guard
      ? `!(${renderFluentPredicate(inv.guard)}) || (${predicate})`
      : predicate;
    const members = mergePatch ? ruleMembers(inv, available) : [];
    const guarded =
      members.length > 0
        ? `${members.map((m) => `!${carried(m)}`).join(" || ")} || (${ruled})`
        : ruled;
    const path = pickErrorPath(inv);
    const message = csStringLiteral(ruleText(inv));
    const nameClause = path ? `\n            .WithName("${upperFirst(path)}")` : "";
    // Every rule carries its catalog key as the wire `code` (`errors[].code`)
    // via FluentValidation's `.WithErrorCode`: a named rule's identity key, else
    // the generic key of an unnamed one.  A named rule also hands the values it
    // read over as `CustomState` (the wire `params`).
    const stateParams = inv.message
      ? csRuleParams(inv, (e) => renderFluentPredicate(e))
      : undefined;
    const stateClause = stateParams ? `\n            .WithState(x => ${stateParams})` : "";
    const codeClause = `\n            .WithErrorCode(${csStringLiteral(ruleCode(inv))})${stateClause}`;
    ruleLines.push(
      `        RuleFor(x => x).Must(x => ${guarded})${nameClause}\n            .WithMessage(${message})${codeClause};`,
    );
  }
  return { ruleLines, usings };
}

function renderValidatorFile(args: {
  ns: string;
  aggName: string;
  commandName: string;
  invariants: InvariantIR[];
  available: ReadonlySet<string>;
  mergePatch?: MergePatchMode;
}): ValidatorEmission {
  const { ns, aggName, commandName, invariants, available } = args;
  const { ruleLines, usings } = buildFluentRules(invariants, available, ns, args.mergePatch);

  if (ruleLines.length === 0) {
    return { content: null, nonEmpty: false };
  }

  const extraUsings = sortedCsUsings(usings).join("\n");
  const content = `// Auto-generated.
using FluentValidation;${extraUsings ? "\n" + extraUsings : ""}
using ${ns}.${ROLE_ROOT.Domain}.Ids;
using ${ns}.${ROLE_ROOT.Domain}.ValueObjects;
using ${ns}.${ROLE_ROOT.Domain}.Enums;

namespace ${ns}.${ROLE_ROOT.Application}.${plural(aggName)}.Commands;

public sealed class ${commandName}Validator : AbstractValidator<${commandName}>
{
    public ${commandName}Validator()
    {
${ruleLines.join("\n")}
    }
}
`;
  return { content, nonEmpty: true };
}

// ---------------------------------------------------------------------------
// Value-object request validators (VO invariant → 422 at the wire).
//
// A command carries DOMAIN value objects (`new Quantity(request.Qty.Value)`),
// constructed in the controller BEFORE the Mediator validation pipeline runs —
// so a command validator can't catch a bad VO field (the domain ctor throws
// first → 400).  Instead we validate the WIRE request DTO (`QuantityRequest`,
// no throwing ctor) up front: each VO-typed request field SetValidator-refs a
// `<VO>RequestValidator`, and the controller runs the request validator before
// mapping, so a malformed VO field is a FluentValidation 422 (errors[]) —
// matching node/python/elixir instead of the domain-floor 400.
// ---------------------------------------------------------------------------

/** True when a value object carries at least one wire-boundary rule (so its
 *  `<VO>RequestValidator` is emitted and SetValidator-referenced). */
export function voHasWireRules(vo: ValueObjectIR): boolean {
  return (
    buildFluentRules(vo.invariants, new Set(vo.fields.map((f) => f.name)), RULE_COUNT_ONLY_NS)
      .ruleLines.length > 0
  );
}

/** The SetValidator directives for a request's VO-typed fields whose VO carries
 *  wire rules — empty when none, which is the signal to emit no request
 *  validator (and inject no controller call). */
function voRequestFields(
  params: { name: string; type: TypeIR; default?: ExprIR }[],
  voByName: ReadonlyMap<string, ValueObjectIR>,
  /** A merge-patch update request: every member is nullable on the request
   *  class (an absent key keeps the stored value), so every VO rule narrows. */
  patch = false,
): { field: string; voClass: string; each: boolean; nullable: boolean }[] {
  const out: { field: string; voClass: string; each: boolean; nullable: boolean }[] = [];
  for (const p of params) {
    const borne = valueObjectBorne(p.type);
    if (!borne) continue;
    const vo = voByName.get(borne.name);
    if (!vo || !voHasWireRules(vo)) continue;
    out.push({
      field: p.name,
      voClass: `${borne.name}RequestValidator`,
      each: borne.each,
      // A VO-typed field carrying a VO default is emitted NULLABLE on the
      // request record (`wire-default.ts`), and `IValidator<T>` is not
      // `IValidator<T?>` — CS8620.  The rule has to narrow and skip.  A
      // declared-OPTIONAL VO field (`label: Label?`) is the same nullable
      // `LabelRequest?` on the record with no default involved at all, and
      // hits the identical CS8620 under `/warnaserror`.  (Only the scalar
      // `RuleFor` arm reads this: `RuleForEach` over a nullable list binds
      // `IEnumerable<T>` and compiles as is.)
      nullable: patch || p.type.kind === "optional" || isNullableWireDefault(p.default),
    });
  }
  return out;
}

/** The create-input + operation params of an aggregate, as `{name, type}`
 *  probes for VO detection.  Mirrors the command/validator param derivation.
 *
 *  The create arm must gate on — and derive from — EXACTLY what emits the
 *  `Create<Agg>Request` RECORD (`cqrs-emit.ts` → `emitRequestDtos`), because a
 *  validator is `AbstractValidator<CreateXRequest>`: name a record the DTO
 *  emitter did not emit and the project stops compiling (CS0246).  This gate
 *  used to read `persistedAs !== "eventLog"`, which is a different question
 *  entirely — an aggregate with no canonical create (the ERP example's
 *  `People.Employee`) is not constructible over HTTP, emits no create record,
 *  and got a validator against it anyway.  Both halves are `emitsRestCreate`
 *  now, and the params follow the same event-sourced create-action override
 *  the record uses, so the rules can only name fields the record declares. */
function requestParamSets(
  agg: AggregateIR,
  payloads: readonly PayloadIR[],
): {
  name: string;
  params: { name: string; type: TypeIR; default?: ExprIR }[];
  patch?: boolean;
}[] {
  const sets: {
    name: string;
    params: { name: string; type: TypeIR; default?: ExprIR }[];
    patch?: boolean;
  }[] = [];
  if (emitsRestCreate(agg)) {
    // Event sourcing (appliers A2.2b): the create record is built from the
    // single `create` action's params, not the field set.
    const esCreate = agg.persistedAs === "eventLog" ? agg.creates?.[0] : undefined;
    sets.push({
      name: `Create${agg.name}Request`,
      params: esCreate
        ? esCreate.params.map((p) => ({ name: p.name, type: p.type }))
        : createInputFields(agg).map((f) => ({
            name: f.name,
            type: f.type,
            default: f.default,
          })),
    });
  }
  for (const op of agg.operations) {
    if (op.visibility !== "public" || op.params.length === 0) continue;
    sets.push({
      name: `${operationNameOf(payloads, agg, op.name)}Request`,
      params: op.params.map((p) => ({ name: p.name, type: p.type })),
      patch: isMergePatchUpdate(op),
    });
  }
  return sets;
}

/** The name of the request validator to run in the controller for a given
 *  request, or null when the request has no VO field carrying wire rules. */
export function requestVoValidatorName(
  requestName: string,
  params: { name: string; type: TypeIR }[],
  vos: readonly ValueObjectIR[],
): string | null {
  const voByName = new Map(vos.map((v) => [v.name, v]));
  return voRequestFields(params, voByName).length > 0 ? `${requestName}Validator` : null;
}

/** Every value-object + request validator class for an aggregate, as one
 *  `<Agg>RequestValidators.cs` file — or null when nothing needs validating. */
export function renderRequestValidators(
  agg: AggregateIR,
  vos: readonly ValueObjectIR[],
  ns: string,
  payloads: readonly PayloadIR[],
): string | null {
  return renderRequestValidatorFile(
    requestParamSets(agg, payloads),
    vos,
    ns,
    `${ns}.${ROLE_ROOT.Application}.${plural(agg.name)}.Requests`,
  );
}

/** The request validators of a context's workflow `create` routes, as one
 *  `Application/Workflows/WorkflowRequestValidators.cs` — a `<Wf>RequestValidator`
 *  per workflow whose params bear a rule-carrying value object
 *  (`valueObjectParams`), plus the `<Vo>RequestValidator`s it SetValidator-refs
 *  over the workflows namespace's own `<Vo>Request` records.  The controller
 *  runs it before mapping, so a breach is the wire 422 at `/<param>/<member>`
 *  an operation param answers.  Null when no workflow needs one. */
export function renderWorkflowRequestValidators(
  workflows: readonly {
    name: string;
    params: { name: string; type: TypeIR; default?: ExprIR }[];
  }[],
  vos: readonly ValueObjectIR[],
  ns: string,
): string | null {
  return renderRequestValidatorFile(
    workflows.map((wf) => ({
      name: `${upperFirst(wf.name)}Request`,
      params: valueObjectParams(wf.params).map(({ param }) => param),
      patch: false,
    })),
    vos,
    ns,
    `${ns}.${ROLE_ROOT.Application}.Workflows`,
  );
}

function renderRequestValidatorFile(
  sets: readonly {
    name: string;
    params: { name: string; type: TypeIR; default?: ExprIR }[];
    patch?: boolean;
  }[],
  vos: readonly ValueObjectIR[],
  ns: string,
  namespace: string,
): string | null {
  const voByName = new Map(vos.map((v) => [v.name, v]));
  const classes: string[] = [];
  // Namespaces the emitted `.Must(…)` predicates reach into beyond the SDK's
  // implicit usings — the same set `renderValidatorFile` collects for the
  // Commands file.  Dropping it here emitted `Regex.IsMatch(...)` under a bare
  // `using FluentValidation;` and the project failed to build with CS0103.
  const fileUsings = new Set<string>();

  // 1) A `<VO>RequestValidator` for every VO (used by these requests) carrying rules.
  const emittedVo = new Set<string>();
  for (const set of sets) {
    for (const f of voRequestFields(set.params, voByName)) {
      const voName = f.voClass.slice(0, -"RequestValidator".length);
      if (emittedVo.has(voName)) continue;
      emittedVo.add(voName);
      const vo = voByName.get(voName);
      if (!vo) continue;
      const { ruleLines, usings } = buildFluentRules(
        vo.invariants,
        new Set(vo.fields.map((x) => x.name)),
        ns,
      );
      for (const u of usings) fileUsings.add(u);
      // An enum-guarded rule renders `Effect.Require` unqualified, and this
      // file's fixed header is only `using FluentValidation;`.
      if (
        vo.invariants.some((inv) => referencesEnumValue(inv.expr) || referencesEnumValue(inv.guard))
      ) {
        fileUsings.add(`${ns}.${ROLE_ROOT.Domain}.Enums`);
      }
      classes.push(
        `public sealed class ${voName}RequestValidator : AbstractValidator<${voName}Request>\n` +
          `{\n    public ${voName}RequestValidator()\n    {\n${ruleLines.join("\n")}\n    }\n}`,
      );
    }
  }

  // 2) A `<Request>Validator` per request that SetValidator-refs its VO fields.
  for (const set of sets) {
    const fields = voRequestFields(set.params, voByName, set.patch);
    if (fields.length === 0) continue;
    const rules = fields.map((f) => {
      const prop = upperFirst(f.field);
      if (f.each) return `        RuleForEach(x => x.${prop}).SetValidator(new ${f.voClass}());`;
      // A nullable VO field narrows (`x.<P>!`) and guards (`.When(… is not
      // null)`): the request omitted it, so the controller's coalesce supplies
      // the declared default — a value the author wrote, not client input, and
      // therefore not the validator's business.
      if (f.nullable) {
        return (
          `        RuleFor(x => x.${prop}!).SetValidator(new ${f.voClass}())` +
          `.When(x => x.${prop} is not null);`
        );
      }
      return `        RuleFor(x => x.${prop}).SetValidator(new ${f.voClass}());`;
    });
    classes.push(
      `public sealed class ${set.name}Validator : AbstractValidator<${set.name}>\n` +
        `{\n    public ${set.name}Validator()\n    {\n${rules.join("\n")}\n    }\n}`,
    );
  }

  if (classes.length === 0) return null;
  const extraUsings = sortedCsUsings(fileUsings).join("\n");
  return `// Auto-generated.
using FluentValidation;${extraUsings ? "\n" + extraUsings : ""}

namespace ${namespace};

${classes.join("\n\n")}
`;
}

// ---------------------------------------------------------------------------
// Single-field pattern → idiomatic FluentValidation chain.
// ---------------------------------------------------------------------------

/** One code-point length rule: the `.Must` predicate.  The message is attached
 *  by `chainSingleFieldFluent` like every other arm's (a bare `.Must` would
 *  otherwise degrade to "The specified condition was not met"). */
function lengthMust(check: string): string {
  return `.Must(v => v == null || ${check})`;
}

/** The FluentValidation rules for a message-less single-field pattern, one per
 *  side of the limit (`fieldLimitChecks`).  Each carries node's synthesized
 *  sentence (`singleFieldMessage` — "Amount must be at least 1", "Code is not
 *  in the expected format") rather than FluentValidation's own
 *  `'Amount' must be greater than or equal to '1'.`: one `errors[].message` per
 *  rule on every backend (D-MESSAGELESS-RULE-WIRE-MESSAGE).  The sentence holds
 *  no `{…}`, so FluentValidation's placeholder formatter leaves it verbatim.
 *  Its catalog code (`field.min`, …) rides `.WithErrorCode` and its bound
 *  `.WithState` — the `errors[].code` / `params` of the 422. */
function chainSingleFieldFluent(p: SingleFieldPattern, field: string): string {
  const message = csStringLiteral(singleFieldMessage(field, p));
  return fieldLimitChecks(p)
    .map((check) => {
      const entries = Object.entries(check.params);
      const state =
        entries.length > 0
          ? `\n            .WithState(_ => new System.Collections.Generic.Dictionary<string, object?> { ${entries
              .map(([k, v]) => `[${csStringLiteral(k)}] = ${csNumber(v)}`)
              .join(", ")} })`
          : "";
      return `${chainLimitCheck(check)}\n            .WithMessage(${message})\n            .WithErrorCode(${csStringLiteral(fieldCode(check.reason))})${state}`;
    })
    .join("");
}

/** A bound as a C# literal: an integer as `int`, a fraction as `decimal`. */
function csNumber(n: number): string {
  return Number.isInteger(n) ? `${n}` : `${n}m`;
}

function chainLimitCheck(check: FieldLimitCheck): string {
  const n = check.bound ?? 0;
  switch (check.reason) {
    // An exclusive bound only arises on a decimal/money field (a strict `>` on
    // a non-integer field), so the property being ruled is a C# `decimal` —
    // suffix the literal with `m` so `.GreaterThan(0.5m)` type-checks (a bare
    // `0.5` is a `double` with no implicit decimal conversion).
    case "min":
      return `.GreaterThanOrEqualTo(${n})`;
    case "greater-than":
      return `.GreaterThan(${n}m)`;
    case "max":
      return `.LessThanOrEqualTo(${n})`;
    case "less-than":
      return `.LessThan(${n}m)`;
    // FluentValidation's `.MinimumLength`/`.MaximumLength`/`.Length` count
    // `string.Length` — UTF-16 code units — while the constraint they came
    // from is defined in CODE POINTS (src/generator/_expr/code-point.ts), and
    // so is the `minLength`/`maxLength` the emitted OpenAPI publishes for the
    // same field.  `.Must` over the code-point count is the exact rendering;
    // `v == null ||` reproduces FluentValidation's own null-skip (its length
    // validators all return true for a null value) and keeps the lambda
    // null-safe on an optional (`string?`) property.
    case "min-length":
      return lengthMust(`${csCodePointLength("v")} >= ${n}`);
    case "max-length":
      return lengthMust(`${csCodePointLength("v")} <= ${n}`);
    case "length":
      return lengthMust(`${csCodePointLength("v")} == ${n}`);
    case "pattern":
      // FluentValidation's `.Matches` accepts a string regex; we pass the
      // literal verbatim (already validated as a valid .NET-compatible regex
      // at parse time).
      return `.Matches(${csStringLiteral(check.regex ?? "")})`;
    default: {
      const unknown: never = check.reason;
      return unknown;
    }
  }
}

// ---------------------------------------------------------------------------
// FluentValidation `Must` predicate body renderer.
//
// Walks ExprIR producing a C# expression that runs against the
// command record's strongly-typed properties via the lambda parameter
// `x`.  Refs to request-body fields (`this-prop`, `this-vo-prop`,
// `param`) all become `x.<PascalCase>` access — the command record
// PascalCases every parameter.  Doesn't reuse `renderCsExpr`
// because that renderer keeps `param` refs as bare names (correct
// for in-domain operation bodies, wrong for command properties).
// ---------------------------------------------------------------------------

function renderFluentPredicate(e: ExprIR): string {
  switch (e.kind) {
    case "literal":
      return renderLit(e.lit, e.value);
    case "ref":
      return renderRef(e);
    case "member":
      return renderMember(e);
    case "method-call":
      return renderMethodCall(e);
    case "paren":
      return `(${renderFluentPredicate(e.inner)})`;
    case "unary":
      return `${e.op}${groupedOperand(e, renderFluentPredicate)}`;
    case "binary": {
      const left = renderFluentPredicate(e.left);
      const right = renderFluentPredicate(e.right);
      const temporal = wireTemporalOrdering(e);
      if (temporal) return wireTemporalCompare(temporal, left, e.op, right);
      const [l, r] = groupedOperands(e, renderFluentPredicate);
      return `${l} ${e.op} ${r}`;
    }
    case "ternary":
      return `${renderFluentPredicate(e.cond)} ? ${renderFluentPredicate(e.then)} : ${renderFluentPredicate(e.otherwise)}`;
    case "coalesce":
      return `${nullishOperand(renderFluentPredicate(e.left))} ?? ${nullishOperand(renderFluentPredicate(e.fallback))}`;
    case "lambda":
      // Lambda body is now optional.  Wire-boundary refines
      // never see block-body lambdas (`classifyForWire` only admits
      // single-expression predicates), so falling back to the
      // unrenderable placeholder is correct.
      if (e.body) return `${e.param} => ${renderFluentPredicate(e.body)}`;
      return `false /* UNRENDERABLE:lambda-block */`;
    case "object":
      return `new { ${e.fields.map((f) => `${upperFirst(f.name)} = ${renderFluentPredicate(f.value)}`).join(", ")} }`;
    case "i18nFormat":
      // Transparent i18n wrapper — render the wrapped predicate operand.
      return renderFluentPredicate(e.inner);
    case "exists":
    case "this":
    case "id":
    case "call":
    case "new":
    case "convert":
    case "duration":
    case "match":
    case "list":
    case "action-ref":
    case "modelText":
    case "authz-filter":
      // `classifyForWire` excludes these — reaching the renderer is a
      // bug upstream.  Emit a syntactically-valid placeholder so a
      // failing build is louder than a silently-wrong rule.  (An
      // `authz-filter` sentinel is a query-filter node, never a
      // wire-boundary invariant.)
      return `false /* UNRENDERABLE:${e.kind} */`;
    default: {
      // Wave 2 packet 2.3 — every `ExprIR` kind is already listed above;
      // this turns that into a compile-time guarantee.
      const _exhaustive: never = e;
      return _exhaustive;
    }
  }
}

type Lit = ExprIR & { kind: "literal" };

const ORDERING_OPS: ReadonlySet<string> = new Set(["<", "<=", ">", ">="]);

/** Locals the current predicate's date parses bind; reset per rule so the
 *  emitted names are stable. */
let dateLocal = 0;

/** Both wire values parsed through their codec (`DateOnly` for a date, a UTC
 *  `DateTime` for an instant — whatever offset or fraction the text carries),
 *  then compared with the native operator.  `TryParse`, not `Parse`: the rule
 *  runs BEFORE the request mapping's parse guard, so a malformed value must
 *  not throw here (a 500) — the rule does not judge it, and the guard answers
 *  the typed 422. */
function wireTemporalCompare(
  kind: "date" | "datetime",
  left: string,
  op: string,
  right: string,
): string {
  const parse = kind === "date" ? csCalendarDateTryParseExact : csInstantTryParse;
  const l = `__d${dateLocal++}`;
  const r = `__d${dateLocal++}`;
  return `(!(${parse(left, l)} & ${parse(right, r)}) || ${l} ${op} ${r})`;
}

/** The temporal kind of an ordering comparison of `date` / `datetime`
 *  operands that reads a value-object field, else undefined.  A VO invariant
 *  is judged on the `<VO>Request` record, whose temporal members are the wire
 *  STRING (parsed only after validation), and C# has no `>` over strings
 *  (CS0019).  A command's temporal members are already `DateOnly` /
 *  `DateTime`, so its comparisons keep the native operator. */
function wireTemporalOrdering(
  e: Extract<ExprIR, { kind: "binary" }>,
): "date" | "datetime" | undefined {
  if (!ORDERING_OPS.has(e.op)) return undefined;
  const temporal = (t: TypeIR | undefined): "date" | "datetime" | undefined => {
    const u = t?.kind === "optional" ? t.inner : t;
    return u?.kind === "primitive" && (u.name === "date" || u.name === "datetime")
      ? u.name
      : undefined;
  };
  const kind = temporal(e.leftType) ?? temporal(e.rightType);
  if (!kind) return undefined;
  const isVoField = (x: ExprIR): boolean => x.kind === "ref" && x.refKind === "this-vo-prop";
  return isVoField(e.left) || isVoField(e.right) ? kind : undefined;
}

function renderLit(lit: Lit["lit"], value: string): string {
  if (lit === "string") return csStringLiteral(value);
  if (lit === "now") return `${CS_NAME.DateTime}.UtcNow`;
  if (lit === "null") return "null";
  if (lit === "decimal") return `${value}m`;
  if (lit === "long") return `${value}L`;
  if (lit === "money") return `${value}m`;
  return value;
}

function renderRef(e: Extract<ExprIR, { kind: "ref" }>): string {
  switch (e.refKind) {
    case "param":
    case "this-prop":
    case "this-vo-prop":
      return `x.${upperFirst(e.name)}`;
    case "let":
    case "lambda":
      return e.name;
    case "enum-value":
      return `${e.enumName}.${escapeCsharpIdent(e.name)}`;
    default:
      return `false /* UNRENDERABLE-REF:${e.refKind} */`;
  }
}

function renderMember(e: Extract<ExprIR, { kind: "member" }>): string {
  const recv = renderFluentPredicate(e.receiver);
  if (e.receiverType.kind === "array" && e.member === "count") {
    return `${recv}.Count`;
  }
  if (
    e.receiverType.kind === "primitive" &&
    e.receiverType.name === "string" &&
    e.member === "length"
  ) {
    // CODE POINTS, not `string.Length`'s UTF-16 code units — see
    // src/generator/_expr/code-point.ts.
    return csCodePointLength(recv);
  }
  return `${recv}.${upperFirst(e.member)}`;
}

function renderMethodCall(e: Extract<ExprIR, { kind: "method-call" }>): string {
  const recv = renderFluentPredicate(e.receiver);
  const args = e.args.map((a) => renderFluentPredicate(a));
  // `string.matches(literal)` — when it falls through to a
  // `.Must(x => ...)` predicate (e.g. inside a cross-field rule),
  // render as the same Regex.IsMatch call the domain layer uses, through
  // `ref` so the file derives its using.
  if (
    e.member === "matches" &&
    e.receiverType.kind === "primitive" &&
    e.receiverType.name === "string" &&
    args.length === 1
  ) {
    return `${CS.Regex}.IsMatch(${recv}, ${args[0]})`;
  }
  if (e.isCollectionOp) {
    switch (e.member) {
      // The `Count` property, not LINQ `Count()` (CA1829) — every collection
      // on a command/request record is a `List<T>`.
      case "count":
        return `(${recv}).Count`;
      case "all":
        return `(${recv}).All(${args[0] ?? "_ => true"})`;
      case "any":
        return `(${recv}).Any(${args[0] ?? "_ => true"})`;
      case "contains":
        return `(${recv}).Contains(${args[0] ?? "default!"})`;
      case "where":
        return `(${recv}).Where(${args[0] ?? "_ => true"}).ToList()`;
      case "first":
        return `(${recv}).First()`;
      case "firstOrNull":
        return `(${recv}).FirstOrDefault()`;
      default:
        return `(${recv}).${upperFirst(e.member)}(${args.join(", ")})`;
    }
  }
  return `${recv}.${upperFirst(e.member)}(${args.join(", ")})`;
}

function csStringLiteral(s: string): string {
  // C# string-literal escape: backslash + double-quote.  Same shape
  // JSON.stringify produces; we go through it for safety.
  return JSON.stringify(s);
}

// ---------------------------------------------------------------------------
// Pipeline behavior + Program.cs registration helpers
// ---------------------------------------------------------------------------

/** True when the aggregate produces at least one wire-translatable
 *  invariant or precondition — drives the FluentValidation +
 *  pipeline-behavior + csproj-package gate in `index.ts` so projects
 *  with no rules don't carry an unused dependency. */
export function hasAnyWireValidator(
  agg: AggregateIR,
  /** The context's value objects — a VO-typed request field carrying its own
   *  invariant now emits a wire request validator (VO→422), which also needs
   *  the FluentValidation package + the DomainExceptionFilter's 422 arm.  So a
   *  VO-only aggregate must count as "has a wire validator" too.  Defaults to
   *  none for callers that predate the VO path (behaviour-preserving). */
  vos: readonly ValueObjectIR[] = [],
  payloads: readonly PayloadIR[] = [],
): boolean {
  // Cheap re-render under a sentinel namespace — `nonEmpty` is a
  // pure function of the IR, so the work is bounded by the actual
  // rule set.
  const fakeNs = "_";
  if (renderCreateValidator(agg, fakeNs).nonEmpty) return true;
  for (const op of agg.operations) {
    if (op.visibility !== "public") continue;
    if (renderOperationValidator(agg, op, fakeNs).nonEmpty) return true;
  }
  return renderRequestValidators(agg, vos, fakeNs, payloads) != null;
}

/** Renders the generic Mediator pipeline behavior class.  One copy
 *  emitted per project under `Application/Common/ValidationBehavior.cs`. */
export function renderValidationBehavior(ns: string): string {
  return `// Auto-generated.
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using FluentValidation;
using Mediator;

namespace ${ns}.${ROLE_ROOT.Application}.Common;

/// <summary>
/// Mediator pipeline behavior that runs every <see cref="IValidator{TRequest}"/>
/// registered in DI before the handler executes.  On any failure the
/// aggregated <see cref="ValidationException"/> bubbles up to
/// <c>DomainExceptionFilter</c>, which converts it to a 400 envelope
/// carrying <c>{ error, trace_id, failures }</c>.
/// </summary>
public sealed class ValidationBehavior<TRequest, TResponse>
    : IPipelineBehavior<TRequest, TResponse>
    where TRequest : notnull, IMessage
{
    private readonly IEnumerable<IValidator<TRequest>> _validators;

    public ValidationBehavior(IEnumerable<IValidator<TRequest>> validators)
    {
        _validators = validators;
    }

    public async ValueTask<TResponse> Handle(
        TRequest message,
        MessageHandlerDelegate<TRequest, TResponse> next,
        CancellationToken cancellationToken)
    {
        if (_validators.Any())
        {
            // A fresh ValidationContext per validator: FluentValidation's
            // context is not thread-safe, and the validators run concurrently
            // via Task.WhenAll — sharing one would be a data race.
            var results = await Task.WhenAll(
                _validators.Select(v => v.ValidateAsync(new ValidationContext<TRequest>(message), cancellationToken)));
            var failures = results
                .SelectMany(r => r.Errors)
                .Where(f => f != null)
                .ToList();
            if (failures.Count > 0) throw new ValidationException(failures);
        }
        return await next(message, cancellationToken);
    }
}
`;
}

/** Does `e` read an enum member (`Effect.Require`) anywhere inside it? */
function referencesEnumValue(e: ExprIR | undefined): boolean {
  let found = false;
  walkExprDeep(e, (x) => {
    if (x.kind === "ref" && x.refKind === "enum-value") found = true;
  });
  return found;
}
