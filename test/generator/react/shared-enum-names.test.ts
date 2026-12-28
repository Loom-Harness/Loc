// A page of the reference pair (react on shadcn) imports an enum's label function
// and value list from `lib/enums.ts`, and the sort header from
// `lib/sort-header.tsx`.  Import hygiene and the spelling of locals: a booted page
// reads the same with the code written out at every use.
import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

const system = (state = "") => `
  system S {
    subdomain M { context C has handlers {
      enum Status { Open, Closed }
      enum Unused { First, Second }
      aggregate Order is optimisticallyConcurrent, has crud { code: string  status: Status }
    } }
    api A has routes(of: M)
    ui W has pages(of: [A]), home {
      page Board {
        route: "/board"
        state { sortKey: string = ""  sortDir: string = "asc"  ${state} }
        body: Stack {
          Heading { "Board" },
          QueryView { of: A.listOrders(), paged: true, data: rows => Table {
            rows: rows.items, sortKey: sortKey, sortDir: sortDir,
            Column { "Status", o => EnumBadge { o.status }, sortable: true, field: "status" }
          } }
        }
      }
    }
    storage db { type: postgres }
    resource st { for: C, kind: state, use: db }
    deployable api { platform: node, contexts: [C], dataSources: [st], serves: A, port: 3000 }
    deployable web { platform: web design: shadcn, targets: api, ui: W { A: api }, port: 3001 }
  }
  language Domain { term Order { plural: Orders } }
`;

describe("the names a page shares with the others", () => {
  it("are imported, and the shared file holds only what is imported", async () => {
    const files = await generateSystemFiles(system());
    const list = files.get("web/src/pages/orders/list.tsx")!;
    expect(list).toContain('import { statusLabel } from "../../lib/enums";');
    expect(list).toContain("{ statusLabel(row.status) }");
    const form = files.get("web/src/pages/orders/new.tsx")!;
    expect(form).toContain('import { STATUS_VALUES, statusLabel } from "../../lib/enums";');
    expect(form).toContain("STATUS_VALUES.map(");
    const enums = files.get("web/src/lib/enums.ts")!;
    expect(enums).toContain('export const STATUS_VALUES = ["Open", "Closed"];');
    expect(enums).toContain('    Open: t("C.Status.value.Open", "Open"),');
    expect(enums).not.toContain("Unused");
  });

  it("give way to a state cell of the same name", async () => {
    const page = (await generateSystemFiles(system('ariaSort: string = ""'))).get(
      "web/src/pages/board.tsx",
    )!;
    expect(page).toContain(
      'import { SortHeader, ariaSort as ariaSortOf } from "../lib/sort-header";',
    );
    expect(page).toContain('aria-sort={ariaSortOf("status", sortKey, sortDir)}');
  });
});
