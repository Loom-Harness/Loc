// A page's call on an api operation (`SalesApi.shipOrder(carrier: c)`).
//
// Three refusals, each read off the `pageCallsOf` plan fact:
//   - the api routes no operation of that name;
//   - an argument that is positional, names no parameter, or leaves a
//     required parameter out;
//   - the api is not one the page's backend serves (the reach check): a page
//     calls only the operations the apis served by the deployable it is
//     generated against route.

import { diagMessage } from "../../../diagnostics/messages.js";
import { descriptorFor } from "../../../platform/metadata.js";
import {
  formArmForeignReads,
  formResultSitesOf,
  unmatchedApiFormsOf,
} from "../../plan/form-result.js";
import {
  callParameters,
  pageCallsOf,
  pageLinksOf,
  routeReadRefusal,
} from "../../plan/page-calls.js";
import type { DeclaredSystemIR, ExprIR, TypeIR } from "../../types/loom-ir.js";
import { listReadCallName } from "../../util/api-surface.js";
import { pageRouteOperationsOf } from "../../util/route-operations.js";
import { apisServedBy } from "../../util/routed-handler.js";
import { walkStmtsDeep } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";

/** An `X id` passed where the operation takes another aggregate's id: the
 *  operation's own `id`, or a parameter declared `Y id`.  Ids of one
 *  inheritance line are each other's. */
function wrongIdArgument(
  arg: ExprIR,
  op: Extract<ExprIR, { kind: "call"; callKind: "page-api-op" }>["pageApiOp"],
  name: string,
  sys: DeclaredSystemIR,
): { expected: string; got: string } | undefined {
  if (arg.kind !== "ref" && arg.kind !== "member") return undefined;
  const written = arg.kind === "ref" ? arg.type : arg.memberType;
  const got = written?.kind === "optional" ? written.inner : written;
  if (got?.kind !== "id") return undefined;
  const declared = op.params.find((p) => p.name === name)?.type;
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

function typeText(t: TypeIR): string {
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

function argType(arg: ExprIR): TypeIR | undefined {
  if (arg.kind === "ref") return arg.type;
  if (arg.kind === "member") return arg.memberType;
  if (arg.kind !== "literal") return undefined;
  if (arg.lit === "null" || arg.lit === "now") return undefined;
  return { kind: "primitive", name: arg.lit };
}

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
        ? "`onResult:` belongs to an `OperationForm` that names an api operation (`OperationForm { SalesApi.shipOrder, onResult: … }`)"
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
        }
        continue;
      }
      // A link reaches any GET route; a read (`QueryView`, `use`, `match
      // await`) only one that answers a JSON body.
      const refusal =
        op.kind !== "route"
          ? undefined
          : c.linkOperand
            ? op.method !== "GET"
              ? "method"
              : undefined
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
        // A link sends only a path and a query string: a route that reads a
        // field off a header (or anything else) cannot be reached by one.
        const api = sys.apis.find((a) => a.name === c.api);
        const route = api
          ? pageRouteOperationsOf(
              api.routes,
              sys.subdomains.flatMap((sd) => sd.contexts),
            ).find((r) => r.id === op.operationId)
          : undefined;
        const unlinkable = (route?.params ?? []).filter(
          (p) => p.location !== "path" && p.location !== "query",
        );
        if (unlinkable.length > 0) {
          once({
            severity: "error",
            code: "loom.api-call-argument",
            message: diagMessage("loom.api-call-argument#route-unlinkable", {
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
            }),
            source: `${ui.name}/${c.site}`,
          });
        } else {
          given.add(n);
          const wrong = wrongKindArgument(
            c.resolved!.args[i]!,
            spec.find((p) => p.name === n)?.type,
          );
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
          const other = wrongIdArgument(c.resolved!.args[i]!, op, n, sys);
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
      for (const p of spec) {
        if (given.has(p.name) || !p.required) continue;
        once({
          severity: "error",
          code: "loom.api-call-argument",
          message: diagMessage("loom.api-call-argument#missing", {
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
          api: f.api,
          operation: f.operation,
          type: f.result,
          errors: f.errors.join(", "),
        }),
        source: `${ui.name}/${f.site}`,
      });
    }
    // A write is matched: its result is read by `match await`, never dropped.
    for (const host of [
      ...ui.pages.map((p) => ({ site: `page ${p.name}`, actions: p.actions })),
      ...ui.components.map((c) => ({ site: `component ${c.name}`, actions: c.actions })),
    ]) {
      for (const action of host.actions) {
        for (const st of action.body) {
          walkStmtsDeep(st, (n) => {
            if (n.kind !== "expression" || n.expr.kind !== "call") return;
            if (n.expr.callKind !== "page-api-op") return;
            const op = n.expr.pageApiOp;
            if (op.kind === "getById" || op.kind === "find" || op.kind === "gateProbe") return;
            once({
              severity: "error",
              code: "loom.api-call-unmatched",
              message: diagMessage("loom.api-call-unmatched", {
                site: `${host.site} action '${action.name}'`,
                api: op.apiName,
                operation: op.operationId,
              }),
              source: `${ui.name}/${host.site}`,
            });
          });
        }
      }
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
    // Reach: the apis the ui's backend serves.
    const reachable = calls.filter((c) => c.resolved);
    if (reachable.length === 0) continue;
    for (const d of sys.deployables) {
      const selfHosted = !descriptorFor(d.platform).isFrontend;
      const mounts = [d.uiName, ...(d.hostedUiNames ?? [])].includes(ui.name);
      if (!mounts) continue;
      const backend = selfHosted ? d : sys.deployables.find((t) => t.name === d.targetName);
      if (!backend) continue;
      const served = new Set(apisServedBy(backend, sys.apis).map((a) => a.name));
      for (const c of reachable) {
        if (served.has(c.api)) continue;
        once({
          severity: "error",
          code: "loom.api-call-unserved",
          message: diagMessage("loom.api-call-unserved", {
            site: c.site,
            api: c.api,
            operation: c.operation,
            ui: ui.name,
            deployable: d.name,
            backend: backend.name,
            served: [...served].sort().join(", ") || "(none)",
          }),
          source: `${d.name}/${ui.name}`,
        });
      }
    }
  }
}
