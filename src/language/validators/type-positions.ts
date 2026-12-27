// A transport record or a named union written as a type outside the positions
// the type-position table admits it (`../type-positions.ts`).
//
// The scope provider resolves these names in every type position — behind the
// ordinary types outside the transport boundaries — so the refusal names the
// declaration that was written and the position it was written in, with the
// table's code, instead of "Unknown type".

import { AstUtils, type ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { AUDIT_ENTRY_TYPE } from "../../util/audit-names.js";
import { MAX_PRECISION, readDecimalSize } from "../../util/exact-decimal.js";
import { isInferredContainment } from "../containment.js";
import { eventStreamUnionAggregate } from "../event-stream-ast.js";
import {
  type EventDecl,
  isAggregate,
  isBoundedContext,
  isContainment,
  isCriterion,
  isEntityPart,
  isEventDecl,
  isNamedType,
  isPayloadDecl,
  isPrimitiveType,
  isProperty,
  isRetrieval,
  isTypeAtom,
  isTypeRef,
  type Model,
  type NamedType,
  type PayloadDecl,
} from "../generated/ast.js";
import {
  admittedPositionsText,
  namedTypePosition,
  positionLabel,
  positionRule,
  typeRefPosition,
} from "../type-positions.js";
import { modelContents } from "./model-contents.js";

export function checkTransportTypePositions(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (!isNamedType(node)) continue;
    const target = node.target?.ref;
    if (!target || !(isEventDecl(target) || isPayloadDecl(target))) continue;
    if (eventStreamUnionAggregate(target)) continue;
    const named = isPayloadDecl(target) && target.variants.length > 0;
    const form = named ? "named-union" : "transport-record";
    const position = namedTypePosition(node);
    const rule = positionRule(form, position);
    if (rule.verdict !== "refused") continue;
    if (nestsPartResponse(node, target)) continue;
    if (named) {
      accept(
        "error",
        diagMessage("loom.union-position#named", {
          name: target.name,
          position: positionLabel(position),
          positions: admittedPositionsText("named-union"),
          inline: admittedPositionsText("inline-union"),
        }),
        { node, property: "target", code: rule.code },
      );
      continue;
    }
    const kind = isEventDecl(target) ? "an event" : `${article(target.kind)} ${target.kind}`;
    accept(
      "error",
      diagMessage("loom.transport-type-position", {
        name: target.name,
        kind,
        position: positionLabel(position),
        positions: admittedPositionsText("transport-record"),
      }),
      { node, property: "target", code: rule.code },
    );
  }
}

/** `lines: LineResponse[]` in `response OrderResponse`: the record of an
 *  aggregate or part nests the record of a part it contains, under the
 *  containment's name (`loom.payload-response-field` holds the field to it). */
function nestsPartResponse(node: NamedType, target: EventDecl | PayloadDecl): boolean {
  if (!isPayloadDecl(target) || target.kind !== "response") return false;
  const field = AstUtils.getContainerOfType(node, isProperty);
  const record = field?.$container;
  if (!isPayloadDecl(record) || record.kind !== "response") return false;
  const ctx = AstUtils.getContainerOfType(record, isBoundedContext);
  const owners = (ctx?.members ?? [])
    .filter(isAggregate)
    .flatMap((a) => [a, ...a.members.filter(isEntityPart)]);
  const owner = owners.find((o) => `${o.name}Response` === record.name);
  return (owner?.members ?? []).some((m) =>
    isContainment(m)
      ? m.name === field?.name && `${m.partType.$refText}Response` === target.name
      : isProperty(m) &&
        m.name === field?.name &&
        isInferredContainment(m) &&
        isNamedType(m.type.base) &&
        `${m.type.base.target.$refText}Response` === target.name,
  );
}

function article(word: string): string {
  return /^[aeiou]/.test(word) ? "an" : "a";
}

/** `AuditEntry` — the built-in record a history read answers — stands only as a
 *  queryHandler's `AuditEntry paged` or `AuditEntry[]` return: the one place
 *  the read reaches a caller.  No backend stores, accepts or nests one. */
export function checkAuditEntryPositions(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (!(isTypeRef(node) || isTypeAtom(node))) continue;
    if (!isPrimitiveType(node.base) || node.base.name !== AUDIT_ENTRY_TYPE) continue;
    // A macro copies a refused field into the records it synthesises; the
    // refusal stands once, where the author wrote it.
    if (!node.base.$cstNode?.text.includes(AUDIT_ENTRY_TYPE)) continue;
    // `of AuditEntry` on a criterion or retrieval names the built-in aggregate.
    if ((isCriterion(node.$container) || isRetrieval(node.$container)) && isTypeRef(node)) continue;
    const position = typeRefPosition(node);
    const rule = positionRule("builtin-record", position);
    if (rule.verdict === "refused") {
      accept(
        "error",
        diagMessage("loom.audit-entry-position", {
          position: positionLabel(position),
          positions: admittedPositionsText("builtin-record"),
        }),
        { node, code: rule.code },
      );
      continue;
    }
    const bare = !node.optional && !(isTypeRef(node) && node.alternatives.length > 0);
    const list = bare && node.array && node.ctors.length === 0;
    const page = bare && !node.array && node.ctors.length === 1 && node.ctors[0] === "paged";
    if (!list && !page)
      accept("error", diagMessage("loom.audit-entry-position#list", {}), {
        node,
        code: "loom.audit-entry-position",
      });
  }
}

/** `decimal(p, s)` takes both sizes, each once, within what every column holds. */
export function checkDecimalSizes(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (!isPrimitiveType(node) || node.name !== "decimal" || node.size.length === 0) continue;
    // A macro copies a field's type into what it writes; the author wrote it once.
    if (!node.$cstNode) continue;
    const size = readDecimalSize(node.size);
    if (typeof size !== "string") continue;
    accept(
      "error",
      size === "bounds"
        ? diagMessage("loom.decimal-size#bounds", { max: MAX_PRECISION })
        : diagMessage("loom.decimal-size", {}),
      { node, code: "loom.decimal-size" },
    );
  }
}

/** `bytes(max: N)` — an opaque byte string whose maximum size is part of the
 *  type, so the argument is required, positive, and named `max` when named.
 *  It stands only as a field of a `command` / `query` record, not in a list or
 *  a union: the request door is the one place a backend reads it, and the
 *  maximum is enforced there (413 on a raw body, 422 on a JSON string). */
export function checkBytesTypes(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (!isPrimitiveType(node) || node.name !== "bytes") continue;
    if (node.argName !== undefined && node.argName !== "max")
      accept("error", diagMessage("loom.bytes-max", {}), {
        node,
        property: "argName",
        code: "loom.bytes-max",
      });
    else if (node.max === undefined || node.max <= 0)
      accept("error", diagMessage("loom.bytes-max", {}), { node, code: "loom.bytes-max" });
    const t = node.$container;
    if (!(isTypeRef(t) || isTypeAtom(t))) continue;
    const position = typeRefPosition(t);
    const rule = positionRule("bytes", position);
    if (rule.verdict === "refused") {
      accept(
        "error",
        diagMessage("loom.bytes-position", {
          position: positionLabel(position),
          positions: admittedPositionsText("bytes"),
        }),
        { node, code: rule.code },
      );
      continue;
    }
    const record = t.$container?.$container;
    if (isPayloadDecl(record) && record.kind !== "command" && record.kind !== "query") {
      accept(
        "error",
        diagMessage("loom.bytes-record", { kind: record.kind, record: record.name }),
        { node, code: "loom.bytes-record" },
      );
      continue;
    }
    if (isTypeRef(t) && (t.array || t.ctors.length > 0 || t.alternatives.length > 0))
      accept(
        "error",
        diagMessage("loom.bytes-position", {
          position: "a list, a carrier or a union",
          positions: admittedPositionsText("bytes"),
        }),
        { node, code: "loom.bytes-position" },
      );
  }
}

/** `<Aggregate>Event` — the built-in union an event-sourced aggregate's stream
 *  reads as — stands only as a queryHandler's `<Aggregate>Event paged` return:
 *  the one place the `events(id)` page reaches a caller. */
export function checkEventStreamUnionPositions(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (!isNamedType(node)) continue;
    const target = node.target?.ref;
    const agg = eventStreamUnionAggregate(target);
    if (!agg) continue;
    const position = namedTypePosition(node);
    const rule = positionRule("event-stream-union", position);
    if (rule.verdict === "refused") {
      accept(
        "error",
        diagMessage("loom.event-stream-position", {
          name: node.target.$refText,
          aggregate: agg.name,
          position: positionLabel(position),
          positions: admittedPositionsText("event-stream-union"),
        }),
        { node, property: "target", code: rule.code },
      );
      continue;
    }
    const t = node.$container;
    const paged =
      isTypeRef(t) &&
      !t.array &&
      !t.optional &&
      t.alternatives.length === 0 &&
      t.ctors.length === 1 &&
      t.ctors[0] === "paged";
    if (!paged)
      accept(
        "error",
        diagMessage("loom.event-stream-position#paged", {
          name: node.target.$refText,
          aggregate: agg.name,
        }),
        { node, property: "target", code: "loom.event-stream-position" },
      );
  }
}
