// The calls a `test e2e` body makes on a ui (`ui.orders.create({ … })`).
//
// The generated page objects (`src/system/ui-e2e-render.ts`) address three
// things on an aggregate — its New page (`create`), its detail page (`getById`)
// and the button of each public operation — and each workflow's form under the
// reserved `ui.workflows`.  A call outside them drives nothing.

import { diagMessage } from "../../../diagnostics/messages.js";
import { lowerFirst, plural, snake } from "../../../util/naming.js";
import { routeSegmentFor } from "../../../util/storage-names.js";
import { internalActionOf } from "../../plan/internal-command.js";
import type { AggregateIR, BoundedContextIR, ExprIR, LoomModel } from "../../types/loom-ir.js";
import { eachBody } from "../../util/bodies.js";
import { emitsRestCreate } from "../../util/canonical-lifecycle.js";
import { testView } from "../../util/tenancy-view.js";
import { walkTestStmtExprsDeep } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";

export function validateE2EUiCalls(loom: LoomModel, diags: LoomDiagnostic[]): void {
  eachBody(loom, {}, (body) => {
    if (body.kind !== "e2e-test" || body.form !== "test" || !body.system) return;
    if (body.decl.kind !== "ui") return;
    const sys = testView(body.system, body.decl);
    const target = sys.deployables.find((d) => d.name === body.decl.deployableName);
    if (!target) return;
    const contexts = sys.subdomains
      .flatMap((s) => s.contexts)
      .filter((c) => target.contextNames.includes(c.name));
    const source = `${sys.name}/${body.decl.name}`;
    for (const s of body.stmts) {
      walkTestStmtExprsDeep(s, (e) => checkUiCall(e, contexts, source, diags));
    }
  });
}

const isUiRoot = (e: ExprIR): boolean => e.kind === "ref" && e.name === "ui";

function checkUiCall(
  e: ExprIR,
  contexts: readonly BoundedContextIR[],
  source: string,
  diags: LoomDiagnostic[],
): void {
  if (e.kind === "member" || e.kind === "method-call") checkReadOffCall(e, source, diags);
  if (e.kind !== "method-call") return;
  const verb = e.member;
  if (isUiRoot(e.receiver)) {
    diags.push({
      severity: "error",
      code: "loom.e2e-unaddressable-call",
      source,
      message: diagMessage("loom.e2e-unaddressable-call", { method: verb }),
    });
    return;
  }
  if (e.receiver.kind !== "member" || !isUiRoot(e.receiver.receiver)) return;
  const slug = e.receiver.member;
  if (slug === "workflows") {
    const workflows = contexts.flatMap((c) => c.workflows);
    if (workflows.some((w) => lowerFirst(w.name) === verb || snake(w.name) === verb)) return;
    diags.push({
      severity: "error",
      code: "loom.e2e-unknown-workflow",
      source,
      message: diagMessage("loom.e2e-unknown-workflow", {
        method: verb,
        known:
          workflows
            .map((w) => lowerFirst(w.name))
            .sort()
            .join(", ") || "(none)",
      }),
    });
    return;
  }
  const agg = aggregateBySlug(slug, contexts);
  if (!agg) {
    diags.push({
      severity: "error",
      code: "loom.e2e-unknown-aggregate",
      source,
      message: diagMessage("loom.e2e-unknown-aggregate", {
        slug,
        known:
          contexts
            .flatMap((c) => c.aggregates.map((a) => routeSegmentFor(a.name)))
            .sort()
            .join(", ") || "(none)",
      }),
    });
    return;
  }
  const internal = internalActionOf(agg, verb);
  if (internal) {
    diags.push({
      severity: "error",
      code: "loom.e2e-unrouted-verb",
      source,
      message: diagMessage("loom.e2e-unrouted-verb#internal", { slug, verb, internal }),
    });
    return;
  }
  const operations = agg.operations.filter((o) => o.visibility === "public").map((o) => o.name);
  const creates = emitsRestCreate(agg);
  if (verb === "create") {
    if (creates) return;
    diags.push({
      severity: "error",
      code: "loom.e2e-unrouted-verb",
      source,
      message: diagMessage("loom.e2e-unrouted-verb#create", { slug, aggregate: agg.name }),
    });
    return;
  }
  if (verb !== "getById" && !operations.includes(verb)) {
    diags.push({
      severity: "error",
      code: "loom.e2e-unrouted-verb",
      source,
      message: diagMessage("loom.e2e-unrouted-verb#ui-verb", {
        slug,
        verb,
        known: [...(creates ? ["create"] : []), "getById", ...operations].join(", "),
      }),
    });
    return;
  }
  // A page object opens one row's page, named by the first argument.
  if (e.args.length > 0) return;
  diags.push({
    severity: "error",
    code: "loom.e2e-call-arity",
    source,
    message: diagMessage("loom.e2e-call-arity#row", { slug, verb }),
  });
}

/** `ui.bills.getById(b).note`: the call walks pages and the test waits for it, so what it
 *  opens is read through the `let` that holds it. */
function checkReadOffCall(
  read: Extract<ExprIR, { kind: "member" | "method-call" }>,
  source: string,
  diags: LoomDiagnostic[],
): void {
  if (read.kind === "method-call" && read.isIntrinsicMatcher) return;
  const call = read.receiver.kind === "paren" ? read.receiver.inner : read.receiver;
  if (call.kind !== "method-call" || call.receiver.kind !== "member") return;
  if (!isUiRoot(call.receiver.receiver)) return;
  const slug = call.receiver.member;
  diags.push({
    severity: "error",
    code: "loom.e2e-ui-read-unbound",
    source,
    message: diagMessage("loom.e2e-ui-read-unbound", {
      slug: slug === "workflows" ? "<aggregate>" : slug,
      call: `ui.${slug}.${call.member}`,
      member: read.member,
      opens: slug !== "workflows" && (call.member === "getById" || call.member === "create"),
    }),
  });
}

function aggregateBySlug(
  slug: string,
  contexts: readonly BoundedContextIR[],
): AggregateIR | undefined {
  return contexts
    .flatMap((c) => c.aggregates)
    .find((a) =>
      [lowerFirst(a.name), routeSegmentFor(a.name), lowerFirst(plural(a.name))].includes(slug),
    );
}
