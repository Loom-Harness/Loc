// Component-prop TypeScript typing, shared by the JS-embedding frontends.
//
// A `component Badge(label: string, level: int)` emits a typed props interface
// on every JS frontend (React `interface BadgeProps`, Vue `defineProps<{…}>`,
// Svelte `$props()`), and all three emit the SAME language — so the Loom-type →
// TS-type mapping belongs in one place, exactly like the intrinsic snippet
// table in `_expr/js-intrinsics.ts`.
//
// It was not in one place, and the copies had drifted badly:
//
//   vue     `componentPropTsType`   complete — recursive, primitives/entity/
//                                   id/enum/array/optional
//   svelte  `typeRefAsTsString`     partial  — top-level primitives only
//   react   `typeRefAsTsString`     A STUB   — `void p; return "string"`
//
// So on React every non-entity, non-slot param was typed `string`, whatever it
// was declared as.  `component Badge(level: int)` produced `level: string`,
// which makes `level > 2` a TS2365 and `<Badge level={count} />` a TS2322 —
// but no example in the repo passed a non-string param to a component, so the
// per-frontend build gates never compiled the combination.
//
// This is Vue's implementation, moved verbatim (its output is byte-identical)
// and adopted by the other two.

import { diagMessage } from "../../diagnostics/messages.js";
import type { FrontendContract } from "../../ir/contract/frontend-contract.js";
import type { BoundedContextIR, ParamIR, TypeIR, ValueObjectIR } from "../../ir/types/loom-ir.js";
import { FROZEN_FILE_REF_TS } from "../../util/file-ref.js";
import { lowerFirst } from "../../util/naming.js";
import { clientTypeTs } from "./client-type.js";

/** The TS spelling of the `File` primitive's wire shape.
 *
 *  Not an import and not a named type: `File` rides the wire as a fixed
 *  four-field object, spelled INLINE by `api-module.ts`'s `REQUEST_PRIMITIVE` /
 *  `RESPONSE_PRIMITIVE` (`z.object({ url, key, contentType, size })`) — there is
 *  no emitted `FileRef` alias anywhere to import.  Spelling it structurally here
 *  keeps the prop assignable from any `<Agg>Response["<field>"]` without minting
 *  a name the rest of the frontend does not use.  The global DOM `File` is a
 *  different type entirely and must NOT be what a `component Doc(f: File)`
 *  binds — that mistake is exactly what `unknown` used to hide on Angular. */
export const FILE_REF_TS = FROZEN_FILE_REF_TS;

/** The aggregates a prop may name: an aggregate-typed prop is its wire DTO. */
export interface AggregateNames {
  has(name: string): boolean;
}

/** How a surface names what a prop's type imports: a record's wire type and
 *  decimal.js's class. */
export interface PropNames {
  record(name: string): string;
  money(): string;
}

/** The names of a frontend whose shell writes the import lines: spelled bare and
 *  recorded into `dtoImports`. */
const recordedNames = (dtoImports: Map<string, string>): PropNames => ({
  record: (name) => {
    dtoImports.set(`${name}Response`, `../api/${lowerFirst(name)}`);
    return `${name}Response`;
  },
  // `money` is the ONE primitive whose wire form and its in-memory form
  // differ: a decimal STRING on the wire, re-parsed by `moneySchema` into a
  // decimal.js `Decimal`.  A prop carries the parsed value, so the file needs
  // decimal.js in scope — requested through the SAME channel the shells use
  // for a money `state {}` field, so the two cannot both bind the name.
  money: () => {
    dtoImports.set(MONEY_IMPORT_SENTINEL, MONEY_IMPORT_SENTINEL);
    return "Decimal";
  },
});

/** A value object a prop spells structurally: its fields. */
export interface PropValueObject {
  readonly name: string;
  readonly fields: readonly { readonly name: string; readonly type: TypeIR }[];
}

/** Index every declared value object by name, across every bounded context the
 *  caller carries.
 *
 *  A `component Ship(at: Address)` prop needs `Address`'s FIELDS, and the
 *  frontends carry contexts keyed per aggregate (`bcByAggregate`), so the same
 *  context appears under several keys — dedupe is by name, first match wins,
 *  the same rule `walker-core.ts`'s `declaredValueObject` already applies. */
export function valueObjectIndex(
  bcByAggregate: ReadonlyMap<string, BoundedContextIR>,
): Map<string, ValueObjectIR> {
  const out = new Map<string, ValueObjectIR>();
  for (const bc of bcByAggregate.values()) {
    for (const vo of bc.valueObjects ?? []) if (!out.has(vo.name)) out.set(vo.name, vo);
  }
  return out;
}

/** {@link valueObjectIndex} read off the Frontend Contract: the value objects
 *  of each of `contextNames` that serves an aggregate, in context order, then the ones no
 *  context owns (declared at the root, or built in), the first declaration of a name
 *  winning. */
export function valueObjectIndexOfContract(
  contract: FrontendContract,
  contextNames: readonly string[],
): Map<string, PropValueObject> {
  const withAggregates = new Set(contract.wire.aggregates.map((a) => a.context));
  const out = new Map<string, PropValueObject>();
  for (const ctx of contextNames) {
    if (!withAggregates.has(ctx)) continue;
    for (const vo of contract.wire.valueObjects) {
      if (vo.context === ctx && !out.has(vo.name)) out.set(vo.name, vo);
    }
  }
  for (const vo of contract.wire.valueObjects) {
    if (vo.context === undefined && !out.has(vo.name)) out.set(vo.name, vo);
  }
  return out;
}

/** INTERNAL FLOOR for a prop type with no TS spelling.
 *
 *  Throwing (rather than emitting `any`) is the right call and always was — but
 *  it used to be the ONLY thing standing between the author and a raw stack
 *  trace, on `.ddd` that `ddd parse` reported clean: `component Price(amount:
 *  money)` and `component Ship(at: Address)` both reached it.  Phase ⑦ now
 *  refuses the declaration with `loom.frontend-prop-type-unsupported`
 *  (`ui-framework-checks.ts`), so this is defence-in-depth for an unvalidated
 *  model — and it names the gate that should have fired.  The two must stay in
 *  step; `test/ir/frontend-prop-type-support.test.ts` pins them against each
 *  other. */
function propTypeFloor(what: string): Error {
  return new Error(diagMessage("loom.frontend-prop-type-unsupported#emit-invariant", { what }));
}

/**
 * Map a Loom type to its component-prop TS spelling — the wire DTO for an
 * aggregate param (named by `names`: a reference, or a map the caller writes
 * its `import type` lines from), primitives / ids / enums to their TS equivalents.
 * The spellings are `client-type.ts`'s, shared with extern signatures.
 *
 * Throws on a type with no meaningful prop spelling rather than silently
 * emitting `string` — a prop the frontend cannot type is a generation-time
 * error, not something to paper over (the failure mode this module exists to
 * end).
 */
export function componentPropTsType(
  t: TypeIR,
  aggregatesByName: AggregateNames,
  names: PropNames | Map<string, string>,
  /** Declared value objects by name — see {@link valueObjectIndex}.  Optional
   *  so a caller with no VO in reach (a route-param list) need not build one;
   *  an absent entry is an emit-time floor, not a silent `unknown`. */
  valueObjects: ReadonlyMap<string, PropValueObject> = new Map(),
  /** See `ClientTypeContext.absent`. */
  absent?: string,
): string {
  const spelled = names instanceof Map ? recordedNames(names) : names;
  return clientTypeTs(t, {
    entity: (name) => (aggregatesByName.has(name) ? spelled.record(name) : "unknown"),
    money: () => spelled.money(),
    fields: (name) => valueObjects.get(name)?.fields,
    floor: propTypeFloor,
    file: FILE_REF_TS,
    ...(absent === undefined ? {} : { absent }),
  });
}

/** Key a prop-type walk writes into `dtoImports` when it spelled a `Decimal`.
 *
 *  Not a real import line: decimal.js is bound by a DEFAULT import
 *  (`import Decimal from "decimal.js"`), which every shell already emits for a
 *  money `state {}` field, so adding a second `import type { Decimal }` here
 *  would bind the same name twice (TS2300).  The shells read this sentinel off
 *  the map instead and fold it into the one line they already own; the
 *  `dtoImports` serializers skip it.  See {@link takeMoneyPropImport}. */
export const MONEY_IMPORT_SENTINEL = "\u0000decimal";

/** Drain the money sentinel from a prop-type walk's import sink: true when some
 *  prop typed as `Decimal`, and the entry removed so the caller's
 *  `import type { … }` serialization never sees it. */
export function takeMoneyPropImport(dtoImports: Map<string, string>): boolean {
  return dtoImports.delete(MONEY_IMPORT_SENTINEL);
}

/**
 * Param-level wrapper — the shape a component's props interface declares for
 * one declared param.  Handles the `action` / `action(T)` callback shape
 * (Tier 2 of the extern-component escape hatch) before delegating the data
 * types to {@link componentPropTsType}.
 *
 * Moved from Vue's `paramPropType`, which was the only complete copy; React
 * checks the action shape at its own call site and Svelte silently returned
 * `string` for it.
 */
export function paramPropTsType(
  p: ParamIR,
  aggregatesByName: AggregateNames,
  names: PropNames | Map<string, string>,
  valueObjects: ReadonlyMap<string, PropValueObject> = new Map(),
): string {
  const t = p.type;
  const action =
    t.kind === "action"
      ? t
      : t.kind === "optional" && t.inner.kind === "action"
        ? t.inner
        : undefined;
  if (action) {
    return action.arg
      ? `(arg: ${componentPropTsType(action.arg, aggregatesByName, names, valueObjects)}) => void`
      : "() => void";
  }
  return componentPropTsType(t, aggregatesByName, names, valueObjects);
}
