import type { Api } from "../../../language/generated/ast.js";
import type { BoundedContext, Page, Ui, Workflow } from "../../api/index.js";
import { defineMacro } from "../../api/index.js";
import {
  pageForWorkflow,
  pagesForWorkflowInstances,
  scaffoldApiOf,
  workflowIsEventTriggeredOnly,
  workflowIsObservable,
} from "./_pages.js";

/** Synthesise the default form page for one workflow.  Leaf of
 * the scaffold-macro family. */
export default defineMacro({
  name: "scaffoldWorkflow",
  target: "ui",
  apiVersion: 1,
  description:
    "Synthesises a Form page for the named workflow.  Leaf of the " +
    "scaffold-macro family — invoked by `scaffoldContext` / " +
    "`scaffoldSubdomain` / `scaffold` for each workflow they cover.",
  params: {
    of: { kind: "ref", of: "Workflow" },
    api: { kind: "refList", of: "Api", default: [] },
  },
  expand({ target, args, facts }) {
    const wf = args.of as Workflow;
    const pages: Page[] = [];
    // An event-triggered-only workflow runs via the in-process dispatch
    // handlers, not an HTTP command — it has no form to submit.
    const form = !workflowIsEventTriggeredOnly(wf);
    const observable = workflowIsObservable(wf);
    if (!form && !observable) return pages;
    const api = scaffoldApiOf(
      target as Ui,
      (args.api as readonly Api[] | undefined) ?? [],
      wf.$container as BoundedContext,
    );
    if (form) pages.push(pageForWorkflow(wf, target as Ui, api));
    // A correlation-bearing workflow also gets read-only instance pages
    // (workflow-instance-visibility.md) — additive, independent of the form.
    if (observable) pages.push(...pagesForWorkflowInstances(wf, target as Ui, api, facts));
    return pages;
  },
});
