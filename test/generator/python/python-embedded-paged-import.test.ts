// ---------------------------------------------------------------------------
// Python / FastAPI backend — a `paged` find on a `shape: embedded` aggregate
// returns the `PagedResult` carrier, so the EMBEDDED repository builder must
// import it exactly as its four siblings do (relational / document /
// event-sourced / port all gate the same line on the emitted body).
//
// It was the one builder that never picked the gate up: the annotation and the
// constructor were both emitted with no import, so every such project failed
// `ruff check` with two × F821 and did not run.  Found by the pairwise compile
// oracle (`versioned-embedded-none-tph-paged-default`), red on `main` for a
// week; recorded as the live half of F13 in
// https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/audits/pairwise-corpus-findings-2026-08.md.
//
// The crossing is independent of inheritance — `embedded × paged` alone
// reproduces it, which is what this fixture pins.
// ---------------------------------------------------------------------------

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { pyFile } from "../../_helpers/python-layout.js";

const source = (read: string) => `
  system Shop {
    subdomain Sales {
      context Ordering {
        aggregate Order shape: embedded {
          label: string
          amount: int = 0
          contains lines: Line[]
          entity Line {
            sku: string
            qty: int
          }
        }
        repository Orders for Order { }
        criterion OrdersByLabel(l: string) of Order = this.label == l
        criterion Labelled(l: string) of Order = this.label == l
        ${read === "paged" ? "queryHandler ListLabelled(l: string): Order paged { let r = Orders.all(Labelled(l))  return r }" : ""}
      }
    }
    api SalesApi from Sales
    storage primarySql { type: postgres }
    resource ordState { for: Ordering, kind: state, use: primarySql }
    deployable api {
      platform: python
      contexts: [Ordering]
      dataSources: [ordState]
      serves: SalesApi
      port: 8081
    }
  }
`;

const repoFor = async (read: string): Promise<string> => {
  const files = await generateSystemFiles(source(read));
  const entry = pyFile(files, "app/db/repositories/order_repository.py");
  expect(entry, "order_repository.py missing").toBeDefined();
  return entry!;
};

describe("python shape: embedded × a paged read", () => {
  it("imports the PagedResult carrier it annotates and constructs", async () => {
    const repo = await repoFor("paged");
    // Both uses are present …
    expect(repo).toContain("-> PagedResult[Order]:");
    expect(repo).toContain("return PagedResult(");
    // … so the import must be too (ruff F821 otherwise).
    expect(repo).toContain("from app.kernel.paging import PagedResult");
  });

  it("does not import it when no read is paged (ruff F401)", async () => {
    const repo = await repoFor("");
    expect(repo).not.toContain("PagedResult");
  });
});
