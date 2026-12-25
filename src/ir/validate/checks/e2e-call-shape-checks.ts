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
import { nearestName } from "../../../util/edit-distance.js";
import { UUID_WIRE_PATTERN } from "../../../util/uuid-wire.js";
import { isRequiredCreateInput } from "../../enrich/wire-projection.js";
import type { LoomModel, TestStmtIR } from "../../types/loom-ir.js";
import { eachBody } from "../../util/bodies.js";
import { canonicalDestroy } from "../../util/canonical-lifecycle.js";
import { findWorkflowBySlug } from "../../util/e2e-workflow-accessor.js";
import { requestRecordFor } from "../../util/handler-contracts.js";
import { writtenPageControls } from "../../util/paged-run.js";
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
      if (body.decl.kind === "ui")
        for (const call of magicCalls(stmt, "ui")) checkUiRow(call, contexts, source, diags);
      const calls = magicCalls(stmt, "api");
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

function magicCalls(stmt: TestStmtIR, root: "api" | "ui"): MagicCall[] {
  const out: MagicCall[] = [];
  walkTestStmtExprsDeep(stmt, (e) => {
    const call = matchMagicCall(e, root);
    if (call) out.push(call);
  });
  return out;
}

/** A page object opens one row's page: `ui.orders.getById()` and an operation's
 *  form name it by their first argument. */
function checkUiRow(
  call: MagicCall,
  contexts: Contexts,
  source: string,
  diags: LoomDiagnostic[],
): void {
  if (call.args.length > 0) return;
  const agg = resolveAggregate(call.slug, contexts)?.agg;
  const onRow =
    call.verb === "getById" ||
    agg?.operations.some((o) => o.visibility === "public" && o.name === call.verb);
  if (agg && onRow) missingRow("ui", call, source, diags);
}

function missingRow(
  root: "api" | "ui",
  call: MagicCall,
  source: string,
  diags: LoomDiagnostic[],
): void {
  diags.push({
    severity: "error",
    code: "loom.e2e-call-arity",
    source,
    message: diagMessage("loom.e2e-call-arity#row", { root, slug: call.slug, verb: call.verb }),
  });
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
    if (!wf) {
      checkRoutedRecords(call, contexts, apis, source, diags);
      return;
    }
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
  // An operation or a destroy acts on one row, named by the first argument.
  const operation = resolved.agg.operations.some(
    (o) => o.visibility === "public" && o.name === call.verb,
  );
  if (operation || (call.verb === "destroy" && canonicalDestroy(resolved.agg))) {
    // A bare `all()` is the list read, also beside an operation of that name.
    if (call.args.length === 0 && call.verb !== "all") missingRow("api", call, source, diags);
    return;
  }
  if (checkRoutedRecords(call, contexts, apis, source, diags)) return;
  if (call.verb === "all") checkArity(call, 0, 1, source, diags);
}

/** The fields of each record sent to a routed handler: every key is a field of
 *  the record, and every required field is sent.  True when the call reaches a
 *  routed handler. */
function checkRoutedRecords(
  call: MagicCall,
  contexts: Contexts,
  apis: ReturnType<typeof apisServedBy>,
  source: string,
  diags: LoomDiagnostic[],
): boolean {
  const routed = resolveRoutedHandler(call.slug, call.verb, contexts, apis);
  if (!routed) return false;
  for (const [i, b] of routed.bindings.entries()) {
    const record = requestRecordFor(b.param.type, routed.context);
    const sent = call.args[i];
    if (!record || sent?.kind !== "object") continue;
    const known = [...record.fields, ...writtenPageControls(routed.handler, routed.context)].map(
      (f) => f.name,
    );
    const unknown = sent.fields.filter((f) => !known.includes(f.name));
    for (const f of unknown)
      diags.push({
        severity: "error",
        code: "loom.e2e-unknown-body-key",
        source,
        message: diagMessage("loom.e2e-unknown-body-key#record", {
          slug: call.slug,
          verb: call.verb,
          key: f.name,
          record: record.name,
          known: known.join(", ") || "(none)",
          suggestion: nearestName(f.name, known),
        }),
      });
    // A misspelled key is also a missing one: report the spelling alone.
    if (unknown.length > 0) continue;
    const missing = record.fields.filter(
      (f) => isRequiredCreateInput(f) && !sent.fields.some((s) => s.name === f.name),
    );
    if (missing.length > 0)
      diags.push({
        severity: "error",
        code: "loom.e2e-missing-required-field",
        source,
        message: diagMessage("loom.e2e-missing-required-field#record", {
          slug: call.slug,
          verb: call.verb,
          record: record.name,
          missing: missing.map((f) => `'${f.name}'`).join(", "),
        }),
      });
  }
  return true;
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
