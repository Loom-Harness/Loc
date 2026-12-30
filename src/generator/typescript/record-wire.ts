// The serializers of what a body can answer besides an aggregate: records
// (`response`, `payload`, `event`), value objects, lists, pages, unions and
// scalars.
//
// Two halves, both total over `TypeIR`:
//
//   - `renderRecordWires` declares one pure function per record or value object
//     a body can answer, in the context's serializer module:
//
//       export function quoteWire(r: { total: Decimal; at: Date }) {
//         return wire({ total: r.total.toFixed(…), at: … });
//       }
//
//     It takes the principal only where it links a file whose address names the
//     caller's tenant (`ir/plan/file-links.ts`): a record names no aggregate and
//     no other record (the language refuses both), so nothing in it carries a mask.
//
//   - `answerWire` spells the expression a route hands to `answer()` for a value
//     of any type, over those functions and the kit's list / page / arm helpers.
//
// What owns its own serializer (an aggregate, a part, a workflow's instance row,
// a projection row, an audit entry) is spelled by the caller: only the caller
// knows the principal it is answered to.

import { fieldsLinkFile, linksFile } from "../../ir/plan/file-links.js";
import { genericShape } from "../../ir/stdlib/generics.js";
import { unionInstanceName, variantTag } from "../../ir/stdlib/unions.js";
import {
  type BoundedContextIR,
  type EntityDeclKind,
  type FieldIR,
  isPayloadDeclKind,
  type TypeIR,
} from "../../ir/types/loom-ir.js";
import { normalizeHandlerReturn } from "../../ir/util/handler-contracts.js";
import { findValueObjectInScope } from "../../ir/util/reachable-types.js";
import { eventIdent } from "../../ir/util/view-names.js";
import { forApiRead } from "../../ir/util/wire-access.js";
import { lines } from "../../util/code-builder.js";
import { PROVENANCE_LINEAGE_FIELD, PROVENANCE_VALUE_FIELD } from "../../util/provenance-carrier.js";
import { ref } from "../_imports/symbol.js";
import { tsNamed } from "../_imports/ts.js";
import { provenancedEntries } from "../_payload/provenanced-wire.js";
import { DOMAIN_NAMES } from "../_symbols/plan.js";
import { NODE_MODULES } from "./layout.js";
import { renderModuleType } from "./render-module-expr.js";
import { type AddressedTo, fileUrlExpr, wireProjectionValue } from "./repository-wire-builder.js";
import { TT } from "./ts-symbols.js";

const kit = (name: string): string => ref(tsNamed(NODE_MODULES.wire, name));

/** A value whose serializer belongs to its owner. */
export type OwnedKind = Exclude<
  EntityDeclKind,
  "payload" | "event" | "command" | "query" | "response" | "error" | "principal" | "synthetic"
>;

export interface AnswerEnv {
  readonly ctx: BoundedContextIR;
  /** The project-root module `renderRecordWires` is emitted to. */
  readonly module: string;
  /** Serialize an aggregate, a part, an instance row or a projection row. */
  readonly owned: (kind: OwnedKind, name: string, expr: string) => string;
  /** Serialize one entry of an audit trail. */
  readonly auditEntry: (expr: string) => string;
  /** The serializer's argument for a record whose reads are recorded, else "". */
  readonly servedArg?: (record: string) => string;
  /** The principal the value is answered to. */
  readonly caller: string;
}

/** `quoteWire`: the serializer of the record or value object `name`. */
export function recordWireName(name: string): string {
  return `${DOMAIN_NAMES.ts.stem(eventIdent(name))}Wire`;
}

/** The serializer of a `json` value, whose interior the model does not describe. */
const JSON_WIRE = "opaqueJsonWire";
/** The serializer of a `File` reference. */
const FILE_WIRE = "fileRefWire";

// ---------------------------------------------------------------------------
// The answer expression
// ---------------------------------------------------------------------------

/** The expression that answers `expr`, a value of type `t`: always a `Wire` or a
 *  scalar.  `expr` is evaluated more than once, so it is a name, not a call. */
export function answerWire(t: TypeIR, expr: string, env: AnswerEnv): string {
  const caller = linksFile(t, env.ctx) ? `, ${env.caller}` : "";
  const declared = (name: string): string =>
    `${ref(tsNamed(env.module, recordWireName(name)))}(${expr}${caller}${env.servedArg?.(name) ?? ""})`;
  switch (t.kind) {
    case "primitive":
      switch (t.name) {
        case "json":
          return `${ref(tsNamed(env.module, JSON_WIRE))}(${expr})`;
        case "File":
          return `${ref(tsNamed(env.module, FILE_WIRE))}(${expr}${caller})`;
        case "AuditEntry":
          return env.auditEntry(expr);
        case "bytes":
        case "duration":
          throw unanswerable(t.name);
        case "int":
        case "long":
        case "decimal":
        case "money":
        case "string":
        case "bool":
        case "date":
        case "datetime":
        case "guid":
          return wireProjectionValue(expr, t, env.ctx, false, env.caller);
        default: {
          const unreachable: never = t;
          return unreachable;
        }
      }
    case "id":
    case "enum":
      return wireProjectionValue(expr, t, env.ctx, false, env.caller);
    case "valueobject":
      return declared(t.name);
    case "optional":
      return `(${expr} == null ? null : ${answerWire(t.inner, expr, env)})`;
    case "array": {
      const row = answerWire(t.element, "e", env);
      return `${kit("wireList")}(${row === "e" ? expr : `${expr}.map((e) => ${row})`})`;
    }
    case "genericInstance":
      switch (t.ctor) {
        case "paged":
          return `${kit("wirePage")}(${expr}, (e) => ${answerWire(t.arg, "e", env)})`;
        case "provenanced":
          throw unanswerable("provenanced");
        default: {
          const unreachable: never = t.ctor;
          return unreachable;
        }
      }
    case "entity":
      if (isPayloadDeclKind(t.declKind)) {
        const own = responseOwner(t, env.ctx);
        const variants = env.ctx.payloads.find((p) => p.name === t.name)?.variants;
        if (!own && variants) return answerWire({ kind: "union", variants }, expr, env);
        return own ? answerWire(own, expr, env) : declared(t.name);
      }
      switch (t.declKind) {
        case "aggregate":
        case "part":
        case "workflow":
        case "projection":
          return env.owned(t.declKind, t.name, expr);
        case "principal":
        case "synthetic":
          throw unanswerable(`${t.declKind} '${t.name}'`);
        default: {
          const unreachable: never = t.declKind;
          return unreachable;
        }
      }
    case "union": {
      // An `error` variant is answered as a problem before this expression runs.
      const arms = t.variants.filter((v) => !(v.kind === "entity" && v.declKind === "error"));
      if (arms.length === 0) throw unanswerable(`union ${unionInstanceName(t.variants)}`);
      const last = arms.length - 1;
      const tests = arms.map((v, i) => {
        const arm = taggedArmWire(v, expr, env);
        return i === last ? arm : `${expr}.type === ${JSON.stringify(variantTag(v))} ? ${arm} : `;
      });
      return tests.length === 1 ? tests[0]! : `(${tests.join("")})`;
    }
    case "none":
    case "slot":
    case "action":
      throw unanswerable(t.kind);
    default: {
      const unreachable: never = t;
      return unreachable;
    }
  }
}

/** The aggregate or part an `<Entity>Response` record describes: a body declares
 *  the record and answers the entity, so the entity's serializer answers it. */
function responseOwner(t: TypeIR, ctx: BoundedContextIR): TypeIR | undefined {
  const own = normalizeHandlerReturn(t, ctx);
  return own?.kind === "entity" && !isPayloadDeclKind(own.declKind) ? own : undefined;
}

/** One arm of a union, read off the tagged value `expr` holds in memory: a
 *  record's fields sit beside `type`, anything else under `value` (a row keeps
 *  its class there). */
function taggedArmWire(v: TypeIR, expr: string, env: AnswerEnv): string {
  return answerArm(
    v,
    v.kind === "valueobject" || (v.kind === "entity" && isPayloadDeclKind(v.declKind))
      ? expr
      : `${expr}.value`,
    env,
  );
}

/** One arm of a union, built from the bare value `expr` of variant `v`. */
export function answerArm(v: TypeIR, expr: string, env: AnswerEnv): string {
  const tag = JSON.stringify(variantTag(v));
  if (v.kind === "none") return `${kit("wireUnit")}(${tag})`;
  const value = answerWire(v, expr, env);
  return v.kind === "entity" || v.kind === "valueobject"
    ? `${kit("wireArm")}(${tag}, ${value})`
    : `${kit("wireValueArm")}(${tag}, ${value})`;
}

function unanswerable(what: string): Error {
  return new Error(`internal: a route cannot answer a value of type ${what}`);
}

// ---------------------------------------------------------------------------
// The serializer module
// ---------------------------------------------------------------------------

/** What a serializer module declares: the records and value objects reachable
 *  from the types its context's bodies answer. */
interface Declared {
  readonly records: Map<string, readonly FieldIR[] | "value-object">;
  /** The value objects a union answers: tagged, one is the members a read answers
   *  and no longer an instance of its class. */
  readonly arms: Set<string>;
  json: boolean;
  file: boolean;
}

function collect(t: TypeIR, ctx: BoundedContextIR, into: Declared): void {
  switch (t.kind) {
    case "primitive":
      if (t.name === "json") into.json = true;
      if (t.name === "File") into.file = true;
      return;
    case "valueobject":
      into.records.set(t.name, "value-object");
      return;
    case "optional":
      collect(t.inner, ctx, into);
      return;
    case "array":
      collect(t.element, ctx, into);
      return;
    case "genericInstance":
      collect(t.arg, ctx, into);
      return;
    case "union":
      for (const v of t.variants) {
        collect(v, ctx, into);
        if (v.kind === "valueobject") into.arms.add(v.name);
      }
      return;
    case "entity": {
      // An error's body is a problem, not an answer.
      if (!isPayloadDeclKind(t.declKind) || t.declKind === "error") return;
      if (responseOwner(t, ctx)) return;
      const rec = ctx.payloads.find((p) => p.name === t.name);
      if (!rec) throw new Error(`internal: no record '${t.name}' in context '${ctx.name}'`);
      if (rec.variants) for (const v of rec.variants) collect(v, ctx, into);
      else into.records.set(t.name, rec.fields);
      return;
    }
    case "id":
    case "enum":
    case "none":
    case "slot":
    case "action":
      return;
    default: {
      const unreachable: never = t;
      throw new Error(`internal: ${String(unreachable)}`);
    }
  }
}

/** The serializer module of one context: a function per record and value object
 *  the bodies answering `answers` can hand out, or null when they hand out
 *  none.  The text holds import markers for `finalizeTsModule`. */
export function renderRecordWires(
  answers: readonly TypeIR[],
  ctx: BoundedContextIR,
  /** How the serializer of a record names the row it answers, where its reads are
   *  recorded. */
  servedOf: (record: string) => ServedLines | undefined = () => undefined,
): string | null {
  const declared: Declared = {
    records: new Map(),
    arms: new Set(),
    json: false,
    file: false,
  };
  for (const t of answers) collect(t, ctx, declared);
  const fns = [...declared.records]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([name, fields]) =>
      fields === "value-object"
        ? wireFunction(
            recordWireName(name),
            declared.arms.has(name)
              ? `{ ${recordMembers(forApiRead(findValueObjectInScope(ctx, name)?.fields ?? []), ctx).join("; ")} }`
              : wireType({ kind: "valueobject", name }, ctx),
            wireProjectionValue("r", { kind: "valueobject", name }, ctx, false, "currentUser"),
            linksFile({ kind: "valueobject", name }, ctx),
          )
        : recordWireFunction(recordWireName(name), fields, ctx, undefined, servedOf(name)),
    );
  if (declared.file) {
    const file: TypeIR = { kind: "primitive", name: "File" };
    fns.push(
      `export function ${FILE_WIRE}(r: ${renderModuleType(file)}${linksFile(file, ctx) ? CALLER_PARAM : ""}) {\n  return ${kit("wire")}({ url: ${fileUrlExpr("r", ctx, "currentUser")}, key: r.key, contentType: r.contentType, size: r.size });\n}`,
    );
  }
  if (declared.json) {
    fns.push(
      `/** The model does not describe what a \`json\` value holds: it is sent as it is. */\nexport function ${JSON_WIRE}(r: unknown) {\n  return ${kit("wire")}(r);\n}`,
    );
  }
  return fns.length === 0 ? null : lines(...fns.flatMap((f, i) => (i === 0 ? [f] : ["", f])), "");
}

/** What a serializer of recorded reads takes beside its row, and the statements that
 *  name the row `r` (`read-record.ts`). */
export interface ServedLines {
  readonly param: string;
  readonly lines: readonly string[];
}

/** What a serializer whose answer depends on the caller takes beside its row. */
export const CALLER_PARAM = `, currentUser: ${TT.User} | null`;

function wireFunction(
  name: string,
  type: string,
  body: string,
  asksCaller: boolean,
  served?: ServedLines,
): string {
  return [
    `export function ${name}(r: ${type}${asksCaller ? CALLER_PARAM : ""}${served?.param ?? ""}) {`,
    ...(served?.lines ?? []),
    `  return ${kit("wire")}(${body});`,
    "}",
  ].join("\n");
}

/** One field of a value in its domain form. */
type Member = Pick<FieldIR, "name" | "type" | "optional">;

/** The serializer `name` of a value holding `fields` in their domain form. */
export function recordWireFunction(
  name: string,
  fields: readonly Member[],
  ctx: BoundedContextIR,
  /** The value's type, where it has a declared one. */
  type = `{ ${recordMembers(fields, ctx).join("; ")} }`,
  served?: ServedLines,
): string {
  return wireFunction(
    name,
    type,
    `{ ${fields.map((f) => `${f.name}: ${memberWire(f, ctx, "currentUser")}`).join(", ")} }`,
    fieldsLinkFile(fields, ctx),
    served,
  );
}

/** The members of a record's type, its values in their domain form. */
export function recordMembers(
  fields: readonly Member[],
  ctx: BoundedContextIR,
  /** Every key is present on the value: an absent member holds `null`, so it
   *  is typed without `?` and a `null` test narrows it. */
  everyKey = false,
): string[] {
  return fields.map((f) => {
    const member = memberType(f, ctx);
    return everyKey ? member.replace(`${f.name}?:`, `${f.name}:`) : member;
  });
}

function memberType(f: Member, ctx: BoundedContextIR): string {
  const type = wireType(present(f.type), ctx);
  return absent(f) ? `${f.name}?: ${type} | null` : `${f.name}: ${type}`;
}

/** The type of a value in its domain form, a carrier's members included. */
export function wireType(t: TypeIR, ctx: BoundedContextIR): string {
  switch (t.kind) {
    case "array":
      return `${wireType(t.element, ctx)}[]`;
    case "optional":
      return `${wireType(t.inner, ctx)} | null`;
    case "genericInstance":
      return `{ ${genericShape(t.ctor)
        .fields(t.arg)
        .map((f) => `${f.name}: ${wireType(f.type, ctx)}`)
        .join("; ")} }`;
    default:
      return renderModuleType(t);
  }
}

/** One record field's wire expression.  An absent field is `null`, as an
 *  aggregate's is. */
export function memberWire(
  f: Member,
  ctx: BoundedContextIR,
  to: AddressedTo,
  record = "r",
): string {
  const at = `${record}.${f.name}`;
  const value = fieldWire(present(f.type), at, ctx, to);
  return absent(f) ? `${at} == null ? null : ${value}` : value;
}

/** An optional field says so on the field, on its type, or on both. */
export function absent(f: Member): boolean {
  return f.optional || f.type.kind === "optional";
}
export function present(t: TypeIR): TypeIR {
  return t.kind === "optional" ? t.inner : t;
}

function fieldWire(t: TypeIR, at: string, ctx: BoundedContextIR, to: AddressedTo): string {
  switch (t.kind) {
    case "optional":
      return `(${at} == null ? null : ${fieldWire(t.inner, at, ctx, to)})`;
    case "array":
      return `${at}.map((e) => (${fieldWire(t.element, "e", ctx, to)}))`;
    case "genericInstance":
      switch (t.ctor) {
        case "provenanced":
          // A record holds the carrier itself; only an entity keeps the value
          // and its lineage in two members.
          return `{ ${provenancedEntries(
            fieldWire(t.arg, `${at}.${PROVENANCE_VALUE_FIELD}`, ctx, to),
            `${at}.${PROVENANCE_LINEAGE_FIELD}`,
          )
            .map(([k, v]) => `${k}: ${v}`)
            .join(", ")} }`;
        case "paged":
          throw unanswerable("paged, inside a record");
        default: {
          const unreachable: never = t.ctor;
          return unreachable;
        }
      }
    case "valueobject":
      if (!findValueObjectInScope(ctx, t.name))
        throw new Error(`internal: no value object '${t.name}' in context '${ctx.name}'`);
      return wireProjectionValue(at, t, ctx, false, to);
    case "primitive":
    case "id":
    case "enum":
      return wireProjectionValue(at, t, ctx, false, to);
    case "entity":
    case "union":
    case "none":
    case "slot":
    case "action":
      throw unanswerable(`${t.kind}, inside a record`);
    default: {
      const unreachable: never = t;
      return unreachable;
    }
  }
}
