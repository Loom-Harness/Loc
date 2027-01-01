// Gate for one answer to where a workflow's form goes: the form and the
// generated page object both render `workflowLanding`.  A page object that waits
// for a page the ui does not have never returns.

import { describe, expect, it } from "vitest";
import { workflowLanding } from "../../../src/generator/_frontend/workflow-landing.js";
import { buildWorkflowPageObject } from "../../../src/generator/_frontend/workflow-page-object.js";

const run = { name: "note", resultSegment: "items" };
const routes = (...paths: string[]) => new Map(paths.map((p, i) => [`P${i}`, p]));

describe("workflowLanding", () => {
  it.each([
    [
      "the record's page",
      routes("/items/:id", "/workflows"),
      { kind: "record", route: "/items/:id" },
    ],
    [
      "the record's page at a route of its own",
      new Map([["/items/:id", "/i/:item/open"]]),
      { kind: "record", route: "/i/:item/open" },
    ],
    ["the workflow index without one", routes("/items/new", "/workflows"), { kind: "index" }],
    ["nowhere without either", routes("/note"), { kind: "stay" }],
    ["the record's page on a frozen frontend", undefined, { kind: "record", route: "/items/:id" }],
  ])("is %s", (_name, pageRoutes, landing) => {
    expect(workflowLanding(run, pageRoutes)).toEqual(landing);
  });

  it("has the page object wait for the answer where the form stays", () => {
    const text = buildWorkflowPageObject({
      name: "note",
      params: [],
      scope: { enums: [], valueObjects: [] } as never,
      requestBase: "Note",
      landing: workflowLanding(run, routes("/note")),
    });
    expect(text).toContain("await answered;");
    expect(text).not.toContain("waitForURL");
  });
});
