import { AstUtils } from "langium";
import type { Api, UiMember } from "../../../language/generated/ast.js";
import { type Area, isArea, isPage, isRouteProp } from "../../../language/generated/ast.js";
import { apiSuggestion } from "../../../language/scaffold-api.js";
import type { Aggregate, BoundedContext, Subdomain, Ui, Workflow } from "../../api/index.js";
import { aggregatesIn, defineMacro, originOf, workflowsIn } from "../../api/index.js";
import { defaultFrame } from "./_frame.js";
import {
  homePage,
  scaffoldApiOf,
  workflowIsEventTriggeredOnly,
  workflowsIndexPage,
} from "./_pages.js";

/** Top of the scaffold-macro family: takes any combination of
 * subdomains / contexts / aggregates / workflows, then fans
 * out to the per-element composers (`scaffoldSubdomain`,
 * `scaffoldContext`) and leaves (`scaffoldAggregate`,
 * `scaffoldWorkflow`) via `invokeMacro`.
 *
 * Composability all the way down.  Unfold one level on
 * `has scaffold(subdomains: [Sales])` reveals
 * `has scaffoldSubdomain(of: Sales)`; unfold that to get
 * per-context, per-aggregate macros; unfold a single
 * `scaffoldAggregate` to materialise just its three pages as
 * source so you can customise them while leaving the rest of the
 * UI under the macro.
 *
 * The shared singletons — Home, WorkflowsIndex and the ui's `frame:` —
 * stay as direct emissions here because they're emitted once per
 * UI regardless of what's being scaffolded.  Override-by-name lets
 * the user replace any of them by writing the page explicitly. */
/** The contexts the arguments of a `scaffold(...)` cover. */
function coveredContexts(args: Record<string, unknown>): BoundedContext[] {
  const out: BoundedContext[] = [];
  const add = (c: BoundedContext | undefined): void => {
    if (c && !out.includes(c)) out.push(c);
  };
  for (const m of args.subdomains as readonly Subdomain[]) for (const c of m.contexts ?? []) add(c);
  for (const c of args.contexts as readonly BoundedContext[]) add(c);
  for (const a of args.aggregates as readonly Aggregate[]) add(a.$container as BoundedContext);
  for (const w of args.workflows as readonly Workflow[]) add(w.$container as BoundedContext);
  return out;
}

export default defineMacro({
  name: "scaffold",
  target: "ui",
  apiVersion: 1,
  description:
    "Synthesises default List/Detail/New pages for the listed aggregates and " +
    "form pages for workflows.  Composes via " +
    "`invokeMacro` so unfolding reveals per-element scaffold macros that " +
    "can be drilled into individually.",
  params: {
    aggregates: { kind: "refList", of: "Aggregate" },
    workflows: { kind: "refList", of: "Workflow" },
    contexts: { kind: "refList", of: "BoundedContext" },
    subdomains: { kind: "refList", of: "Subdomain" },
    api: { kind: "refList", of: "Api", default: [] },
  },
  expand({ target, args, invokeMacro, error, facts }) {
    const out: unknown[] = [];
    const apis = (args.api as readonly Api[] | undefined) ?? [];
    const apiArg = apis.length > 0 ? { api: apis } : {};
    const covered = coveredContexts(args);
    scaffoldApiOf(
      target as Ui,
      apis,
      undefined,
      error,
      undefined,
      undefined,
      apiSuggestion(AstUtils.findRootNode(target as Ui), covered),
    );

    for (const m of args.subdomains as readonly Subdomain[]) {
      out.push(...invokeMacro("scaffoldSubdomain", { target, args: { of: m, ...apiArg } }));
    }
    for (const c of args.contexts as readonly BoundedContext[]) {
      out.push(...invokeMacro("scaffoldContext", { target, args: { of: c, ...apiArg } }));
    }
    for (const a of args.aggregates as readonly Aggregate[]) {
      out.push(...invokeMacro("scaffoldAggregate", { target, args: { of: a, ...apiArg } }));
    }
    for (const w of args.workflows as readonly Workflow[]) {
      out.push(...invokeMacro("scaffoldWorkflow", { target, args: { of: w, ...apiArg } }));
    }

    // Shared singleton dashboard pages.  These are ordinary scaffold pages now:
    // each macro builds its full body inline from the gathered inventory (no
    // deferred sentinel).  The inventory is everything this `scaffold` covers —
    // its direct ref-list args plus the aggregates/workflows inside any
    // scaffolded contexts/subdomains.
    const subdomains = args.subdomains as readonly Subdomain[];
    const contexts = args.contexts as readonly BoundedContext[];
    const allAggregates = [
      ...(args.aggregates as readonly Aggregate[]),
      ...contexts.flatMap((c) => aggregatesIn(c)),
      ...subdomains.flatMap((m) => aggregatesIn(m)),
    ];
    const allWorkflows = [
      ...(args.workflows as readonly Workflow[]),
      ...contexts.flatMap((c) => workflowsIn(c)),
      ...subdomains.flatMap((m) => workflowsIn(m)),
    ];
    // An aggregate or workflow no listed api routes would be read by name, which the reference
    // pair does not render: refused here, once per declaration.
    for (const agg of allAggregates) {
      if (!agg.isAbstract) {
        scaffoldApiOf(
          target as Ui,
          apis,
          agg.$container as BoundedContext,
          undefined,
          agg.name,
          error,
          apiSuggestion(AstUtils.findRootNode(target as Ui), [agg.$container as BoundedContext]),
        );
      }
    }
    // Gate Home on the args (not the expanded inventory) so a `scaffold` over an
    // empty context still gets a landing page, matching prior behaviour.
    const hasAnyWork =
      subdomains.length +
        contexts.length +
        (args.aggregates as readonly Aggregate[]).length +
        (args.workflows as readonly Workflow[]).length >
      0;
    // A ui that already routes its own page at `/` (under any name, in any
    // area) owns the landing page: synthesising Home too would put two routes
    // at `/` (Vue/Angular) or an unrouted `home.tsx` (React) — M-T1.36 F2.
    // Override-by-NAME (`page Home { … }`) is the expander's job; this is its
    // override-by-ROUTE twin.
    if (hasAnyWork && !declaresRootPage((target as Ui).members)) {
      out.push(
        homePage(
          {
            aggregates: allAggregates.length,
            // The Home "N workflows" card counts only command-surfaced workflows
            // (an event-triggered-only saga has no `/workflows/<wf>` route).
            workflows: allWorkflows.filter((w) => !workflowIsEventTriggeredOnly(w)).length,
          },
          // Home grows a KPI row per aggregate whose context carries a dashboard
          // projection — the numbers come from the database, not from a
          // client-side fold over one page of rows (M-T1.3).
          allAggregates,
          target as Ui,
          (agg) => scaffoldApiOf(target as Ui, apis, agg.$container as BoundedContext),
        ),
      );
    }
    // The WorkflowsIndex singleton (and its menu link) is emitted only when at
    // least one command-surfaced workflow exists — a context of purely
    // event-triggered sagas would otherwise produce an empty index linking
    // nowhere.  Its cards list ONLY the command-surfaced workflows: each card's
    // "Run →" targets `/workflows/<wf>`, the run form `scaffoldWorkflow` emits
    // only for a command-startable workflow, so an event-only saga's card would
    // link to a page that does not exist (claims D12).  The saga keeps its
    // instance list/detail pages and their nav entry.
    const runnable = allWorkflows.filter((w) => !workflowIsEventTriggeredOnly(w));
    if (runnable.length > 0) {
      out.push(workflowsIndexPage(runnable));
    }

    if (hasAnyWork) {
      out.push(...defaultFrame(target as Ui, out as UiMember[], { apis, facts }));
    }

    return out as never[];
  },
});

/** True when a user-declared page (top level or inside any `area`) routes at
 *  `/`.  Routes are absolute, so an area does not re-prefix them.  A
 *  macro-synthesised page (it carries an origin token — e.g. this macro's own
 *  `Home`, already spliced in by an earlier expansion pass) is not a user
 *  declaration and never suppresses the landing page. */
export function declaresRootPage(
  members: readonly (Ui["members"][number] | Area["members"][number])[],
): boolean {
  return members.some((m) => {
    if (isArea(m)) return declaresRootPage(m.members);
    if (!isPage(m) || originOf(m)) return false;
    return m.props.some((p) => isRouteProp(p) && (p.value === "/" || p.value === ""));
  });
}
