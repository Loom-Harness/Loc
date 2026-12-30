import type {
  BoundedContextIR,
  ExprIR,
  FunctionIR,
  MessageIR,
  PathIR,
  ProvSite,
  StmtIR,
  TypeIR,
} from "../../ir/types/loom-ir.js";
import { runsOperation } from "../../ir/util/operation-calls.js";
import { AUDIT_ENTRY_AGGREGATE } from "../../util/builtin-type-names.js";
import { escapeTsIdent } from "../../util/naming.js";
import { domainFloorCode, nodeRulePointer } from "../_i18n/domain-floor.js";
import { floorRuleText } from "../_i18n/rule-text.js";
import { ref, spellMarkers } from "../_imports/symbol.js";
import { tsNamed } from "../_imports/ts.js";
import { collectLeaves, indentNested, provTempNames, wrapProvCapture } from "../_stmt/leaves.js";
import { type LiveStmtTarget, renderStmtChunksWith, renderStmtsWith } from "../_stmt/target.js";
import { tsBackingSlot } from "../_symbols/plan.js";
import type { ChunkMark } from "../_trace/sourcemap.js";
import { tsLineageValue } from "./codec-spelling.js";
import { authModule, obsModule } from "./layout.js";
import { tsProvSibling } from "./prov-names.js";
import {
  datesOf,
  holdsDates,
  OBSERVED_CALLER,
  ownValueOf,
  renderPartRef,
  renderTsExprWithMarks,
  siblingCall,
  type TsRenderContext,
} from "./render-expr.js";
import { renderModuleExpr } from "./render-module-expr.js";
import { T, TT } from "./ts-symbols.js";
import { tsBare, tsEntry, tsNot } from "./ts-syntax.js";
import { refusalWith, tsRuleParams } from "./wire-policy-ts.js";

// ---------------------------------------------------------------------------
// Statement LEAF TABLE for the Hono / TypeScript backend.  The `StmtIR`
// dispatch and the chunk/join pair live once in `../_stmt/target.ts`; this
// file supplies only the per-kind spelling
// (audit finding C1).
// ---------------------------------------------------------------------------

const INDENT = "    ";

/** The local an observer method collects its appended rows in
 *  (`emit/observe.ts` declares and returns it). */
export const OBSERVER_APPENDED = "__appended";

/** Compile-time `--trace` context — the catalog's `value_computed` /
 *  `precondition_evaluated` lines need the enclosing aggregate + op
 *  names, neither of which are on the per-statement IR.  Threaded
 *  through the renderer rather than re-discovered at every emission
 *  site.  When `emitTrace` is false the renderer behaves byte-identically
 *  to its pre-trace output. */

export interface TraceCtx {
  emitTrace: boolean;
  aggregate: string;
  op: string;
  /** The members whose value a trace line leaves out (`unprintedMembers`). */
  unprinted?: ReadonlySet<string>;
  /** True when rendering a body on an event-sourced (`persistedAs: eventLog`)
   *  aggregate.  An `emit` then both records the event AND folds it into
   *  state via `this._raise(ev)` so the in-memory aggregate stays consistent
   *  for the command's response — the state transition the appliers own.
   *  Off ⇒ `emit` is byte-identical to the legacy notification-event push. */
  eventSourced?: boolean;
  /** True when rendering an aggregate OPERATION body, whose router answers a
   *  named domain-floor refusal with the `errors[]` entry (M-T1.11 (c)): a
   *  named `precondition` then throws its `<Ctx>.<Owner>.rule.<name>` code and pointer
   *  along with the text.  Every other host (functions, domain services,
   *  event-sourced appliers) keeps the text-only throw. */
  domainFloorCodes?: BoundedContextIR;
  /** The local an `emit` lands in, for a body with no aggregate to hold its
   *  events: a read observer's. */
  raised?: string;
  /** The entity whose members the body reads, for what a `precondition` may
   *  echo in its wire `params` (`tsRuleParams`). */
  owner?: Parameters<typeof tsRuleParams>[2];
  /** The aggregate's wire members (`name: value`), when rendering one of its operation
   *  bodies.  A `return this` into the aggregate's own union arm builds that
   *  arm from the aggregate's wire projection: spreading the instance would copy its private
   *  backing fields, not the wire fields the arm's type declares. */
  selfWireMembers?: readonly string[];
  /** The invariant-assert call (`this._assertInvariants()`) a RETURNING aggregate
   *  operation runs before each `return`: the value is computed first, the
   *  invariants asserted over the mutated state, then it is returned — so a
   *  returning operation refuses a state a void one refuses. */
  assertBeforeReturn?: string;
  /** The operation's declared return type, annotating the pre-assert temp so a
   *  tagged union arm keeps its literal `type`. */
  assertReturnType?: string;
  /** The union variants whose return discards the operation's writes (its
   *  `error` variants): no assert runs before one. */
  discardingReturns?: ReadonlySet<string>;
  /** The operation's emits that raise their event in another tenant
   *  (`aggregateCrossOrgEmits`): each is tagged with the tenant it is raised in,
   *  which the save checks and dispatches it in. */
  crossOrg?: ReadonlySet<StmtIR>;
}

const NO_TRACE: TraceCtx = { emitTrace: false, aggregate: "", op: "" };

/** Whether write sites record their lineage: the functions of the entity that
 *  writes, whose reads of the row the inputs list, or `false`. */
export type Lineage = false | readonly FunctionIR[];

/** When `emitProvenance` is true, instrumented write-sites (statements
 *  carrying a `prov` snapshot) build a `ProvLineage` and route it to the
 *  co-located backing field + the `_provTraces` history buffer.  When
 *  `traceCtx.emitTrace` is true (`--trace` switch), additionally inject
 *  `value_computed` after every scalar assign and `precondition_evaluated`
 *  before every precondition's throw. */
export function renderTsStatements(
  stmts: StmtIR[],
  emitProvenance: Lineage = false,
  traceCtx: TraceCtx = NO_TRACE,
  exprCtx?: TsRenderContext,
  /** Under a tenancy, the tenant an appended `AuditEntry` belongs to, as the
   *  observer's host spells it. */
  auditOwner?: string,
): string {
  return renderStmtsWith(stmts, tsStmtTarget(emitProvenance, traceCtx, exprCtx, auditOwner));
}

/** Same rendering as `renderTsStatements`, but one (possibly multi-line)
 *  string per statement instead of the pre-joined whole — exactly the map
 *  `renderTsStatements` joins with `"\n"` today, so `chunks.join("\n")` is
 *  byte-identical to it.  Lets a caller that owns the final file content
 *  (the Hono aggregate emitter) recover each statement's own line span
 *  inside an operation body for `SourceMapRecorder.fragment` — see
 *  `statementSubRegions` below. */
export function renderTsStatementChunks(
  stmts: StmtIR[],
  emitProvenance: Lineage = false,
  traceCtx: TraceCtx = NO_TRACE,
  exprCtx?: TsRenderContext,
): string[] {
  return renderStmtChunksWith(stmts, tsStmtTarget(emitProvenance, traceCtx, exprCtx));
}

// `statementSubRegions` moved to src/generator/_trace/sourcemap.ts once the
// statement-region bracket fanned out beyond Hono — it's origin-generic
// (works for any statement IR carrying `origin?`), so every backend's
// chunk-producing renderer shares the one cursor walk. Re-exported here so
// existing import sites keep working.
export { declarationSubRegion, statementSubRegions } from "../_trace/sourcemap.js";

/** The expression-bearing sub-nodes marked for EVERY StmtIR kind
 *  (span-tracking-emission.md — widened from the
 *  `let`/`assign`/`return`-only narrowing of, which
 *  mirrored the .NET `#line` weave's own scope-6a narrowing).  Each
 *  returned expr is anchored INDEPENDENTLY in `statementExprMarks` below —
 *  a multi-expr kind (`call`'s args, `emit`'s field values) doesn't let one
 *  ambiguous/missing sibling suppress the rest; two siblings that render to
 *  IDENTICAL text still naturally skip each other, since the shared
 *  one-occurrence `indexOf` anchor can't tell them apart (the same honesty
 *  rule the single-expr case already followed). */
function markableExprsOf(s: StmtIR): ExprIR[] {
  switch (s.kind) {
    case "precondition":
    case "requires":
      return [s.expr];
    case "let":
      return [s.expr];
    case "assign":
    case "return":
      return [s.value];
    case "add":
    case "remove":
      return [s.value];
    case "expression":
      return [s.expr];
    case "call":
      return s.args;
    case "emit":
      return s.fields.map((f) => f.value);
    case "append":
      return s.args.map((a) => a.value);
    case "if":
      // The branch CONDITION.  The branch bodies are statements of their own and
      // get their own chunks, so only the condition is markable here.  It was
      // missing while `if` was still refused in an operation body; wave C2 made
      // the shape legal on all five backends and the mark list was not widened
      // with it, so a breakpoint on an `if` condition resolved to nothing.
      return [s.cond];
    case "for-each":
      return [s.iterable];
    case "variant-match":
      // The subject.  The arm bodies are statements of their own, as for `if`.
      return [s.subject];
    default: {
      const _exhaustive: never = s;
      void _exhaustive;
      return [];
    }
  }
}

/** Expression-level marks for ONE already-rendered statement chunk — the
 *  marks-carrying sibling to `renderTsStatementChunks`
 * (span-tracking-emission.md,; widened to every
 *  expression-bearing kind in).  Renders EACH of the
 *  statement's markable expressions (`markableExprsOf` above) a SECOND time
 *  through `renderTsExprWithMarks` (the level-wise mark composer,
 *  `src/generator/_expr/target.ts`), then locates that rendered text inside
 *  the ALREADY-rendered `chunk` via the same one-occurrence anchor
 *  discipline `SourceMapRecorder.fragment` uses: absent or ambiguous ⇒ an
 *  honest skip for THAT expr (no marks from it), not a guess — the same
 *  fragment() honesty every other source-map region in this codebase
 *  already follows (e.g. a provenance/trace-wrapped chunk that repeats the
 *  RHS text in its `__prov_N` snapshot array skips here for exactly that
 *  reason; a traced precondition's `if` line is exactly the
 *  same shape — anchor there or skip, never guess). Each expr anchors
 *  independently of its siblings — one ambiguous/absent expr doesn't
 *  suppress marks from the rest of the list; the results are simply
 *  concatenated. ONLY meant to be called from the aggregate op-body loop
 *  when a `SourceMapRecorder` is actually threaded in — a flag-off run
 *  never calls this and pays zero extra allocation.  `chunk` is spelled
 *  (`spellMarkers`): the marks are columns of the emitted text. */
export function statementExprMarks(s: StmtIR, chunk: string): ChunkMark[] {
  const exprs = markableExprsOf(s);
  const out: ChunkMark[] = [];
  for (const expr of exprs) {
    const { text: marked, marks } = renderTsExprWithMarks(expr);
    const text = spellMarkers(marked);
    const at = (offset: number): number => spellMarkers(marked.slice(0, offset)).length;
    if (text.length === 0 || marks.length === 0) continue;
    const first = chunk.indexOf(text);
    if (first === -1 || chunk.indexOf(text, first + 1) !== -1) continue;
    for (const m of marks) {
      out.push({ start: first + at(m.start), end: first + at(m.end), origin: m.origin });
    }
  }
  return out;
}

/** The Hono leaf table.  Built per call so the arms close over the
 *  provenance switch and the `--trace` context instead of threading them
 *  through the shared spine. */
/** `exprCtx` is the expression context every statement's expressions render
 *  under — absent everywhere except a body whose bare names resolve through a
 *  scope of its own (a domain-service operation's sibling calls). */
function tsStmtTarget(
  emitProvenance: Lineage,
  traceCtx: TraceCtx,
  exprCtx?: TsRenderContext,
  auditOwner?: string,
): LiveStmtTarget {
  const rx = (e: ExprIR): string => renderModuleExpr(e, exprCtx);
  // A write into a contained part: the part takes its new member whole.
  const partWrite = (
    into: NonNullable<PathIR["into"]>,
    value: (held: string) => string,
  ): string => {
    const part = renderPartRef(into.ref, exprCtx);
    return `${part}[assign$]({ ${into.member}: ${value(`${part}.${into.member}`)} });`;
  };
  const intoPart = (target: PathIR, value: (held: string) => string): string | undefined =>
    target.into && `${INDENT}${partWrite(target.into, value)}`;
  // What an operation the value runs puts in the place of the target is there when the write
  // is made, so such a value is evaluated first.
  const written = (
    value: ExprIR,
    text: string,
    write: (text: string) => string | undefined,
  ): string | undefined => {
    const line = write(text);
    return line !== undefined && runsOperation(value)
      ? withValue(text, "__value", (v) => [write(v)!.trimStart()])
      : line;
  };
  return {
    backendName: "TS",
    // PRESERVED INCONSISTENCY (audit C1): node numbers statement temps by
    // POSITION in the body, python numbers them per-kind.  Normalising the two
    // moves generated bytes, so it stays a separate, deliberately-gated change.
    indexing: "positional",

    precondition: (s) => precondition(s.expr, s.source, s.message, traceCtx, rx),

    requires: (s) =>
      // Authorization gate — surfaces as 403 via the route-level
      // ForbiddenError catch in the per-aggregate routes file.
      `${INDENT}if (${tsNot(rx(s.expr))}) throw new ${T.ForbiddenError}(${JSON.stringify(`Forbidden: ${s.source}`)});`,

    let: (s) =>
      // `let`-names may collide with a JS reserved word; escape consistently
      // with the matching `refKind: "let"` use sites (`let new` → `new_`).
      `${INDENT}const ${escapeTsIdent(s.name)} = ${rx(s.expr)};`,

    assign: (s, ix) => {
      const value = tsBare(ownValueOf(rx(s.value), s.value, s.targetType));
      const base =
        written(s.value, value, (v) => intoPart(s.target, () => v)) ??
        `${INDENT}${renderPath(s.target)} = ${value};`;
      // NOTE the wrap ORDER: node puts `value_computed` OUTSIDE the provenance
      // capture; .NET / java / python put it inside.  Preserved verbatim — see
      // `withValueComputed`.
      const wrapped = withTrace(
        base,
        s.prov,
        s.target,
        s.value,
        emitProvenance,
        ix.prov,
        s.targetType,
      );
      return withValueComputed(wrapped, s.target, traceCtx);
    },

    add: (s, ix) => {
      const item = holdsDates(s.elementType)
        ? ownValueOf(rx(s.value), s.value, s.elementType)
        : rx(s.value);
      const into = written(s.value, item, (v) =>
        intoPart(s.target, (held) => `[...${held}, ${v}]`),
      );
      if (into) return into;
      const path = renderPath(s.target);
      // An `X id[]` is a set (its join table is keyed by the pair): appending a
      // member already held changes nothing, in memory as in the store.  Only the
      // aggregate holds one (`loom.collection-field-unpersisted`).
      const base =
        s.collection && s.elementType.kind === "id"
          ? withValue(rx(s.value), "__add", (added) => [
              `if (!${path}.includes(${added})) ${path}.push(${added});`,
            ])
          : written(s.value, item, (v) => `${INDENT}${path}.push(${v});`)!;
      return withTrace(base, s.prov, s.target, s.value, emitProvenance, ix.prov);
    },

    remove: (s, ix) => {
      const value = rx(s.value);
      const { into } = s.target;
      if (into) {
        return withValue(value, "__rm", (removed) => [
          partWrite(
            into,
            (held) =>
              `${held}.filter((e) => ${tsNot(removeElementEquals(s.elementType, removed))})`,
          ),
        ]);
      }
      const path = renderPath(s.target);
      // `xs -= v` removes every element equal to `v`, in place.
      const differs = (removed: string): string =>
        tsNot(s.collection ? removeElementEquals(s.elementType, removed) : `e === ${removed}`);
      const base = withValue(
        value,
        "__rm",
        (removed) => [
          `const __kept = ${path}.filter((e) => ${differs(removed)});`,
          `${path}.splice(0, ${path}.length, ...__kept);`,
        ],
        true,
      );
      return withTrace(base, s.prov, s.target, s.value, emitProvenance, ix.prov);
    },

    emit: (s) => {
      // The event is stored, and a date the caller sent stays the caller's to change.
      const field = (value: ExprIR): string => {
        const dates = datesOf(value);
        return dates ? ownValueOf(rx(value), value, dates) : rx(value);
      };
      const fields = s.fields.map((f) => tsEntry(f.name, field(f.value))).join(", ");
      const ev = `{ type: ${JSON.stringify(s.eventName)}, ${fields} }`;
      // Event-sourced: `_raise` records the event and folds it at once (the applier is
      // the only place state changes).
      if (traceCtx.eventSourced) {
        return `${INDENT}this._raise(${ev});`;
      }
      // Raised inside the operation's `with currentTenant = …`:
      // the event carries the tenant it is raised in and the tenant it is sent from.
      if (s.inOrg && traceCtx.crossOrg?.has(s)) {
        const raise = ref(tsNamed(authModule("middleware"), "raiseInOrg"));
        return `${INDENT}this._events.push(${raise}<${TT.Events}.DomainEvent>(${rx(s.inOrg)}, ${ev}));`;
      }
      return `${INDENT}${traceCtx.raised ?? "this._events"}.push(${ev});`;
    },

    call: (s) => {
      const args = s.args.map((a) => rx(a)).join(", ");
      return s.target === "private-operation"
        ? `${INDENT}this.${siblingCall(s.name, args, s.called)};`
        : `${INDENT}this.${camelize(s.name)}(${args});`;
    },

    expression: (s) => `${INDENT}${rx(s.expr)};`,

    // A row an `observe` body appends, as plain data: the store it is handed back to
    // creates it through the target's gated function, on the observed transaction.
    append: (s) => {
      const input = s.args.map((a) => `${a.name}: ${rx(a.value)}`).join(", ");
      // An `AuditEntry` also takes what the body does not name (`auditContext`);
      // a value the observer passes itself wins.
      const audit = s.aggName === AUDIT_ENTRY_AGGREGATE;
      const frame = audit
        ? `...${ref(tsNamed(obsModule("command"), "auditContext"))}(${OBSERVED_CALLER}), `
        : "";
      const held = audit && auditOwner !== undefined ? `, tenant: ${auditOwner}` : "";
      return `${INDENT}${OBSERVER_APPENDED}.push({ into: ${JSON.stringify(s.aggName)}, input: { ${frame}${input} }${held} });`;
    },

    // `if (<cond>) { … } else { … }` — the branch bodies arrive rendered at
    // this table's own INDENT, so they shift one level here.  An empty branch
    // still emits its braces (`if (c) {\n}`), which is valid TS and keeps the
    // statement's line span honest for the sourcemap.
    if: (s, _ix, thenSrc, elseSrc) => {
      const head = `${INDENT}if (${rx(s.cond)}) {\n${indentNested(thenSrc, "  ")}\n${INDENT}}`;
      if (elseSrc === undefined) return head;
      return `${head} else {\n${indentNested(elseSrc, "  ")}\n${INDENT}}`;
    },

    forEach: (s, _ix, body) =>
      [
        `${INDENT}for (const ${escapeTsIdent(s.var)} of ${rx(s.iterable)}) {`,
        ...(body ? [indentNested(body, "  ")] : []),
        `${INDENT}}`,
      ].join("\n"),

    // `switch (<subject>.type) { case "<Tag>": { const b = <subject>; … break; } … }`
    // — the union's `type` discriminator narrows the subject in each case, so
    // the binding is typed at its variant.  A scalar variant binds its
    // carrier's `value`.  Each arm is its own block, so two arms may bind the
    // same name.
    variantMatch: (s, _ix, m) => {
      const subject = rx(s.subject);
      const caseBlock = (head: string, binding: string | undefined, body: string) =>
        [
          `${INDENT}  ${head} {`,
          ...(binding ? [`${INDENT}    ${binding}`] : []),
          ...(body ? [indentNested(body, "    ")] : []),
          `${INDENT}    break;`,
          `${INDENT}  }`,
        ].join("\n");
      const cases = m.arms.map((a) =>
        caseBlock(
          `case ${JSON.stringify(a.tag)}:`,
          a.binding
            ? `const ${a.binding} = ${a.scalar ? `${subject}.value` : subject};`
            : undefined,
          a.body,
        ),
      );
      if (m.else !== undefined) cases.push(caseBlock("default:", undefined, m.else));
      return [`${INDENT}switch (${subject}.type) {`, ...cases, `${INDENT}}`].join("\n");
    },

    // `if (<subject> != null) { … } else { … }` — a `T?` holds its value or
    // nothing; the loose test treats an absent (`undefined`) optional input the
    // same as `null`.  The arm bindings read the subject itself.
    presenceMatch: (s, _ix, present, absent) => {
      const subject = rx(s.subject);
      const presentSrc = present ? `\n${indentNested(present, "  ")}` : "";
      const head = `${INDENT}if (${subject} != null) {${presentSrc}\n${INDENT}}`;
      if (absent === undefined) return head;
      return `${head} else {\n${indentNested(absent, "  ")}\n${INDENT}}`;
    },

    return: (s) => {
      // Tag the returned value with its union variant on the wire (producer):
      // a record variant flattens its fields beside `type`, a scalar wraps a
      // `value`, `none` is the bare unit.  An untagged return (no union) prints
      // the value verbatim.
      // A function's caller may hold what it returns, so a list of the row's is copied.
      // So is a date, whatever it was read through.
      const dated = datesOf(s.value);
      const own =
        dated ??
        (s.value.kind === "ref" && s.value.refKind === "this-prop" ? s.value.type : undefined);
      const v = own ? ownValueOf(rx(s.value), s.value, own) : rx(s.value);
      const ret = (value: string): string =>
        traceCtx.assertBeforeReturn &&
        !(s.variantTag && traceCtx.discardingReturns?.has(s.variantTag))
          ? block([
              `const __ret: ${traceCtx.assertReturnType ?? "unknown"} = ${value};`,
              `${traceCtx.assertBeforeReturn};`,
              "return __ret;",
            ])
          : `${INDENT}return ${value};`;
      if (!s.variantTag) return ret(v);
      const tag = JSON.stringify(s.variantTag);
      const self = s.value.kind === "this" ? traceCtx.selfWireMembers : undefined;
      const tagged =
        s.variantShape === "none"
          ? `{ type: ${tag} }`
          : s.variantShape === "scalar"
            ? `{ type: ${tag}, value: ${v} }`
            : self
              ? `{ type: ${tag}, ${self.join(", ")} }`
              : // A `match` binding is the union member itself and already carries
                // `type`, which TypeScript refuses before a spread (TS2783).
                s.value.kind === "ref" && s.value.refKind === "match-binding"
                ? `{ ...(${v}), type: ${tag} }`
                : `{ type: ${tag}, ...(${v}) }`;
      return ret(tagged);
    },
  };
}

/** How `<coll> -= v` decides that an element MATCHES: a VALUE comparison,
 *  keyed off the element type.
 *
 *  `===` is REFERENCE identity on every boxed element, so the plain form
 *  silently removed NOTHING and still returned 2xx:
 *
 *   - `money` — decimal.js `Decimal` instances (audit A14, fixed first).
 *   - `datetime` — the wire value is a freshly-parsed `Date` and the stored
 *     elements are hydrated `Date`s, so `dates -= d` never matched (audit A7).
 *     `.NET`'s `List<DateTime>.Remove` uses value equality, so this was a
 *     cross-backend behavioural divergence as well as a no-op.
 *   - `valueobject` — the emitted VO class carries `equals()` precisely
 *     because reference identity is wrong for it (`emit/value-objects.ts`).
 *   - `json` — an open shape; structural comparison, matching the VO
 *     emitter's own `json` field arm.
 *
 *  Everything else (`int`/`string`/`guid`/`bool`, branded ids, enum literals,
 *  and entity PARTS — whose class emits no `equals`, and whose removal is
 *  genuinely identity-scoped) keeps `===`, byte-identical to before. */
function removeElementEquals(elementType: TypeIR, v: string): string {
  if (elementType.kind === "primitive") {
    if (elementType.name === "money") return `e.eq(${v})`;
    if (elementType.name === "datetime") return `e.getTime() === ${v}.getTime()`;
    if (elementType.name === "json") return `JSON.stringify(e) === JSON.stringify(${v})`;
  }
  if (elementType.kind === "valueobject") return `e.equals(${v})`;
  return `e === ${v}`;
}

/** Statements in a scope of their own. */
const block = (lines: readonly string[]): string =>
  [`${INDENT}{`, ...lines.map((l) => `${INDENT}  ${l}`), `${INDENT}}`].join("\n");

/** Statements that read `value` several times: by its name where it is one, else bound
 *  first.  `scoped`: they declare a name themselves. */
function withValue(
  value: string,
  binding: string,
  statements: (value: string) => string[],
  scoped = false,
): string {
  // `e` is the element of the filter around it.
  const named = value !== "e" && /^[A-Za-z_$][\w$]*$/.test(value);
  const lines = statements(named ? value : binding);
  if (named && !scoped) return lines.map((l) => `${INDENT}${l}`).join("\n");
  return block(named ? lines : [`const ${binding} = ${value};`, ...lines]);
}

/** A rule that logs its result, passed or failed, before it throws.  The check
 *  stands in the `if` itself: TypeScript narrows what the rule tested
 *  (`bill != null`) for the lines after it, as in the untraced output, and does
 *  not through a local that holds the result. */
export function tracedRule(
  indent: string,
  check: string,
  trace: (passed: boolean) => string,
  thrown: string,
): string {
  return [
    `${indent}if (${tsNot(check)}) {`,
    `${indent}  ${trace(false)}`,
    `${indent}  ${thrown};`,
    `${indent}}`,
    `${indent}${trace(true)}`,
  ].join("\n");
}

/** Render a precondition — plain throw when trace is off; under `--trace` the
 *  result is logged too ({@link tracedRule}). */
function precondition(
  expr: ExprIR,
  source: string,
  message: MessageIR | undefined,
  traceCtx: TraceCtx,
  rx: (e: ExprIR) => string,
): string {
  // The rule's floor text (`floorRuleText`) is the domain-floor detail — never its
  // source expression.
  const detail = floorRuleText({ expr, source, message });
  // A NAMED precondition in an aggregate operation carries its wire code and
  // pointer THROUGH the throw, so the router's domain-floor answer
  // can add the `errors[]` entry the wire rung would have carried.
  const code = traceCtx.domainFloorCodes ? domainFloorCode(message) : undefined;
  const params = code
    ? tsRuleParams({ expr }, rx, traceCtx.owner, traceCtx.domainFloorCodes!)
    : undefined;
  const thrown = code
    ? `throw ${refusalWith(params, (given) => `new ${T.DomainError}(${JSON.stringify(detail)}, "precondition", ${JSON.stringify(code)}, ${JSON.stringify(nodeRulePointer({ expr }))}${given})`)}`
    : `throw new ${T.DomainError}(${JSON.stringify(detail)}, "precondition")`;
  if (!traceCtx.emitTrace) {
    return `${INDENT}if (${tsNot(rx(expr))}) ${thrown};`;
  }
  return tracedRule(
    INDENT,
    rx(expr),
    (passed) =>
      `${T.requestLog}().trace({ event: "precondition_evaluated", aggregate: "${traceCtx.aggregate}", op: "${traceCtx.op}", expr: ${JSON.stringify(source)}, passed: ${passed} });`,
    thrown,
  );
}

/** When `--trace` is on, append a `value_computed` trace line after a
 *  scalar assign so the post-write value is observable.  Skipped for
 *  paths into containments (length > 1) — those are write-through paths
 *  to a sub-object, not a top-level field of the aggregate. */
function withValueComputed(base: string, target: PathIR, traceCtx: TraceCtx): string {
  if (!traceCtx.emitTrace) return base;
  if (target.segments.length !== 1) return base;
  const field = target.segments[0];
  const value = traceCtx.unprinted?.has(field!) ? '"<redacted>"' : renderPath(target);
  return [
    base,
    `${INDENT}${T.requestLog}().trace({ event: "value_computed", aggregate: "${traceCtx.aggregate}", field: "${field}", value: ${value} });`,
  ].join("\n");
}

/** Wrap a provenanced write with trace capture: snapshot the leaf inputs
 *  *before* the mutation (so self-referential writes like `x := x + n`
 *  record the pre-write value), perform the write, then build the lineage
 *  (rule snapshot + leaf inputs + post-write computed value) and route it
 *  to both sinks — the co-located `_<field>Provenance` backing field
 *  (current lineage, persisted on the row) and the per-instance
 *  `_provTraces` buffer (drained into the history table by the route
 *  handler inside the save transaction).
 *
 *  PRESERVED INCONSISTENCY (audit C1): node (and python) honour the
 *  `emitProvenance` switch and capture at ANY path depth; .NET and java ignore
 *  the switch (gating on `prov` presence alone) and skip write-throughs into a
 *  containment.  Kept verbatim — reconciling them is a behaviour change on some
 *  backend, not a refactor. */
function withTrace(
  base: string,
  prov: ProvSite | undefined,
  target: PathIR,
  value: ExprIR,
  emitProvenance: Lineage,
  index: number,
  targetType?: TypeIR,
): string {
  if (!emitProvenance || !prov) return base;
  const targetLit = JSON.stringify(prov.target);
  const inputs = collectLeaves(value, renderLineageInput, [], (name) =>
    emitProvenance.find((f) => f.name === name),
  )
    .map((l) => `{ path: ${JSON.stringify(l.path)}, value: ${l.value} }`)
    .join(", ");
  const { tmp, lin } = provTempNames(index);
  // A collection target (`add` / `remove`) records the collection as it is.
  const computed = tsLineageValue(renderPath(target), targetType);
  const field = prov.target.field;
  return wrapProvCapture(base, {
    // A rule that reads no leaf (`n := 0`) snapshots an empty list, which
    // `noImplicitAny` refuses to type from the literal alone.
    snapshot: `${INDENT}const ${tmp}${inputs === "" ? `: ${TT.ProvLineage}["inputs"]` : ""} = [${inputs}];`,
    lineage: `${INDENT}const ${lin}: ${TT.ProvLineage} = { snapshotId: ${JSON.stringify(prov.snapshotId)}, target: ${targetLit}, inputs: ${tmp}, computedValue: ${computed} };`,
    colocated: `${INDENT}this.${tsBackingSlot(tsProvSibling(field))} = ${lin};`,
    sink: `${INDENT}this._provTraces.push(${lin});`,
  });
}

/** An input as the record reads it.  It is read before the write, outside any
 *  null guard the rule puts around it, so a path through an absent value is
 *  null.  A member's type does not say whether its field is optional, so every
 *  value object or part the path goes through is guarded.  The guard stands
 *  around the recorded form: a money or a list converts the value it read. */
function renderLineageInput(e: ExprIR): string {
  const absent: string[] = [];
  const through = (x: ExprIR): void => {
    if (x.kind !== "member") return;
    through(x.receiver);
    const r = x.receiver;
    const type = r.kind === "ref" ? r.type : r.kind === "member" ? r.memberType : undefined;
    const held = type?.kind === "optional" ? type.inner : type;
    if (held?.kind === "valueobject" || held?.kind === "entity") {
      absent.push(`${renderModuleExpr(r)} == null`);
    }
  };
  through(e);
  const type = e.kind === "ref" ? e.type : e.kind === "member" ? e.memberType : undefined;
  const read = tsLineageValue(renderModuleExpr(e), type);
  return absent.length === 0 ? read : `(${absent.join(" || ")} ? null : ${read})`;
}

function renderPath(p: PathIR): string {
  if (p.segments.length === 0) return "this";
  const [head, ...tail] = p.segments;
  return `this.${tsBackingSlot(head)}${tail.map((t) => `.${t}`).join("")}`;
}

function camelize(name: string): string {
  return name[0]!.toLowerCase() + name.slice(1);
}
