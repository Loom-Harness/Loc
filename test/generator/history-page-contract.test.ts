// A page of a row's history and a page of the built-in audit store hold
// different records (`AuditEntry`, the changes; `AuditEntryResponse`, the
// stored row), so the contract names two pages.
//
// The reference document is read as data; the served declaration is a spelling
// no response shows.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/index.js";

const MODEL = `
system S {
  subdomain D { context C has handlers {
    policy { read AuditEntry requires true }
    aggregate Order is changeAudited has crud { code: string }
  } }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node, contexts: [C], resources: [st], serves: A, port: 4100 }
}
language Domain { term Order { plural: Orders } }`;

type Ref = { $ref: string };
const nameOf = (r: Ref): string => r.$ref.split("/").pop() ?? "";

describe("the contract of a paged history", () => {
  it("names the history page apart from the audit store's page", async () => {
    const files = await generateSystemFiles(MODEL);
    const doc = JSON.parse(files.get("contracts/d.openapi.json") ?? "{}");
    const page = (path: string): { name: string; item: string } => {
      const name = nameOf(
        doc.paths[path].get.responses[200].content["application/json"].schema as Ref,
      );
      return { name, item: nameOf(doc.components.schemas[name].properties.items.items as Ref) };
    };
    expect(page("/api/audit_entries/c")).toEqual({
      name: "AuditEntryResponsePaged",
      item: "AuditEntryResponse",
    });
    expect(page("/api/orders/{id}/history")).toEqual({
      name: "AuditEntryHistoryPaged",
      item: "AuditEntry",
    });
  });

  it("is declared under the same name by the served route", async () => {
    const files = await generateSystemFiles(MODEL);
    const routes = files.get("d/a/routes.ts") ?? "";
    const route = routes.slice(routes.indexOf('path: "/orders/{id}/history"'));
    expect(route.slice(0, route.indexOf("async (__c)"))).toContain(
      "schema: AuditEntryHistoryPaged",
    );
  });
});
