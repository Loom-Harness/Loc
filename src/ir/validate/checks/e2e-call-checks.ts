// The calls a `test e2e` body makes on an api (`SalesApi.shipOrder(id: o.id)`).
//
// `e2eOperations` (`ir/plan/e2e-calls.ts`) lists what the tested deployable
// answers, and the test renderer emits a call from the same list.  These
// checks refuse every call the renderer could only turn into another request
// than its author wrote: a name the deployable does not answer, an argument the
// route does not read, a value of another type than its JSON, and a read of a
// field the response does not carry.  A test that fails, or a `toThrow(422)`
// that passes, for such a reason says nothing about the rule it names.
//
// A body speaks JSON, so a value is judged by its wire form: a `datetime` as an
// ISO string, a `money` as its string.  An enum value is written by name, as in
// every other body, and sent as its string.  Only a literal, an enum value and a `let` bound to a call are judged; the type of
// any other expression is not known here.  An explicit `null` is admitted
// everywhere: a field's optionality does not always reach its `TypeIR`.

import { diagMessage } from "../../../diagnostics/messages.js";
import { nearestName } from "../../../util/edit-distance.js";
import { exactDecimalText } from "../../../util/exact-decimal.js";
import { lowerFirst, plural, snake } from "../../../util/naming.js";
import { controlForWireKey } from "../../../util/paging-controls.js";
import { routeSegmentFor } from "../../../util/storage-names.js";
import { isIdText } from "../../../util/uuid-wire.js";
import { cachedHandlerRead } from "../../plan/cache.js";
import {
  E2E_IF_MATCH,
  type E2eCall,
  type E2eOperation,
  e2eCallOf,
  e2eCallsIn,
  e2eOperationOf,
  e2eOperations,
} from "../../plan/e2e-calls.js";
import { internalOperationNamed } from "../../plan/internal-command.js";
import type {
  BoundedContextIR,
  DeployableIR,
  ExprIR,
  LiteralKind,
  LoomModel,
  SystemIR,
  TestStmtIR,
  TypeIR,
} from "../../types/loom-ir.js";
import { eachBody } from "../../util/bodies.js";
import { isNumberSized, sizeOf } from "../../util/codec.js";
import { declaredResponseFor } from "../../util/declared-response.js";
import { responseWireFor } from "../../util/response-wire.js";
import { testView } from "../../util/tenancy-view.js";
import { walkTestStmtExprsDeep } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";

/** One test body with everything its calls are judged against. */
interface Tested {
  readonly sys: SystemIR;
  readonly target: DeployableIR;
  readonly contexts: readonly BoundedContextIR[];
  readonly operations: readonly E2eOperation[];
  /** What each `let` bound to a call holds. */
  readonly bound: ReadonlyMap<string, E2eOperation>;
  readonly source: string;
  readonly diags: LoomDiagnostic[];
}

export function validateE2ECalls(loom: LoomModel, diags: LoomDiagnostic[]): void {
  eachBody(loom, {}, (body) => {
    if (body.kind !== "e2e-test" || body.form !== "test" || !body.system) return;
    const sys = testView(body.system, body.decl);
    const target = sys.deployables.find((d) => d.name === body.decl.deployableName);
    if (!target) return;
    const source = `${sys.name}/${body.decl.name}`;
    const calls = e2eCallsIn(body.stmts, sys.apis);
    // A block against a ui drives its pages; the renderer sends no request.
    if (body.decl.kind === "ui") {
      for (const call of distinct(calls)) {
        diags.push({
          severity: "error",
          code: "loom.e2e-api-unserved",
          source,
          message: diagMessage("loom.e2e-api-unserved#ui", {
            call: spelled(call),
            deployable: target.name,
          }),
        });
      }
      return;
    }
    const contexts = sys.subdomains
      .flatMap((s) => s.contexts)
      .filter((c) => target.contextNames.includes(c.name));
    const operations = e2eOperations(target, sys.apis, contexts);
    const bound = new Map<string, E2eOperation>();
    for (const s of body.stmts) {
      const call = s.kind === "let" ? e2eCallOf(s.expr, sys.apis) : undefined;
      const op = call && e2eOperationOf(call, operations);
      if (s.kind === "let" && op) bound.set(s.name, op);
    }
    const t: Tested = { sys, target, contexts, operations, bound, source, diags };
    for (const call of calls) checkCall(call, t);
    checkOldCalls(body.stmts, t);
    checkCachedSubjects(body.stmts, t);
    checkResponseReads(body.stmts, t);
    for (const s of body.stmts) {
      if (s.kind === "expect-throws" && s.status !== undefined) checkThrowStatus(s, s.status, t);
    }
  });
}

const spelled = (call: E2eCall): string => `${call.api}.${call.operation}`;

const distinct = (calls: readonly E2eCall[]): E2eCall[] =>
  calls.filter((c, i) => calls.findIndex((d) => spelled(d) === spelled(c)) === i);

// ---------------------------------------------------------------------------
// The call: its api, its operation, its arguments
// ---------------------------------------------------------------------------

function checkCall(call: E2eCall, t: Tested): void {
  const { source, diags } = t;
  const op = e2eOperationOf(call, t.operations);
  if (op) {
    checkArguments(call, op, t);
    return;
  }
  const served = t.target.serves ?? [];
  if (!served.includes(call.api)) {
    diags.push({
      severity: "error",
      code: "loom.e2e-api-unserved",
      source,
      message: diagMessage("loom.e2e-api-unserved", {
        call: spelled(call),
        api: call.api,
        deployable: t.target.name,
        served: served.join(", ") || "none",
      }),
    });
    return;
  }
  const internal = internalOperationNamed(t.contexts, call.operation);
  if (internal) {
    diags.push({
      severity: "error",
      code: "loom.e2e-unknown-operation",
      source,
      message: diagMessage("loom.e2e-unknown-operation#internal", {
        call: spelled(call),
        internal,
      }),
    });
    return;
  }
  const known = t.operations.filter((o) => o.api === call.api).map((o) => o.id);
  diags.push({
    severity: "error",
    code: "loom.e2e-unknown-operation",
    source,
    message: diagMessage("loom.e2e-unknown-operation", {
      call: spelled(call),
      api: call.api,
      known: known.join(", ") || "(none)",
      suggestion: nearestName(call.operation, known),
    }),
  });
}

function checkArguments(call: E2eCall, op: E2eOperation, t: Tested): void {
  const { source, diags } = t;
  const name = spelled(call);
  const names = op.params.map((p) => p.name);
  const params = names.join(", ") || "(none)";
  const given = new Set<string>();
  let misnamed = false;
  for (const [i, arg] of call.args.entries()) {
    const written = call.argNames[i];
    if (written === undefined) {
      misnamed = true;
      diags.push({
        severity: "error",
        code: "loom.e2e-call-argument",
        source,
        message: diagMessage("loom.e2e-call-argument#positional", { call: name, params }),
      });
      continue;
    }
    if (given.has(written)) {
      diags.push({
        severity: "error",
        code: "loom.e2e-call-argument",
        source,
        message: diagMessage("loom.e2e-call-argument#repeated", { call: name, arg: written }),
      });
      continue;
    }
    given.add(written);
    const param = op.params.find((p) => p.name === written);
    if (param) {
      checkValue({ call: name, json: param.source === "body" }, written, arg, param.type, t);
      continue;
    }
    if (written === E2E_IF_MATCH) {
      // A workflow start ignores the header on its own saves, which a test may
      // want to show.
      if (op.readsIfMatch || op.starts) continue;
      diags.push({
        severity: "error",
        code: "loom.e2e-call-argument",
        source,
        message: diagMessage("loom.e2e-call-argument#if-match", { call: name }),
      });
      continue;
    }
    misnamed = true;
    diags.push({
      severity: "error",
      code: "loom.e2e-call-argument",
      source,
      message: diagMessage("loom.e2e-call-argument#unknown", {
        call: name,
        arg: written,
        params,
        suggestion:
          names.find((n) => n === controlForWireKey(written)) ?? nearestName(written, names),
      }),
    });
  }
  // A misspelled argument is also a missing one: report the spelling alone.
  if (misnamed) return;
  const missing = op.params.filter((p) => p.required && !given.has(p.name));
  if (missing.length === 0) return;
  diags.push({
    severity: "error",
    code: "loom.e2e-call-argument",
    source,
    message: diagMessage("loom.e2e-call-argument#missing", {
      call: name,
      missing: missing.map((p) => `'${p.name}'`).join(", "),
    }),
  });
}

/** A value's place in the request: only a JSON body gives it a type of its
 *  own.  A path, a query string, a header and a form carry text, where any
 *  literal can be written and the server parses it. */
interface Sent {
  readonly call: string;
  readonly json: boolean;
}

/** `value`, sent where `type` is declared, down through a list literal and a
 *  value object's literal. */
function checkValue(sent: Sent, key: string, value: ExprIR, type: TypeIR, t: Tested): void {
  const { source, diags } = t;
  const { call } = sent;
  if (type.kind === "optional") {
    checkValue(sent, key, value, type.inner, t);
    return;
  }
  if (type.kind === "array") {
    if (value.kind === "list") {
      for (const e of value.elements) checkValue(sent, key, e, type.element, t);
    }
    return;
  }
  if (type.kind === "valueobject") {
    if (value.kind !== "object") return;
    const fields = t.contexts.flatMap((c) => c.valueObjects).find((v) => v.name === type.name);
    for (const f of value.fields) {
      const declared = fields?.fields.find((x) => x.name === f.name);
      if (declared) checkValue(sent, `${key}.${f.name}`, f.value, declared.type, t);
    }
    return;
  }
  if (type.kind === "id" && value.kind === "ref" && value.refKind === "let") {
    const held = t.bound.get(value.name);
    if (!held || !answersRecord(held)) return;
    diags.push({
      severity: "error",
      code: "loom.e2e-body-type-mismatch",
      source,
      message: diagMessage("loom.e2e-body-type-mismatch#record", {
        call,
        key,
        declared: `${type.targetName} id`,
        name: value.name,
      }),
    });
    return;
  }
  // An object or a list is no text either, so it is refused wherever it travels.
  if ((value.kind === "object" || value.kind === "list") && acceptedLiteralKinds(type)) {
    diags.push({
      severity: "error",
      code: "loom.e2e-body-type-mismatch",
      source,
      message: diagMessage("loom.e2e-body-type-mismatch#composite", {
        call,
        key,
        declared: describeType(type),
        got: value.kind === "object" ? "an object" : "a list",
      }),
    });
    return;
  }
  const members =
    type.kind === "enum"
      ? t.contexts.flatMap((c) => c.enums).find((e) => e.name === type.name)?.values
      : undefined;
  if (value.kind === "literal" && value.lit === "string" && members?.includes(value.value)) {
    diags.push({
      severity: "error",
      code: "loom.e2e-body-type-mismatch",
      source,
      message: diagMessage("loom.e2e-body-type-mismatch#enum-text", {
        call,
        key,
        declared: describeType(type),
        value: value.value,
      }),
    });
    return;
  }
  if (!sent.json) return;
  const lit = wireLiteral(value);
  const accepted = lit && acceptedLiteralKinds(type);
  if (!lit || !accepted) return;
  if (!accepted.has(lit.kind)) {
    diags.push({
      severity: "error",
      code: "loom.e2e-body-type-mismatch",
      source,
      message:
        type.kind === "primitive" && type.name === "money" && !isNumberSized(sizeOf(type))
          ? diagMessage("loom.e2e-body-type-mismatch#money", {
              call,
              key,
              declared: describeType(type),
              got: describeLiteral(lit),
              digits: lit.value,
            })
          : diagMessage("loom.e2e-body-type-mismatch", {
              call,
              key,
              declared: describeType(type),
              got: describeLiteral(lit),
            }),
    });
    return;
  }
  if (type.kind !== "enum" || !members || members.includes(lit.value)) return;
  diags.push({
    severity: "error",
    code: "loom.e2e-body-type-mismatch",
    source,
    message: diagMessage("loom.e2e-body-type-mismatch#enum", {
      call,
      key,
      declared: type.name,
      got: describeLiteral(lit),
      members: members.join(", ") || "(none)",
    }),
  });
}

/** Whether the operation answers an object with an `id`, rather than a value. */
function answersRecord(op: E2eOperation): boolean {
  if (op.answer.body === "id-object") return true;
  const type = op.answer.type?.kind === "optional" ? op.answer.type.inner : op.answer.type;
  return op.answer.body === "value" && (type === undefined || type.kind === "entity");
}

interface WireLiteral {
  readonly kind: LiteralKind;
  readonly value: string;
}

/** A value known at compile time, as the JSON the call sends. */
function wireLiteral(value: ExprIR): WireLiteral | undefined {
  if (value.kind === "ref" && value.refKind === "enum-value") {
    return { kind: "string", value: value.name };
  }
  if (value.kind !== "literal" || value.lit === "null") return undefined;
  return { kind: value.lit, value: value.value };
}

/** The literal kinds the wire form of a scalar type admits; undefined for any
 *  other type, where a literal says nothing decidable.  `decimal` admits every
 *  spelling a test may read a number back as; `money` only its string forms,
 *  since no backend takes a JSON number for it, and a `decimal(p, s)` the forms of its
 *  own wire. */
function acceptedLiteralKinds(t: TypeIR): ReadonlySet<LiteralKind> | undefined {
  if (t.kind === "id" || t.kind === "enum") return new Set(["string"]);
  if (t.kind !== "primitive") return undefined;
  switch (t.name) {
    case "string":
    case "guid":
      return new Set(["string"]);
    case "int":
    case "long":
      return new Set(["int", "long"]);
    case "decimal":
      return new Set(["int", "long", "decimal", "money", "string"]);
    case "money":
      return isNumberSized(sizeOf(t))
        ? new Set(["int", "long", "decimal"])
        : new Set(["money", "string"]);
    case "bool":
      return new Set(["bool"]);
    case "datetime":
      return new Set(["string", "now"]);
    default:
      return undefined;
  }
}

function describeType(t: TypeIR): string {
  if (t.kind === "id") return `${t.targetName} id`;
  if (t.kind === "primitive" && t.name === "money") return exactDecimalText(t);
  return t.kind === "primitive" || t.kind === "enum" ? t.name : t.kind;
}

function describeLiteral(lit: WireLiteral): string {
  if (lit.kind === "string") return `the string "${lit.value}"`;
  if (lit.kind === "now") return "now()";
  return `the ${lit.kind} ${lit.value}`;
}

// ---------------------------------------------------------------------------
// The `api.<name>.<verb>(…)` form
// ---------------------------------------------------------------------------

/** `api` names no api: the call names the api it means and the operation. */
function checkOldCalls(stmts: readonly TestStmtIR[], t: Tested): void {
  const { source, diags } = t;
  const seen = new Set<string>();
  const report = (call: string, slug: string | undefined): void => {
    if (seen.has(call)) return;
    seen.add(call);
    const about = slug === undefined ? [] : operationsAbout(slug, t);
    diags.push({
      severity: "error",
      code: "loom.e2e-old-call",
      source,
      message: diagMessage("loom.e2e-old-call", {
        call,
        operations: (about.length > 0 ? about : t.operations)
          .map((o) => `${o.api}.${o.id}`)
          .join(", "),
        deployable: t.target.name,
      }),
    });
  };
  const isRoot = (e: ExprIR): boolean =>
    e.kind === "ref" && e.refKind === "unknown" && e.name === "api";
  for (const s of stmts) {
    walkTestStmtExprsDeep(s, (e) => {
      if (e.kind !== "method-call") return;
      const { receiver } = e;
      if (isRoot(receiver)) report(`api.${e.member}`, undefined);
      if (receiver.kind === "member" && isRoot(receiver.receiver)) {
        report(`api.${receiver.member}.${e.member}`, receiver.member);
      }
    });
  }
}

/** The operations on the declaration an old call named by its slug. */
function operationsAbout(slug: string, t: Tested): readonly E2eOperation[] {
  const named = (name: string): boolean =>
    [lowerFirst(name), snake(name), lowerFirst(plural(name)), routeSegmentFor(name)].includes(slug);
  for (const c of t.contexts) {
    for (const d of [...c.aggregates, ...c.projections, ...c.workflows]) {
      if (!named(d.name)) continue;
      const about = t.operations.filter(
        (o) => o.id.includes(d.name) || o.id.includes(plural(d.name)),
      );
      if (about.length > 0) return about;
    }
    if (named(c.name)) return t.operations.filter((o) => o.context === c);
  }
  return [];
}

// ---------------------------------------------------------------------------
// What a call answers
// ---------------------------------------------------------------------------

/** The fields the answer of `op` carries, when they are known. */
function answerFields(op: E2eOperation): readonly string[] | undefined {
  if (op.answer.body === "id-object") return ["id"];
  if (op.answer.body === "none") return undefined;
  const type = op.answer.type?.kind === "optional" ? op.answer.type.inner : op.answer.type;
  if (type?.kind !== "entity") return undefined;
  const { payloads, aggregates, projections } = op.context;
  if (type.declKind === "projection") {
    return projections.find((p) => p.name === type.name)?.wireShape?.map((w) => w.name);
  }
  const agg = aggregates.find((a) => a.name === type.name || `${a.name}Response` === type.name);
  if (agg && declaredResponseFor(payloads, agg)) {
    return responseWireFor(payloads, agg).map((w) => w.name);
  }
  const record = payloads.find((p) => p.name === type.name && !p.variants);
  return record?.fields.map((f) => f.name);
}

/** A read of a field the answer does not carry, through a `let` or straight off
 *  the call: it is `undefined`, so an assertion over it holds or fails for the
 *  wrong reason. */
function checkResponseReads(stmts: readonly TestStmtIR[], t: Tested): void {
  const { source, diags } = t;
  const seen = new Set<string>();
  const visit = (e: ExprIR): void => {
    if (e.kind !== "member") return;
    const inline = e2eCallOf(e.receiver, t.sys.apis);
    const op = inline
      ? e2eOperationOf(inline, t.operations)
      : e.receiver.kind === "ref"
        ? t.bound.get(e.receiver.name)
        : undefined;
    const fields = op && answerFields(op);
    if (!op || !fields || fields.includes(e.member)) return;
    const handle = inline ? `${spelled(inline)}(…)` : (e.receiver as { name: string }).name;
    const read = `${handle}.${e.member}`;
    // One read, one diagnostic, however many times the body repeats it.
    if (seen.has(read)) return;
    seen.add(read);
    const operation = `${op.api}.${op.id}`;
    diags.push({
      severity: "error",
      code: "loom.e2e-unknown-response-field",
      source,
      message:
        op.answer.body === "id-object"
          ? diagMessage("loom.e2e-unknown-response-field#id", { read, handle, operation })
          : diagMessage("loom.e2e-unknown-response-field", {
              read,
              operation,
              known: fields.join(", ") || "(none)",
              suggestion: nearestName(e.member, fields),
            }),
    });
  };
  for (const s of stmts) walkTestStmtExprsDeep(s, visit);
}

/** `expect(SalesApi.getOrderById(id: <id>)).toBeCached()` — a by-id read of an
 *  aggregate the tested deployable caches.  Anything else could never hold. */
function checkCachedSubjects(stmts: readonly TestStmtIR[], t: Tested): void {
  const { source, diags } = t;
  const seen = new Set<ExprIR>();
  for (const s of stmts) {
    walkTestStmtExprsDeep(s, (e) => {
      if (e.kind !== "method-call" || !e.isIntrinsicMatcher || e.member !== "toBeCached") return;
      if (seen.has(e)) return;
      seen.add(e);
      let subject = e.receiver;
      if (subject.kind === "member" && subject.member === "not") subject = subject.receiver;
      if (subject.kind === "paren") subject = subject.inner;
      const call = e2eCallOf(subject, t.sys.apis);
      const op = call && e2eOperationOf(call, t.operations);
      const row = op && rowRead(op);
      if (!call || !op || !row) {
        diags.push({
          severity: "error",
          code: "loom.cached-subject-invalid",
          source,
          message: diagMessage("loom.cached-subject-invalid#shape", {
            actual: call ? `${spelled(call)}(…)` : "another expression",
          }),
        });
        return;
      }
      if (op.routed && cachedHandlerRead(t.sys, op.context, op.routed.handler, t.target)) return;
      diags.push({
        severity: "error",
        code: "loom.cached-subject-invalid",
        source,
        message: diagMessage("loom.cached-subject-invalid#uncached", {
          aggregate: row,
          deployable: t.target.name,
        }),
      });
    });
  }
}

/** The aggregate one of whose rows `op` reads by its id, or undefined. */
function rowRead(op: E2eOperation): string | undefined {
  const type = op.answer.type;
  const byId = op.params.some((p) => p.source === "path" && p.type.kind === "id");
  if (op.method !== "GET" || !byId || type?.kind !== "entity") return undefined;
  return op.context.aggregates.find(
    (a) => a.name === type.name || `${a.name}Response` === type.name,
  )?.name;
}

/** A status the rejection can never carry: one outside the HTTP error range,
 *  or 404 for an id that is not a UUID, which every backend refuses as a
 *  malformed request (422) before it looks anything up. */
function checkThrowStatus(stmt: TestStmtIR, status: number, t: Tested): void {
  const { source, diags } = t;
  if (status < 400 || status > 599) {
    diags.push({
      severity: "error",
      code: "loom.e2e-impossible-status",
      source,
      message: diagMessage("loom.e2e-impossible-status#range", { status }),
    });
    return;
  }
  if (status !== 404) return;
  for (const call of e2eCallsIn([stmt], t.sys.apis)) {
    const op = e2eOperationOf(call, t.operations);
    for (const p of op?.params ?? []) {
      if (p.source !== "path" || p.type.kind !== "id") continue;
      const id = call.args[call.argNames.indexOf(p.name)];
      if (id?.kind !== "literal" || id.lit !== "string" || isIdText(id.value)) continue;
      diags.push({
        severity: "error",
        code: "loom.e2e-impossible-status",
        source,
        message: diagMessage("loom.e2e-impossible-status#malformed-id", {
          call: spelled(call),
          arg: p.name,
          id: id.value,
        }),
      });
    }
  }
}
