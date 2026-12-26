import type { Api } from "../../../language/generated/ast.js";
import type { BoundedContext, Ui, Workflow } from "../../api/index.js";
import { defineMacro } from "../../api/index.js";
import { pagesForWorkflow, scaffoldApiOf } from "./_pages.js";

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
    return pagesForWorkflow(
      wf,
      target as Ui,
      scaffoldApiOf(
        target as Ui,
        (args.api as readonly Api[] | undefined) ?? [],
        wf.$container as BoundedContext,
      ),
      facts,
    );
  },
});
