// A page's call on an api operation (`SalesApi.shipOrder(carrier: c)`).
//
// Two refusals, each read off the `pageCallsOf` plan fact:
//   - the api routes no operation of that name;
//   - an argument that is positional, names no parameter, or leaves a
//     required parameter out, or that reads the row of an enclosing lambda.
// That the page's backend serves the api is checked on the deployable's
// binding (`loom.ui-binding-*`), which every api a ui names must have.

import { diagMessage } from "../../../diagnostics/messages.js";
import { nearestName } from "../../../util/edit-distance.js";
import { lowerFirst } from "../../../util/naming.js";
import { controlForWireKey } from "../../../util/paging-controls.js";
import { isIdText } from "../../../util/uuid-wire.js";
import { maskedReadPredicates } from "../../enrich/mask-members.js";
import { formArmForeignReads, formResultSitesOf } from "../../plan/form-result.js";
import { unmatchedApiFormsOf } from "../../plan/form-write.js";
import { internalOperationNamed } from "../../plan/internal-command.js";
import {
  callParameters,
  pageCallsOf,
  pageLinksOf,
  routeReadRefusal,
  routeReplyRefusal,
} from "../../plan/page-calls.js";
import { routeContext, routeHandlerName } from "../../plan/route-handler.js";
import type { DeclaredSystemIR, ExprIR, TypeIR } from "../../types/loom-ir.js";
import { listReadCallName } from "../../util/api-surface.js";
import { mapValues } from "../../util/as-variant.js";
import { unionVariantsOf } from "../../util/reachable-types.js";
import { pageRouteOperationsOf } from "../../util/route-operations.js";
import type { LoomDiagnostic } from "./diagnostic.js";

/** An `X id` passed where the operation takes another aggregate's id: the
 *  operation's own `id`, or a parameter declared `Y id`.  Ids of one
 *  inheritance line are each other's. */
function wrongIdArgument(
  arg: ExprIR,
  op: Extract<ExprIR, { kind: "call"; callKind: "page-api-op" }>["pageApiOp"],
  name: string,
  declared: TypeIR | undefined,
  sys: DeclaredSystemIR,
): { expected: string; got: string } | undefined {
  if (arg.kind !== "ref" && arg.kind !== "member") return undefined;
  const written = arg.kind === "ref" ? arg.type : arg.memberType;
  const got = written?.kind === "optional" ? written.inner : written;
  if (got?.kind !== "id") return undefined;
  const param = declared?.kind === "optional" ? declared.inner : declared;
  const expected =
    param?.kind === "id" ? param.targetName : name === "id" ? op.aggregate : undefined;
  if (!expected) return undefined;
  const aggregates = sys.subdomains.flatMap((sd) => sd.contexts.flatMap((c) => c.aggregates));
  const line = (of: string): Set<string> => {
    const out = new Set<string>();
    for (let n: string | undefined = of; n && !out.has(n); ) {
      out.add(n);
      n = aggregates.find((a) => a.name === n)?.extendsAggregate;
    }
    return out;
  };
  if (line(got.targetName).has(expected) || line(expected).has(got.targetName)) return undefined;
  return { expected, got: got.targetName };
}

type ArgKind = "text" | "number" | "bool" | "list" | "record";

/** What the client passes for a value of type `t`: an id, an enum value and a
 *  date are text.  Undefined where any value may stand (`json`), and for `money`,
 *  which a number promotes to. */
function argKind(t: TypeIR | undefined): ArgKind | undefined {
  switch (t?.kind) {
    case "optional":
      return argKind(t.inner);
    case "id":
    case "enum":
      return "text";
    case "array":
      return "list";
    case "entity":
    case "valueobject":
      return "record";
    case "primitive":
      if (t.name === "bool") return "bool";
      if (t.name === "int" || t.name === "long" || t.name === "decimal") return "number";
      return ["string", "guid", "date", "datetime"].includes(t.name) ? "text" : undefined;
    default:
      return undefined;
  }
}

/** `t` as a model spells it. */
export function typeText(t: TypeIR): string {
  switch (t.kind) {
    case "optional":
      return `${typeText(t.inner)}?`;
    case "array":
      return `${typeText(t.element)}[]`;
    case "id":
      return `${t.targetName} id`;
    default:
      return "name" in t ? String(t.name) : t.kind;
  }
}

/** A read or a literal of another kind than the parameter takes: a number
 *  passed as an id, a list passed as one value. */
function wrongKindArgument(
  arg: ExprIR,
  expected: TypeIR | undefined,
): { expected: string; got: string } | undefined {
  const written = argType(arg);
  const want = argKind(expected);
  const got = argKind(written);
  if (!expected || !written || !want || !got || want === got) return undefined;
  return { expected: typeText(expected), got: typeText(written) };
}

/** The values `arg` may come to, each with the type its place takes. */
function valuesOf(arg: ExprIR, slot: TypeIR | undefined): [ExprIR, TypeIR | undefined][] {
  const out: [ExprIR, TypeIR | undefined][] = [];
  mapValues(arg, slot, (v, at) => {
    out.push([v, at]);
    return v;
  });
  return out;
}

/** Whether a value the page holds is handed to a union.  The variant is written
 *  where the record is built, so a name for one does not say which it is. */
function heldForUnion(arg: ExprIR, slot: TypeIR | undefined, sys: DeclaredSystemIR): boolean {
  if (arg.kind !== "ref" && arg.kind !== "member") return false;
  const type = slot && bare(slot);
  const taken = type?.kind === "array" ? bare(type.element) : type;
  return !!taken && unionVariantsOf(taken, { records: payloadsOf(sys) }) !== undefined;
}

const payloadsOf = (sys: DeclaredSystemIR) =>
  sys.subdomains.flatMap((sd) => sd.contexts).flatMap((c) => c.payloads);

/** A record built where the parameter takes another: a variant its union does not
 *  name, or a record of another type. */
function wrongRecordArgument(
  arg: ExprIR,
  expected: TypeIR | undefined,
  sys: DeclaredSystemIR,
): { expected: string; got: string } | undefined {
  const got =
    arg.kind === "object"
      ? arg.record
      : arg.kind === "call" && arg.callKind === "value-object-ctor"
        ? arg.name
        : undefined;
  const want = expected && bare(expected);
  if (got === undefined || (want?.kind !== "entity" && want?.kind !== "union")) return undefined;
  const variants = unionVariantsOf(want, { records: payloadsOf(sys) });
  const takes = variants ? variants.map(typeText) : [typeText(want)];
  return takes.includes(got) ? undefined : { expected: takes.join(" or "), got };
}

/** What each number type takes from another, sent as it is. */
const NUMBERS: Readonly<Record<string, readonly string[]>> = {
  int: ["int"],
  long: ["int", "long"],
  decimal: ["int", "decimal"],
  money: ["int", "decimal", "money"],
};

/** A value a form is given and cannot send as its field: none for a required
 *  field, a number of another type, a text that is no id, an enum or a value
 *  object of another name.  A form shows no input for it, so nobody could put it
 *  right. */
function unsendableArgument(
  arg: ExprIR,
  expected: TypeIR | undefined,
  sys: DeclaredSystemIR,
): { expected: string; got: string } | undefined {
  if (!expected) return undefined;
  const none = arg.kind === "literal" && arg.lit === "null";
  const written = none ? undefined : argType(arg);
  if (!none && !written) return undefined;
  const absent = none || written?.kind === "optional" || readsMasked(arg, sys);
  const got = none
    ? "null"
    : typeText(
        absent && written!.kind !== "optional" ? { kind: "optional", inner: written! } : written!,
      );
  const wrong = { expected: typeText(expected), got };
  if (absent && expected.kind !== "optional") return wrong;
  if (!written) return undefined;
  return sendsAs(bare(written), bare(expected), arg) ? undefined : wrong;
}

const bare = (t: TypeIR): TypeIR => (t.kind === "optional" ? t.inner : t);

function sendsAs(got: TypeIR, want: TypeIR, arg?: ExprIR): boolean {
  if (want.kind === "array" && got.kind === "array")
    return sendsAs(bare(got.element), bare(want.element));
  if (want.kind === "id" && got.kind === "primitive")
    return got.name === "guid" || (arg?.kind === "literal" && isIdText(String(arg.value)));
  if (want.kind === "primitive" && got.kind === "primitive") {
    const takes = NUMBERS[want.name];
    return !takes || !NUMBERS[got.name] || takes.includes(got.name);
  }
  if ((want.kind === "enum" || want.kind === "valueobject") && got.kind === want.kind)
    return got.name === want.name;
  return true;
}

/** Whether `arg` reads a member its record answers `null` to some callers. */
function readsMasked(arg: ExprIR, sys: DeclaredSystemIR): boolean {
  if (arg.kind !== "member" || arg.receiverType?.kind !== "entity") return false;
  const { name: record, context } = arg.receiverType;
  const home = sys.subdomains.flatMap((sd) => sd.contexts).find((c) => c.name === context);
  const agg = home?.aggregates.find((a) => a.name === record || `${a.name}Response` === record);
  return !!agg && maskedReadPredicates(agg).has(arg.member);
}

function argType(arg: ExprIR): TypeIR | undefined {
  if (arg.kind === "ref") return arg.type;
  if (arg.kind === "member") return arg.memberType;
  if (arg.kind !== "literal") return undefined;
  if (arg.lit === "null" || arg.lit === "now") return undefined;
  return { kind: "primitive", name: arg.lit };
}

/** The write each form of a fixed kind takes, as a refusal says it. */
const FORM_TAKES: Readonly<Record<string, string>> = {
  CreateForm: "the write at an aggregate's create route (`POST /orders`)",
  DestroyForm:
    "the write at an aggregate's destroy route (`DELETE /orders/{id}`) that asks for nothing but the `id`",
  WorkflowForm: "the start of a workflow",
};

export function validatePageCalls(sys: DeclaredSystemIR, diags: LoomDiagnostic[]): void {
  const seen = new Set<string>();
  const once = (d: LoomDiagnostic): void => {
    const key = `${d.code}|${d.message}`;
    if (seen.has(key)) return;
    seen.add(key);
    diags.push(d);
  };
  for (const ui of sys.uis) {
    for (const f of formResultSitesOf(ui)) {
      const bad = !f.bareOperand
        ? "`onResult:` belongs to an `OperationForm` that names an api operation (`OperationForm { SalesApi.shipOrder(id: id), onResult: … }`)"
        : !f.plan
          ? "`onResult:` is `r => match r { <Variant> v => <effect> }`"
          : [
                ...f.plan.arms.filter((a) => !a.effect).map((a) => `the arm for ${a.variant}`),
                ...(f.plan.otherwise && !f.plan.otherwise.effect ? ["the `else` arm"] : []),
              ].length > 0
            ? `a form arm is \`toast(<text>)\`; ${[
                ...f.plan.arms.filter((a) => !a.effect).map((a) => `the arm for ${a.variant}`),
                ...(f.plan.otherwise && !f.plan.otherwise.effect ? ["the `else` arm"] : []),
              ].join(", ")} is neither`
            : undefined;
      const foreign = bad ? [] : (f.plan?.arms ?? []).flatMap(formArmForeignReads);
      const reason =
        bad ??
        (foreign.length > 0
          ? `a form arm runs inside the form, which cannot read ${foreign.map((n) => `'${n}'`).join(", ")}; name only the arm's own value`
          : undefined);
      if (reason) {
        once({
          severity: "error",
          code: "loom.api-call-argument",
          message: diagMessage("loom.api-call-argument#onresult", { site: f.site, reason }),
          source: `${ui.name}/${f.site}`,
        });
      }
    }
    const calls = pageCallsOf(ui, sys);
    const contexts = sys.subdomains.flatMap((s) => s.contexts);
    for (const c of calls) {
      if (c.unroutedProbe) {
        once({
          severity: "error",
          code: "loom.api-call-unrouted-probe",
          message: diagMessage("loom.api-call-unrouted-probe", {
            site: c.site,
            api: c.api,
            operation: c.operation,
          }),
          source: `${ui.name}/${c.site}`,
        });
        continue;
      }
      const internal =
        c.unroutedForm || !c.resolved ? internalOperationNamed(contexts, c.operation) : undefined;
      if (internal) {
        once({
          severity: "error",
          code: "loom.api-call-unknown-operation",
          message: diagMessage("loom.api-call-unknown-operation#internal", {
            site: c.site,
            api: c.api,
            operation: c.operation,
            internal,
          }),
          source: `${ui.name}/${c.site}`,
        });
        continue;
      }
      if (c.unroutedForm) {
        const routes = sys.apis.find((a) => a.name === c.api)?.routes ?? [];
        const named = (reads: boolean): string[] =>
          routes
            .filter((r) => (r.method === "GET") === reads)
            .flatMap((r) => {
              if (r.binding.kind === "send") return [lowerFirst(r.binding.record)];
              const ctx = contexts.find((x) => x.name === routeContext(r));
              const handler = ctx && routeHandlerName(r, ctx);
              return handler ? [lowerFirst(handler)] : [];
            });
        if (named(true).some((n) => (listReadCallName(contexts, n) ?? n) === c.operation)) {
          once({
            severity: "error",
            code: "loom.api-call-argument",
            message: diagMessage("loom.api-call-argument#form-read", {
              form: c.unroutedForm,
              api: c.api,
              operation: c.operation,
            }),
            source: `${ui.name}/${c.site}`,
          });
          continue;
        }
        const nearest = nearestName(c.operation, named(false));
        once({
          severity: "error",
          code: "loom.api-call-unknown-operation",
          message: diagMessage("loom.api-call-unknown-operation#form", {
            form: c.unroutedForm,
            api: c.api,
            operation: c.operation,
            nearest,
          }),
          source: `${ui.name}/${c.site}`,
        });
        continue;
      }
      if (!c.resolved) {
        const listName = listReadCallName(contexts, c.operation);
        once({
          severity: "error",
          code: "loom.api-call-unknown-operation",
          message: listName
            ? diagMessage("loom.api-call-unknown-operation#list-read", {
                site: c.site,
                api: c.api,
                operation: c.operation,
                listName,
              })
            : diagMessage("loom.api-call-unknown-operation", {
                site: c.site,
                api: c.api,
                operation: c.operation,
              }),
          source: `${ui.name}/${c.site}`,
        });
        continue;
      }
      const op = c.resolved.pageApiOp;
      if (!op) continue;
      // `checkOperationFormShape` refuses a read in a form.
      if (c.formRead) continue;
      if (c.wrongForm) {
        const given = callParameters(op, sys).some((p) => p.name === "id") ? "(id: id)" : "";
        once({
          severity: "error",
          code: "loom.api-call-argument",
          message: diagMessage("loom.api-call-argument#form-own-write", {
            form: c.wrongForm,
            takes: FORM_TAKES[c.wrongForm] ?? "another write",
            call: `${c.api}.${c.resolved.name}${given}`,
          }),
          source: `${ui.name}/${c.site}`,
        });
        continue;
      }
      if (op.bare) {
        if (!c.formOperand) {
          once({
            severity: "error",
            code: "loom.api-call-argument",
            message: diagMessage("loom.api-call-argument#bare", {
              site: c.site,
              api: c.api,
              operation: c.operation,
            }),
            source: `${ui.name}/${c.site}`,
          });
          continue;
        }
        // A create named by its own form, with nothing given.
        if (c.resolved.args.length === 0 && op.kind === "create") continue;
      }
      // A link reaches any GET route; a read (`QueryView`, `use`, `match
      // await`) only one that answers a JSON body.  `match await` also sends a
      // write.
      const sent = (c.matched || c.formOperand) && op.method !== "GET";
      const refusal =
        op.kind !== "route"
          ? undefined
          : c.linkOperand
            ? op.method !== "GET"
              ? "method"
              : undefined
            : sent
              ? routeReplyRefusal(op, sys)
              : routeReadRefusal(op, sys);
      if (refusal) {
        once({
          severity: "error",
          code: "loom.api-call-argument",
          message: diagMessage("loom.api-call-argument#route", {
            site: c.site,
            api: c.api,
            operation: c.operation,
            reason: refusal,
          }),
          source: `${ui.name}/${c.site}`,
        });
        continue;
      }
      if (op.kind === "route") {
        // A link sends only a path and a query string, a write a JSON body too:
        // a route that reads a field off a header (or anything else) cannot be
        // reached by one.
        const api = sys.apis.find((a) => a.name === c.api);
        const route = api
          ? pageRouteOperationsOf(
              api.routes,
              sys.subdomains.flatMap((sd) => sd.contexts),
            ).find((r) => r.id === op.operationId)
          : undefined;
        const unlinkable = (route?.params ?? []).filter(
          (p) =>
            p.location !== "path" && p.location !== "query" && !(sent && p.location === "body"),
        );
        if (unlinkable.length > 0) {
          once({
            severity: "error",
            code: "loom.api-call-argument",
            message: diagMessage("loom.api-call-argument#route-unlinkable", {
              sent,
              site: c.site,
              api: c.api,
              operation: c.operation,
              fields: unlinkable.map((p) => p.name).join("', '"),
            }),
            source: `${ui.name}/${c.site}`,
          });
          continue;
        }
      }
      // A page starts its reads and probes when it opens, before a `data:` or a
      // `For` holds the row; a link and a sent write take theirs when used.
      const row =
        op.method.toUpperCase() === "GET" && !c.matched && !c.linkOperand
          ? c.rowArgs?.[0]
          : undefined;
      if (row) {
        once({
          severity: "error",
          code: "loom.api-call-argument",
          message: diagMessage("loom.api-call-argument#row", {
            site: c.site,
            api: c.api,
            operation: c.operation,
            arg: row.arg,
            row: row.row,
          }),
          source: `${ui.name}/${c.site}`,
        });
        continue;
      }
      const spec = callParameters(op, sys);
      const params = spec.map((p) => p.name);
      const list = params.length > 0 ? params.join(", ") : "(none)";
      const names = c.resolved.argNames ?? [];
      const given = new Set<string>();
      c.resolved.args.forEach((_, i) => {
        const n = names[i];
        if (!n) {
          once({
            severity: "error",
            code: "loom.api-call-argument",
            message: diagMessage("loom.api-call-argument#positional", {
              site: c.site,
              api: c.api,
              operation: c.operation,
              params: list,
            }),
            source: `${ui.name}/${c.site}`,
          });
        } else if (!params.includes(n)) {
          once({
            severity: "error",
            code: "loom.api-call-argument",
            message: diagMessage("loom.api-call-argument#unknown", {
              site: c.site,
              api: c.api,
              operation: c.operation,
              arg: n,
              params: list,
              suggestion: params.find((p) => p === controlForWireKey(n)),
            }),
            source: `${ui.name}/${c.site}`,
          });
        } else {
          given.add(n);
          const declared = spec.find((p) => p.name === n)?.type;
          const arg = c.resolved!.args[i]!;
          const values = valuesOf(arg, declared);
          if (values.some(([v, slot]) => heldForUnion(v, slot, sys)))
            once({
              severity: "error",
              code: "loom.api-call-argument",
              message: diagMessage("loom.api-call-argument#held-variant", {
                site: c.site,
                api: c.api,
                operation: c.operation,
                arg: n,
              }),
              source: `${ui.name}/${c.site}`,
            });
          const wrong =
            wrongKindArgument(arg, declared) ??
            values.map(([v, slot]) => wrongRecordArgument(v, slot, sys)).find((w) => w) ??
            (op.bare ? unsendableArgument(arg, declared, sys) : undefined);
          if (wrong)
            once({
              severity: "error",
              code: "loom.api-call-argument",
              message: diagMessage("loom.api-call-argument#wrong-type", {
                site: c.site,
                api: c.api,
                operation: c.operation,
                arg: n,
                expected: n === "id" && op.aggregate ? `${op.aggregate} id` : wrong.expected,
                got: wrong.got,
              }),
              source: `${ui.name}/${c.site}`,
            });
          const other = wrongIdArgument(c.resolved!.args[i]!, op, n, declared, sys);
          if (other) {
            once({
              severity: "error",
              code: "loom.api-call-argument",
              message: diagMessage("loom.api-call-argument#wrong-id", {
                site: c.site,
                api: c.api,
                operation: c.operation,
                arg: n,
                expected: other.expected,
                got: other.got,
              }),
              source: `${ui.name}/${c.site}`,
            });
          }
        }
      });
      // A form asks for what the call leaves out, but an aggregate's operation
      // or destroy is sent to a record's address, which its form has no input for.
      const sentTo =
        op.kind === "operation" || op.kind === "destroy" || c.form === "DestroyForm"
          ? "id"
          : undefined;
      const unnamed = c.resolved.args.some((_, i) => !names[i]);
      for (const p of spec) {
        if (given.has(p.name) || !p.required) continue;
        if (op.bare && (unnamed || p.name !== sentTo)) continue;
        once({
          severity: "error",
          code: "loom.api-call-argument",
          message: op.bare
            ? diagMessage("loom.api-call-argument#form-record", {
                site: c.site,
                form: c.form ?? "OperationForm",
                call: `${c.api}.${c.resolved.name}`,
                inComponent: c.site.startsWith("component "),
                aggregate: op.aggregate || op.destroys || "",
              })
            : diagMessage("loom.api-call-argument#missing", {
                site: c.site,
                api: c.api,
                operation: c.operation,
                arg: p.name,
              }),
          source: `${ui.name}/${c.site}`,
        });
      }
    }
    // A form over an api write that answers `T or E` matches the result.
    for (const f of unmatchedApiFormsOf(ui, sys)) {
      once({
        severity: "error",
        code: "loom.unhandled-result",
        message: diagMessage("loom.unhandled-result#form", {
          site: f.site,
          form: f.form,
          api: f.api,
          operation: f.operation,
          type: f.result,
          errors: f.errors.join(", "),
        }),
        source: `${ui.name}/${f.site}`,
      });
    }
    // A write is sent only by `match await` or a form.  In any other position
    // (bound to a `let`, passed as an argument, read in the body) no renderer
    // sends it.  A `GET` route dropped as a statement is refused alike.
    for (const c of calls) {
      const op = c.resolved?.pageApiOp;
      if (!op || op.bare || c.matched || c.formOperand || c.wrongForm || c.linkOperand) continue;
      const write = op.method.toUpperCase() !== "GET";
      if (!write && !(c.dropped && op.kind === "route")) continue;
      const host = c.site.replace(/ \(.*\)$/, "");
      once({
        severity: "error",
        code: "loom.api-call-unmatched",
        message: diagMessage("loom.api-call-unmatched", {
          site: c.action ? `${host} action '${c.action}'` : host,
          api: c.api,
          operation: c.operation,
        }),
        source: `${ui.name}/${host}`,
      });
    }
    for (const l of pageLinksOf(ui, sys)) {
      if (
        l.href.kind === "call" &&
        l.href.callKind === "page-api-op" &&
        l.href.pageApiOp.kind === "route"
      ) {
        continue;
      }
      once({
        severity: "error",
        code: "loom.api-call-argument",
        message: diagMessage("loom.api-call-argument#href", { site: l.site }),
        source: `${ui.name}/${l.site}`,
      });
    }
  }
}
