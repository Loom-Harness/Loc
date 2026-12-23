// -------------------------------------------------------------------------
// The SHAPE of an e2e api call beside its body: how many arguments it passes
// and the status a `toThrow` names.
//
// The renderer (`src/system/e2e-render.ts`) reads each argument by position and
// sends nothing for the rest, so a surplus argument is dropped: the test sends
// a request its author did not write, and an assertion about the answer holds
// or fails for a reason the test does not name.
//
// Operations and the canonical `destroy` take an options argument, which
// `loom.e2e-call-options` owns; projection reads and routed handlers have their
// own arity codes; request BODIES are `e2e-route-checks.ts`.
// -------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import { UUID_WIRE_PATTERN } from "../../../util/uuid-wire.js";
import type { LoomModel, TestStmtIR } from "../../types/loom-ir.js";
import { eachBody } from "../../util/bodies.js";
import { findWorkflowBySlug } from "../../util/e2e-workflow-accessor.js";
import { apisServedBy, resolveRoutedHandler } from "../../util/routed-handler.js";
import { walkTestStmtExprsDeep } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";
import {
  collectContexts,
  type MagicCall,
  matchMagicCall,
  resolveAggregate,
  routeContractWillReport,
} from "./e2e-route-checks.js";

type Contexts = ReturnType<typeof collectContexts>;

const UUID = new RegExp(UUID_WIRE_PATTERN);

export function validateE2ECallShapes(loom: LoomModel, diags: LoomDiagnostic[]): void {
  eachBody(loom, {}, (body) => {
    if (body.kind !== "e2e-test" || body.form !== "test" || !body.system) return;
    const sys = body.system;
    const target = sys.deployables.find((d) => d.name === body.decl.deployableName);
    if (!target) return;
    const contexts = collectContexts(
      target,
      new Map(sys.subdomains.map((s) => [s.name, s] as const)),
    );
    const apis = apisServedBy(target, sys.apis);
    const source = `${sys.name}/${body.decl.name}`;
    for (const stmt of body.stmts) {
      const calls = apiCalls(stmt);
      for (const call of calls) {
        // A call with no route has no request to be measured against, and a
        // routed handler's arity is its own check.
        if (routeContractWillReport("api", call, contexts, apis)) continue;
        checkCallArguments(call, contexts, apis, source, diags);
      }
      // A ui body's `toThrow(<status>)` is refused whole (`loom.e2e-ui-throw-invalid`).
      if (body.decl.kind === "ui") continue;
      if (stmt.kind === "expect-throws" && stmt.status !== undefined) {
        checkThrowStatus(stmt.status, calls, contexts, source, diags);
      }
    }
  });
}

function apiCalls(stmt: TestStmtIR): MagicCall[] {
  const out: MagicCall[] = [];
  walkTestStmtExprsDeep(stmt, (e) => {
    const call = matchMagicCall(e, "api");
    if (call) out.push(call);
  });
  return out;
}

function checkCallArguments(
  call: MagicCall,
  contexts: Contexts,
  apis: ReturnType<typeof apisServedBy>,
  source: string,
  diags: LoomDiagnostic[],
): void {
  const resolved = resolveAggregate(call.slug, contexts);
  if (!resolved) {
    const wf = findWorkflowBySlug(call.slug, contexts);
    if (!wf) return;
    if (call.verb === "instances") checkArity(call, 0, 0, source, diags);
    if (call.verb === "instance") checkArity(call, 1, 1, source, diags);
    return;
  }
  const { repo } = resolved;
  if (call.verb === "create") {
    checkArity(call, 0, 1, source, diags);
    return;
  }
  if (call.verb === "getById" || (call.verb === "history" && repo?.historyFind)) {
    checkArity(call, 1, 1, source, diags);
    return;
  }
  // `api.<agg>.all(<query>)`, unless a routed handler answers that name.
  if (call.verb === "all" && !resolveRoutedHandler(call.slug, call.verb, contexts, apis)) {
    checkArity(call, 0, 1, source, diags);
  }
}

/** Refuse an argument count outside `min..max`. */
function checkArity(
  call: MagicCall,
  min: number,
  max: number,
  source: string,
  diags: LoomDiagnostic[],
): void {
  if (call.args.length >= min && call.args.length <= max) return;
  diags.push({
    severity: "error",
    code: "loom.e2e-call-arity",
    source,
    message: diagMessage("loom.e2e-call-arity", {
      slug: call.slug,
      verb: call.verb,
      takes: min === max ? `${min}` : `at most ${max}`,
      got: call.args.length,
    }),
  });
}

/** A status the rejection can never carry: one outside the HTTP error range,
 *  or 404 for an id that is not a UUID, which every backend refuses as a
 *  malformed request (422) before it looks anything up. */
function checkThrowStatus(
  status: number,
  calls: readonly MagicCall[],
  contexts: Contexts,
  source: string,
  diags: LoomDiagnostic[],
): void {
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
  for (const call of calls) {
    const id = call.args[0];
    if (id?.kind !== "literal" || id.lit !== "string" || UUID.test(id.value)) continue;
    const agg = resolveAggregate(call.slug, contexts)?.agg;
    if (!agg) continue;
    const takesId =
      ["getById", "destroy", "history"].includes(call.verb) ||
      agg.operations.some((o) => o.visibility === "public" && o.name === call.verb);
    if (!takesId) continue;
    diags.push({
      severity: "error",
      code: "loom.e2e-impossible-status",
      source,
      message: diagMessage("loom.e2e-impossible-status#malformed-id", {
        slug: call.slug,
        verb: call.verb,
        id: id.value,
      }),
    });
  }
}
