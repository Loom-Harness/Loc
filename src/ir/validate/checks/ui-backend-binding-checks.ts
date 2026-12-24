// -------------------------------------------------------------------------
// UI ↔ backend wiring gates.
//
// A frontend deployable names ONE backend in `targets:`, and that is what its
// generated surface is built from: enrichment copies the target's
// `contextNames` onto the frontend so the page emitter has every served
// aggregate's wire shape in scope, and the emitted client reads ONE
// `API_BASE_URL`.
//
// A `ui` may nevertheless declare several api parameters and bind each to a
// different backend (`ui: U { O: apiOne, T: apiTwo }`).  That parses, binds,
// and type-checks in the model — and then the two halves disagree: only the
// `targets:` backend's aggregates reach the emitter, so a page reading the
// second handle imports an api module that is never written
// (`TS2307: Cannot find module '../api/beta'`) while compose bakes a single
// `VITE_API_BASE_URL` pointing at the first backend.  `0 error(s), 0
// warning(s)`, 101 files, a frontend that does not build.
//
// Until per-handle clients and base URLs land, the honest answer is to refuse
// the combination rather than emit a bundle whose requests go to a backend
// that does not serve them.  Refusing costs nothing today: the shape does not
// compile, so no working model can be relying on it.
// -------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import { descriptorFor } from "../../../platform/metadata.js";
import { API_BASE_PATH } from "../../../util/api-base.js";
import { createRequestRecord } from "../../plan/create-request.js";
import { derivedSurfaceOf } from "../../plan/derived-surface.js";
import { workflowRequestParams } from "../../plan/workflow-request.js";
import type {
  ActionIR,
  BoundedContextIR,
  DeclaredSystemIR,
  DeployableIR,
  DerivedIR,
  ExprIR,
  StateFieldIR,
  TypeIR,
} from "../../types/loom-ir.js";
import { aggregateSegment } from "../../util/api-surface.js";
import { apisServedBy } from "../../util/routed-handler.js";
import { walkExprDeep, walkStmtExprsDeep } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";

export function validateUiBackendBindings(sys: DeclaredSystemIR, diags: LoomDiagnostic[]): void {
  for (const d of sys.deployables) {
    const bindings = d.uiBindings ?? [];
    if (bindings.length < 2) continue;
    // Several handles onto the SAME backend is the ordinary case (one contract
    // per subdomain, one service serving them all) and is fully supported —
    // only a genuine fan-out across distinct deployables is the unsupported
    // shape.
    const sources = [...new Set(bindings.map((b) => b.sourceDeployableName))].sort();
    if (sources.length < 2) continue;
    // Deterministic, and it names the handles the author wrote rather than
    // just the backends, because the handle is what they would edit.
    const pairs = bindings
      .slice()
      .sort((a, b) => a.paramName.localeCompare(b.paramName))
      .map((b) => `${b.paramName} → ${b.sourceDeployableName}`)
      .join(", ");
    diags.push({
      severity: "error",
      code: "loom.ui-multi-backend-unsupported",
      message: diagMessage("loom.ui-multi-backend-unsupported", {
        dName: d.name,
        uiName: d.uiName ?? "(none)",
        pairs,
        targetName: d.targetName ?? "(none)",
        count: sources.length,
      }),
      source: `${d.name}/${d.uiName ?? "ui"}`,
      origin: d.origin,
    });
  }
}

// -------------------------------------------------------------------------
// A ui page reading an aggregate its `targets:` backend does not serve.
//
// The same one-backend fact from the other side.  Enrichment narrows a
// frontend's `contextNames` to its `targets:` backend's, and every frontend
// emitter builds its api modules and hooks from that narrowed set.  A page
// that reads an aggregate from any OTHER context — most often because
// `has scaffold(subdomains: [A, B])` selected a subdomain the target does
// not serve — therefore reached the walker with nothing to bind to:
//
//   - with no api handle, `Task.all` fell through the api-hook detector and
//     `generate` failed on the generated page (`loom.method-call-unresolved-
//     receiver web/src/pages/tasks/list.tsx:24`), naming neither the `.ddd`
//     scaffold nor `targets:`;
//   - with one handle bound (`ui: Web { Notes: api }`), the scaffold routed
//     `Notes.Task.all` through it, `generate` exited 0, and the page imported
//     `../../api/task` — a module never written (TS2307 at build time).
//
// `parse` reported 0 errors both times.  This check makes it a phase-⑦ error
// naming the ui, the subdomain and the `targets:` deployable, once per
// (frontend, ui, unserved context).  It reads ONLY what the emitter binds an
// api read to: a bare aggregate ref (`Task.all`, `CreateForm { of: Task }`) or
// a handle-rooted one (`Notes.Task.all`).  Locals, params and lambda bindings
// lower to other `refKind`s and never match.  (The handle-rooted arm is a
// belt: a HAND-WRITTEN `Notes.Task` is already refused at phase ④ — "Aggregate
// 'Task' not found in api 'NotesApi'" — and today's scaffold pages always carry
// a bare `Task` ref beside the handle-rooted read, which the first arm sees.)
// -------------------------------------------------------------------------

/** Whether `server` serves the list read of aggregate `name`: it mounts the
 *  derived routes of its context, or a served api writes `GET /<aggregate>`. */
function listRouted(
  server: DeployableIR,
  sys: DeclaredSystemIR,
  context: string,
  name: string,
): boolean {
  if (derivedSurfaceOf(server, sys, context).mounted) return true;
  const path = `/${aggregateSegment(name)}`;
  return apisServedBy(server, sys.apis).some((api) =>
    api.routes.some((r) => r.method.toUpperCase() === "GET" && r.path === path),
  );
}

/** The aggregates whose rows the form `call` renders a picker over: one per
 *  `<X> id` (or list of them) its request takes. */
function pickerTargets(
  call: Extract<ExprIR, { kind: "call" }>,
  contexts: readonly BoundedContextIR[],
): { target: string; form: string }[] {
  const named = (arg: string, at: number): string | undefined => {
    const i = call.argNames?.indexOf(arg) ?? -1;
    const e = i >= 0 ? call.args[i] : call.args[at];
    return e?.kind === "ref" ? e.name : undefined;
  };
  let form: string;
  let types: readonly TypeIR[] = [];
  if (call.name === "WorkflowForm") {
    const name = named("runs", 0);
    const ctx = contexts.find((c) => c.workflows.some((w) => w.name === name));
    const wf = ctx?.workflows.find((w) => w.name === name);
    if (!ctx || !wf) return [];
    form = `WorkflowForm { runs: ${wf.name} }`;
    types = workflowRequestParams(wf, ctx).map((p) => p.type);
  } else if (call.name === "OperationForm" && call.args[0]?.kind === "call") {
    // `OperationForm { SalesApi.shipOrder }`: the operand carries its request.
    const operand = call.args[0];
    if (operand.callKind !== "page-api-op") return [];
    form = `OperationForm { ${operand.pageApiOp.apiName}.${operand.name} }`;
    types = operand.pageApiOp.params.filter((p) => p.location === "body").map((p) => p.type);
  } else if (call.name === "CreateForm" || call.name === "OperationForm") {
    const name = named("of", 0);
    const ctx = contexts.find((c) => c.aggregates.some((a) => a.name === name));
    const agg = ctx?.aggregates.find((a) => a.name === name);
    if (!ctx || !agg) return [];
    if (call.name === "CreateForm") {
      form = `CreateForm { of: ${agg.name} }`;
      types = createRequestRecord(ctx.payloads, agg)?.fields.map((f) => f.type) ?? [];
    } else {
      const opName = named("op", 1);
      const op = agg.operations.find((o) => o.name === opName);
      form = `OperationForm { of: ${agg.name}, op: ${opName} }`;
      types = op?.params.map((p) => p.type) ?? [];
    }
  } else return [];
  const aggregates = new Set(contexts.flatMap((c) => c.aggregates.map((a) => a.name)));
  const targetOf = (t: TypeIR): string | undefined => {
    if (t.kind === "optional") return targetOf(t.inner);
    if (t.kind === "array") return targetOf(t.element);
    return t.kind === "id" && aggregates.has(t.targetName) ? t.targetName : undefined;
  };
  return types.flatMap((t) => {
    const target = targetOf(t);
    return target ? [{ target, form }] : [];
  });
}

interface ScannedBody {
  state: StateFieldIR[];
  derived: DerivedIR[];
  actions: ActionIR[];
  body?: ExprIR;
  title?: ExprIR;
}

export function validateUiReadsServed(sys: DeclaredSystemIR, diags: LoomDiagnostic[]): void {
  // aggregate name → every context (and its subdomain) that declares it,
  // within this system.  Two contexts on separate backends may share a name.
  const owners = new Map<string, { ctx: string; subdomain: string }[]>();
  const contexts = sys.subdomains.flatMap((sd) => sd.contexts);
  for (const sd of sys.subdomains) {
    for (const c of sd.contexts) {
      for (const a of c.aggregates) {
        owners.set(a.name, [...(owners.get(a.name) ?? []), { ctx: c.name, subdomain: sd.name }]);
      }
    }
  }
  for (const d of sys.deployables) {
    // A frontend reads through its `targets:` backend; a backend that mounts
    // a ui itself (`ui: X { … }` on a fullstack deployable — HEEx LiveView,
    // or a static bundle served beside the api) reads through its OWN
    // contexts.  Either way only those contexts' aggregates have a client or
    // a context function for a page to call.
    const selfHosted = !descriptorFor(d.platform).isFrontend;
    if (!selfHosted && !d.targetName) continue;
    if (selfHosted && !d.uiName) continue;
    // A self-hosted ui whose api handles bind ANOTHER deployable reads
    // through that backend too — not judged here.
    if (selfHosted && d.uiBindings.some((b) => b.sourceDeployableName !== d.name)) continue;
    const target = selfHosted ? d : sys.deployables.find((t) => t.name === d.targetName);
    // An unknown `targets:` is refused elsewhere; nothing to compare against.
    if (!target) continue;
    const served = new Set(d.contextNames);
    // A form's aggregate is the served context's where another shares its name.
    const servedFirst = [...contexts].sort(
      (a, z) => Number(served.has(z.name)) - Number(served.has(a.name)),
    );
    const uiNames = [...new Set([d.uiName, ...(d.hostedUiNames ?? [])])].filter(
      (n): n is string => !!n,
    );
    for (const uiName of uiNames) {
      const ui = sys.uis.find((u) => u.name === uiName);
      if (!ui) continue;
      const handles = new Set(ui.apiParams.map((p) => p.name));
      // unserved context → the subdomain, the aggregates read, and where.
      const misses = new Map<
        string,
        { subdomain: string; aggregates: Set<string>; sites: Set<string> }
      >();
      // A hosted context whose derived surface no served api mounts: the
      // aggregate has a client here and no route on the backend.
      const unrouted = new Map<string, { subdomain: string; aggregates: Set<string> }>();
      const note = (aggName: string, site: string): void => {
        const declared = owners.get(aggName) ?? [];
        // A served context's declaration is the one the client binds.
        const bound = declared.find((c) => served.has(c.ctx));
        if (bound) {
          if (selfHosted || derivedSurfaceOf(target, sys, bound.ctx).mounted) return;
          const u = unrouted.get(bound.ctx) ?? {
            subdomain: bound.subdomain,
            aggregates: new Set<string>(),
          };
          u.aggregates.add(aggName);
          unrouted.set(bound.ctx, u);
          return;
        }
        const o = declared.at(-1);
        if (!o) return;
        const m = misses.get(o.ctx) ?? {
          subdomain: o.subdomain,
          aggregates: new Set<string>(),
          sites: new Set<string>(),
        };
        m.aggregates.add(aggName);
        m.sites.add(site);
        misses.set(o.ctx, m);
      };
      // aggregate a form's picker lists → where no route serves that list.
      const unlisted = new Map<string, { subdomain: string; forms: Set<string> }>();
      const notePickers = (call: ExprIR): void => {
        if (call.kind !== "call") return;
        for (const { target: aggName, form } of pickerTargets(call, servedFirst)) {
          // An unserved context is the reads' complaint; a self-hosted ui
          // calls no route.
          const o = owners.get(aggName)?.find((c) => served.has(c.ctx));
          if (!o || selfHosted || listRouted(target, sys, o.ctx, aggName)) continue;
          const u = unlisted.get(aggName) ?? { subdomain: o.subdomain, forms: new Set<string>() };
          u.forms.add(form);
          unlisted.set(aggName, u);
        }
      };
      const scan = (site: string, s: ScannedBody): void => {
        const visit = (e: ExprIR): void => {
          notePickers(e);
          if (e.kind === "ref") {
            if (e.refKind === "unknown") note(e.name, site);
            return;
          }
          if (
            e.kind === "member" &&
            e.receiver.kind === "ref" &&
            e.receiver.refKind === "unknown" &&
            handles.has(e.receiver.name)
          ) {
            note(e.member, site);
          }
        };
        walkExprDeep(s.title, visit);
        for (const f of s.state) walkExprDeep(f.init, visit);
        for (const dv of s.derived) walkExprDeep(dv.expr, visit);
        for (const a of s.actions) for (const st of a.body) walkStmtExprsDeep(st, visit);
        walkExprDeep(s.body, visit);
      };
      for (const p of ui.pages) scan(p.route ? `page ${p.name} (${p.route})` : `page ${p.name}`, p);
      for (const c of ui.components) scan(`component ${c.name}`, c);
      for (const [ctx, u] of [...unrouted].sort(([a], [b]) => a.localeCompare(b))) {
        const covering = sys.apis
          .filter((api) => derivedSurfaceOf({ serves: [api.name] }, sys, ctx).mounted)
          .map((api) => api.name);
        diags.push({
          severity: "error",
          code: "loom.ui-aggregate-unserved",
          message: diagMessage("loom.ui-aggregate-unserved#no-route", {
            uiName,
            dName: d.name,
            targetName: target.name,
            subdomain: u.subdomain,
            aggregates: [...u.aggregates].sort().join(", "),
            api: covering[0] ?? `${u.subdomain}Api`,
            declared: covering.length > 0,
          }),
          source: `${d.name}/${uiName}`,
          origin: d.origin,
        });
      }
      for (const [aggregate, u] of [...unlisted].sort(([a], [b]) => a.localeCompare(b))) {
        diags.push({
          severity: "error",
          code: "loom.ui-aggregate-unserved",
          message: diagMessage("loom.ui-aggregate-unserved#picker", {
            uiName,
            dName: d.name,
            targetName: target.name,
            forms: [...u.forms].sort().join(", "),
            aggregate,
            path: `${API_BASE_PATH}/${aggregateSegment(aggregate)}`,
            subdomain: u.subdomain,
          }),
          source: `${d.name}/${uiName}`,
          origin: d.origin,
        });
      }
      for (const [ctx, m] of [...misses].sort(([a], [b]) => a.localeCompare(b))) {
        const aggregates = [...m.aggregates].sort().join(", ");
        const sites = [...m.sites].sort().join(", ");
        const servedList = [...served].sort().join(", ") || "(none)";
        diags.push({
          severity: "error",
          code: "loom.ui-aggregate-unserved",
          message: selfHosted
            ? diagMessage("loom.ui-aggregate-unserved#self-hosted", {
                uiName,
                dName: d.name,
                subdomain: m.subdomain,
                ctx,
                aggregates,
                sites,
                served: servedList,
              })
            : diagMessage("loom.ui-aggregate-unserved", {
                uiName,
                dName: d.name,
                targetName: target.name,
                subdomain: m.subdomain,
                ctx,
                aggregates,
                sites,
                served: servedList,
              }),
          source: `${d.name}/${uiName}`,
        });
      }
    }
  }
}
