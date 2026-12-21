import type { Api } from "../../../language/generated/ast.js";
import type { Page, Ui, Workflow } from "../../api/index.js";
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
    api: { kind: "ref", of: "Api", optional: true },
  },
  expand({ target, args }) {
    const wf = args.of as Workflow;
    const pages: Page[] = [];
    // An event-triggered-only workflow runs via the in-process dispatch
    // handlers, not an HTTP command — it has no form to submit.
    if (!workflowIsEventTriggeredOnly(wf)) pages.push(pageForWorkflow(wf));
    // A correlation-bearing workflow also gets read-only instance pages
    // (workflow-instance-visibility.md) — additive, independent of the form.
    if (workflowIsObservable(wf))
      pages.push(
        ...pagesForWorkflowInstances(wf, scaffoldApiOf(target as Ui, args.api as Api | undefined)),
      );
    return pages;
  },
});
