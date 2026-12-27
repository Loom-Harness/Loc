import { beforeEach, describe, expect, it } from "vitest";
import type { Aggregate } from "../../src/language/generated/ast.js";
import { printExpr } from "../../src/language/print/print-expr.js";
import type { ScaffoldColumn } from "../../src/macros/stdlib/scaffold/_body-builders.js";
import {
  listShapeForAggregate,
  scaffoldDetails,
  scaffoldHome,
  scaffoldInstanceDetails,
  scaffoldInstanceList,
  scaffoldList,
  scaffoldNewForm,
  scaffoldOperations,
  scaffoldWorkflowForm,
  scalarColumnsForAggregate,
} from "../../src/macros/stdlib/scaffold/_body-builders.js";
import type { SiteLinks } from "../../src/macros/stdlib/scaffold/_links.js";
import { setDeclaredPlurals } from "../../src/util/naming.js";
import { parseRawResult } from "../_helpers/index.js";
import { parseString } from "../_helpers/parse.js";
import { withPlurals } from "../_helpers/plurals.js";

// A plain-text column — the common case in the print/re-parse checks below.
// `serverSortable` — a plain required string is on the server's `?sort=`
// whitelist, so the server-paged list marks it `sortable:` (M-T1.36 F4).
const text = (name: string): ScaffoldColumn => ({
  name,
  kind: { tag: "text" },
  serverSortable: true,
});

/** The links of a host that keeps paths: `scaffold-links.test.ts` has the typed ones. */
const links: SiteLinks = {
  to: (_path, value) => ({ name: "to", value }),
  home: (value) => ({ name: "to", value }),
  workflows: (value) => ({ name: "to", value }),
};

/** Collapse the printer's wrapped argument lists back to their one-line form.
 *  These assertions are about WHAT a builder emits, not where the line happened
 *  to break — and the wrap budget is indent-aware (2026-07 unfold review), so a
 *  deeply-nested call wraps at a narrower width than a shallow one. */
const flat = (s: string): string =>
  s
    .replace(/\(\s*\n\s*/g, "(")
    .replace(/,\s*\n\s*/g, ", ")
    .replace(/\s*\n\s*\)/g, ")")
    .replace(/\{\s*\n\s*/g, "{ ")
    .replace(/\s*\n\s*\}/g, " }");

const observable = `
    system S {
      context C {
        aggregate Order is optimisticallyConcurrent { subject: string }
        enum FulfillmentStatus { Pending, Shipped }
        workflow Fulfillment {
          orderId: Order id
          status: FulfillmentStatus
          create(o: Order id) { let x = 1 }
        }
      }
    }`;

// ---------------------------------------------------------------------------
// Phase 1 of https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/proposals/unfoldable-page-scaffolding.md — the macro-layer
// (AST→AST) scaffolders produce printable, re-parseable `.ddd` source from AST
// data alone — this is the whole scaffold body path: `scaffoldList` scaffolds
// a list, `scaffoldNewForm` scaffolds a new-form, and each returns real AST.
// ---------------------------------------------------------------------------

const inPage = (body: string): string =>
  `system S {
    context C {
      aggregate Order is optimisticallyConcurrent { reference: string  status: string }
    }
    ui U { page P { route: "/p" body: ${body} } }
  }`;

describe("scaffold body-builders — AST → printable source", () => {
  // The builders spell routes and testids from the installed dictionary.
  beforeEach(() =>
    setDeclaredPlurals(
      new Map([
        ["Order", "Orders"],
        ["Category", "Categories"],
      ]),
    ),
  );

  it("scaffoldNewForm scaffolds the create-page body", () => {
    const src = printExpr(scaffoldNewForm("Order", links));
    expect(src).toContain("Stack {");
    expect(flat(src)).toContain(
      'Breadcrumbs { Anchor { "Home", to: "/" }, Anchor { plural(Order), to: "/orders" }, Text { "New" } }',
    );
    expect(src).toContain('Heading { "Create order", level: 2 }');
    expect(src).toContain('Card { CreateForm { of: Order, testid: "orders-new" } }');
    expect(src).toContain('testid: "orders-new-page"');
    expect(
      parseRawResult(withPlurals(inPage(src)))
        .parserErrors.map((e) => e.message)
        .join("\n"),
    ).toBe("");
  });

  it("scaffoldList scaffolds a list: toolbar + QueryView over a column table", () => {
    const src = printExpr(scaffoldList("Order", [text("reference"), text("status")], links));
    // breadcrumb + toolbar with a "New order" button
    expect(src).toContain('Breadcrumbs { Anchor { "Home", to: "/" }, Text { plural(Order) } }');
    expect(src).toContain("Heading { plural(Order), level: 2 }");
    expect(src).toContain(
      'Button { "New order", to: "/orders/new", testid: "orders-list-create" }',
    );
    // QueryView over the server-paged <Agg>.all (M-T2.6): the find takes the
    // page window + sort controls and the view carries `paged: true`. The
    // whole tree is deep enough to wrap onto indented, one-entry-per-line
    // form (print-expr.ts's `wrapArgList`/`printBuilderCall`).
    expect(src).toContain("QueryView {");
    expect(src).toContain("of: Order.all(pageNum, 10, sortKey, sortDir),");
    expect(src).toContain("paged: true,");
    expect(src).toContain("loading: Skeleton { count: 5 }");
    expect(src).toContain('error: Alert { "Couldn\'t load orders" }');
    expect(src).toContain('empty: Empty { "No orders yet." }');
    expect(src).toContain("data: rows => Paper {");
    expect(src).toContain("Table {");
    // ID column links to detail; one column per scalar field, each cell
    // dispatched through its type renderer (plain text here → `Text { ... }`).
    // Every column is `sortable:` with an explicit `field:` (M-T1.1).
    expect(src).toContain(
      'Column { "ID", row => IdLink { row.id, of: Order }, sortable: true, field: "id" }',
    );
    expect(src).toMatch(
      /Column \{\s*label\(Order\.reference\),\s*row => Text \{ row\.reference \},\s*sortable: true,\s*field: "reference",?\s*\}/,
    );
    expect(flat(src)).toContain(
      'Column { label(Order.status), row => Text { row.status }, sortable: true, field: "status" }',
    );
    // Server-paged rows (M-T2.6): the Table consumes the `Paged<T>` envelope's
    // `.items` + `.totalPages` (no client-side `pageSize` slice) and flags
    // `serverPaged: true`, then the style props — one per line.
    expect(src).toContain("rows: rows.items,");
    expect(src).toContain("sortKey: sortKey,");
    expect(src).toContain("sortDir: sortDir,");
    expect(src).toContain("page: pageNum,");
    expect(src).toContain("serverPaged: true,");
    expect(src).toContain("totalPages: rows.totalPages,");
    expect(src).toContain("striped: true,");
    expect(src).toContain("highlight: true,");
    expect(src).toContain("sticky: true,");
    // per-row testid accessor (anchors e2e row selectors)
    expect(src).toContain('rowTestid: row => "orders-row-" + row.id');
    expect(src).toContain('testid: "orders-list"');
    // formatted: one arg per indented line, not collapsed onto one long line
    expect(src.split("\n").length).toBeGreaterThan(10);
    expect(
      parseRawResult(withPlurals(inPage(src)))
        .parserErrors.map((e) => e.message)
        .join("\n"),
    ).toBe("");
  });

  it("dispatches each column cell by its resolved type", () => {
    const cols: ScaffoldColumn[] = [
      // A reference / File column is off the server's `?sort=` whitelist
      // (`sortableFields`), so the server-paged list renders it unsortable.
      { name: "ref", kind: { tag: "id", targetName: "Customer" } },
      { name: "createdAt", kind: { tag: "datetime" }, serverSortable: true },
      { name: "active", kind: { tag: "bool" }, serverSortable: true },
      { name: "total", kind: { tag: "numeric" }, serverSortable: true },
      { name: "status", kind: { tag: "enum" }, serverSortable: true },
      { name: "note", kind: { tag: "text" }, serverSortable: true },
      { name: "blob", kind: { tag: "file" } },
    ];
    const src = printExpr(scaffoldList("Order", cols, links));
    expect(flat(src)).toContain(
      "Column { label(Order.ref), row => IdLink { row.ref, of: Customer } }",
    );
    expect(flat(src)).toContain(
      'Column { label(Order.createdAt), row => DateDisplay { row.createdAt }, sortable: true, field: "createdAt" }',
    );
    expect(flat(src)).toContain(
      'Column { label(Order.active), row => Text { row.active ? "Yes" : "No" }, sortable: true, field: "active" }',
    );
    expect(flat(src)).toContain(
      'Column { label(Order.total), row => Text { row.total }, sortable: true, field: "total" }',
    );
    expect(flat(src)).toContain(
      'Column { label(Order.status), row => EnumBadge { row.status }, sortable: true, field: "status" }',
    );
    expect(flat(src)).toContain(
      'Column { label(Order.note), row => Text { row.note }, sortable: true, field: "note" }',
    );
    // A `File` column renders a `FileLink` download anchor (the FileRef object
    // is not a ReactNode) — see `typedCell` "file".
    expect(flat(src)).toContain("Column { label(Order.blob), row => FileLink { row.blob } }");
    expect(
      parseRawResult(withPlurals(inPage(src)))
        .parserErrors.map((e) => e.message)
        .join("\n"),
    ).toBe("");
  });

  it("routes the list query through the api handle when the aggregate is served over one", () => {
    const src = printExpr(scaffoldList("Order", [text("reference")], links, { apiHandle: "api" }));
    expect(src).toContain("of: api.Order.all(pageNum, 10, sortKey, sortDir),");
  });

  it("uses the aggregate's own pluralisation/casing", () => {
    const src = printExpr(scaffoldNewForm("Category", links));
    expect(src).toContain('Anchor { plural(Category), to: "/categories" }');
    expect(src).toContain('Heading { "Create category", level: 2 }');
    expect(src).toContain('CreateForm { of: Category, testid: "categories-new" }');
  });
});

// Find an AST node by `$type`/`name`, walking only real content (a visited set
// guards against cross-reference cycles).
function findNode(root: unknown, type: string, name: string): any {
  const seen = new WeakSet<object>();
  let found: any;
  const walk = (n: unknown): void => {
    if (found || !n || typeof n !== "object") return;
    if (seen.has(n as object)) return;
    seen.add(n as object);
    if ((n as any).$type === type && (n as any).name === name) {
      found = n;
      return;
    }
    for (const [k, v] of Object.entries(n as Record<string, unknown>)) {
      if (k.startsWith("$") || k === "ref") continue; // skip metadata + resolved cross-refs
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === "object") walk(v);
    }
  };
  walk(root);
  return found;
}

describe("scaffoldWorkflowForm — workflow command page body", () => {
  it("scaffolds Breadcrumbs/Heading/Card { WorkflowForm }", () => {
    const src = printExpr(scaffoldWorkflowForm("placeOrder", links));
    expect(flat(src)).toContain(
      'Breadcrumbs { Anchor { "Home", to: "/" }, Anchor { "Workflows", to: "/workflows" }, Text { label(placeOrder) } }',
    );
    expect(src).toContain("Heading { label(placeOrder), level: 2 }");
    expect(src).toContain(
      'Card { WorkflowForm { runs: placeOrder, testid: "workflow-place_order" } }',
    );
    expect(src).toContain('testid: "workflow-place_order-page"');
    expect(
      parseRawResult(withPlurals(inPage(src)))
        .parserErrors.map((e) => e.message)
        .join("\n"),
    ).toBe("");
  });
});

describe("scaffoldOperations — per-operation modals", () => {
  const withOps = (members: string) => `
    system S {
      context C {
        aggregate Order {
          reference: string
          ${members}
        }
      }
    }`;

  it("emits one Modal per public operation; first trigger is primary", async () => {
    const { model, errors } = await parseString(
      withPlurals(withOps("operation approve() { } operation cancel() { }")),
    );
    expect(errors).toEqual([]);
    const order = findNode(model, "Aggregate", "Order");
    const src = printExpr(scaffoldOperations(order));
    expect(src).toContain('OperationForm { of: Order, op: approve, testid: "orders-op-approve" },');
    expect(src).toContain("title: label(Order.approve),");
    expect(src).toContain(
      'trigger: Button { label(Order.approve), emphasis: "primary", testid: "orders-op-approve" }',
    );
    expect(src).toContain('emphasis: "secondary", testid: "orders-op-cancel"');
    expect(
      parseRawResult(withPlurals(inPage(src)))
        .parserErrors.map((e) => e.message)
        .join("\n"),
    ).toBe("");
  });

  it("skips private operations and yields an empty Group when none are public", async () => {
    const { model } = await parseString(withPlurals(withOps("private operation recompute() { }")));
    const order = findNode(model, "Aggregate", "Order");
    expect(printExpr(scaffoldOperations(order))).toBe("Group {}");
  });

  // ── The soft-delete break-out ──────────────────────────────────────────────
  // A soft delete puts the row behind the `softDeletable` capability's read
  // filter, so the Detail page it was invoked from immediately re-reads its own
  // record and gets a 404: the user is left on a page of stale fields under
  // "Couldn't load <entity>", with the modal's success toast still fading.  Such
  // an operation renders as an `Action` with `then: navigate("/<plural>")`
  // instead — the same do-it-then-leave shape `DestroyForm` already uses for the
  // hard delete.
  //
  // Detection is by BODY (`isDeleted := true`), never by name: the name belongs
  // to the author, the assignment is what the read filter reacts to.  `restore`
  // writes the same field with `false` and is the control that separates
  // "reads the assignment" from "matches the field name".
  //
  // Mutation-proved: `s.value.value === "true"` → `!== "false"` in
  // `removesRecordFromReads` makes `restore` break out too and fails the
  // "restore keeps its modal" arm; dropping the `instanceVar &&` guard fails the
  // "no in-scope record" arm.
  describe("a record-removing operation leaves the page instead of opening a modal", () => {
    const softDeletable = withOps(
      "isDeleted: bool\n" +
        "operation softDelete() { isDeleted := true }\n" +
        "operation restore() { isDeleted := false }\n" +
        "operation approve() { }",
    );

    it("renders the soft delete as an Action that navigates to the list", async () => {
      const { model, errors } = await parseString(withPlurals(softDeletable));
      expect(errors).toEqual([]);
      const order = findNode(model, "Aggregate", "Order");
      const src = flat(printExpr(scaffoldOperations(order, "data")));
      expect(src).toContain(
        'Action { data.softDelete, then: navigate("/orders"), testid: "orders-op-softDelete" }',
      );
      // It must not ALSO keep a modal — that would leave the page mounted.
      expect(src).not.toContain('testid: "orders-op-softDelete" },\n      title:');
      expect(src).not.toMatch(/OperationForm \{ data\.softDelete/);
      expect(
        parseRawResult(withPlurals(inPage(printExpr(scaffoldOperations(order, "data")))))
          .parserErrors.map((e) => e.message)
          .join("\n"),
      ).toBe("");
    });

    it("`restore` writes the same field with false, and keeps its modal", async () => {
      const { model } = await parseString(withPlurals(softDeletable));
      const order = findNode(model, "Aggregate", "Order");
      const src = flat(printExpr(scaffoldOperations(order, "data")));
      expect(src).toContain("OperationForm { data.restore");
      expect(src).not.toContain("Action { data.restore");
      // …and an ordinary operation is untouched.
      expect(src).toContain("OperationForm { data.approve");
    });

    it("keeps the modal when there is no in-scope record to read the id off", async () => {
      const { model } = await parseString(withPlurals(softDeletable));
      const order = findNode(model, "Aggregate", "Order");
      // No `instanceVar` — `Action { <instance>.<op> }` has no receiver to resolve,
      // so the by-name modal is the only shape that works.
      const src = flat(printExpr(scaffoldOperations(order)));
      expect(src).toContain("OperationForm { of: Order, op: softDelete");
      expect(src).not.toContain("Action {");
    });

    it("an operation with parameters is never treated as a record removal", async () => {
      const { model } = await parseString(
        withPlurals(
          withOps("isDeleted: bool\noperation purge(reason: string) { isDeleted := true }"),
        ),
      );
      const order = findNode(model, "Aggregate", "Order");
      const src = flat(printExpr(scaffoldOperations(order, "data")));
      // It needs its form — an `Action` fires with no arguments.
      expect(src).toContain("OperationForm { data.purge");
      expect(src).not.toContain("Action { data.purge");
    });
  });
});

describe("scaffold list/detail — internal & secret fields stay off the page", () => {
  // A scaffold list/detail renders the API-read wire shape, which excludes
  // `internal`/`secret`-access fields (wire-projection.ts `forApiRead`).  If the
  // scaffold enumerated them, the emitted React would reference a column the
  // client DTO never carries and fail `tsc`.  Capability mixins (`tenantOwned`,
  // `softDeletable`) inject exactly such `internal` fields, so this is the gate
  // that keeps `has scaffold` compiling across the multi-tenant/soft-delete
  // turn.  Managed fields (`deletedAt`) ARE on the wire and must stay; the
  // `rowVersion: int token` counter is on the wire too but is transport-only, so
  // the display bodies drop it (pinned in its own describe below).
  const withAccessFields = `
    system S {
      context C {
        aggregate Widget is optimisticallyConcurrent {
          name: string
          tenantId: string internal
          apiKey: string secret
          deletedAt: datetime? managed
          revision: int token
        }
      }
    }
  `;

  it("scalarColumnsForAggregate drops internal + secret, keeps managed", async () => {
    const { model, errors } = await parseString(withPlurals(withAccessFields));
    expect(errors).toEqual([]);
    const widget = findNode(model, "Aggregate", "Widget");
    const names = scalarColumnsForAggregate(widget).map((c) => c.name);
    expect(names).toContain("name");
    expect(names).toContain("deletedAt");
    expect(names).not.toContain("tenantId");
    expect(names).not.toContain("apiKey");
  });

  it("scaffoldDetails omits internal + secret field rows", async () => {
    const { model, errors } = await parseString(withPlurals(withAccessFields));
    expect(errors).toEqual([]);
    const widget = findNode(model, "Aggregate", "Widget");
    const src = printExpr(scaffoldDetails(widget, links));
    expect(src).toContain("KeyValueRow { label(Widget.name)");
    expect(flat(src)).toContain("KeyValueRow { label(Widget.deletedAt)");
    expect(src).not.toContain("tenantId");
    expect(src).not.toContain("apiKey");
  });
});

describe("scaffold list/detail — the optimistic-concurrency counter stays off the page", () => {
  // Every non-event-sourced aggregate is `versioned` by default: the expander
  // splices `rowVersion: int token = 1`.  That counter is transport-only (read
  // for the update's If-Match precondition, never edited), so a "Row Version"
  // list column / detail row is noise.  The drop keys on the capability fact
  // (aggregate tagged `versioned` + the field's `token` access + its name) —
  // a user's own `version` field is ordinary data and still renders.
  const src = `
    system S {
      context C {
        aggregate Task is optimisticallyConcurrent { title: string }
        aggregate Release is optimisticallyConcurrent { name: string  version: int }
      }
    }
  `;

  it("drops the spliced `rowVersion` from the list columns and detail rows", async () => {
    const { model, errors } = await parseString(withPlurals(src));
    expect(errors).toEqual([]);
    const task: Aggregate = findNode(model, "Aggregate", "Task");
    // the field really is on the aggregate (still on the wire / DTO)…
    expect(task.members.some((m) => m.$type === "Property" && m.name === "rowVersion")).toBe(true);
    // …but not on the page
    expect(scalarColumnsForAggregate(task).map((c) => c.name)).toEqual(["title"]);
    const details = printExpr(scaffoldDetails(task, links));
    expect(details).toContain("KeyValueRow { label(Task.title)");
    expect(details).not.toContain("RowVersion");
    expect(details).not.toContain("rowVersion");
  });

  it("keeps a user-declared `version` field — plain data", async () => {
    const { model, errors } = await parseString(withPlurals(src));
    expect(errors).toEqual([]);
    const release = findNode(model, "Aggregate", "Release");
    expect(scalarColumnsForAggregate(release).map((c) => c.name)).toEqual(["name", "version"]);
    expect(flat(printExpr(scaffoldDetails(release, links)))).toContain(
      "KeyValueRow { label(Release.version)",
    );
  });
});

describe("scaffoldDetails — aggregate read view + related cards", () => {
  it("builds a field card (scalars + flattened value-objects) and a related table card", async () => {
    const { model, errors } = await parseString(
      withPlurals(`
      system S {
        context C {
          valueObject Cost { amount: decimal  currency: string }
          aggregate Order is optimisticallyConcurrent {
            reference: string
            total: Cost
            contains lines: OrderLine[]
            entity OrderLine {
              sku: string
              quantity: int
            }
          }
        }
      }
    `),
    );
    expect(errors).toEqual([]);
    const order = findNode(model, "Aggregate", "Order");
    const src = printExpr(scaffoldDetails(order, links));
    // shell: breadcrumbs / heading / by-id query
    expect(flat(src)).toContain(
      'Breadcrumbs { Anchor { "Home", to: "/" }, Anchor { plural(Order), to: "/orders" }, Text { "Detail" } }',
    );
    expect(src).toContain('Heading { "Order detail", level: 2 }');
    expect(src).toContain("of: Order.byId(id),");
    expect(src).toContain("single: true,");
    expect(src).toContain('Alert { "No order matches that id.", color: "yellow" }');
    // field card: scalar row carries a testid; value-object flattens to labelled leaves
    expect(flat(src)).toContain(
      'KeyValueRow { label(Order.reference), Text { data.reference }, testid: "orders-detail-reference" }',
    );
    expect(src).toContain('KeyValueRow { "Total Amount", Text { data.total.amount } }');
    expect(src).toContain('KeyValueRow { "Total Currency", Text { data.total.currency } }');
    // related collection → a framed table card over data.lines
    expect(src).toContain("Heading { label(Order.lines), level: 4 }");
    expect(src).toContain("Column { label(OrderLine.sku), row => Text { row.sku } }");
    expect(src).toContain("Column { label(OrderLine.quantity), row => Text { row.quantity } }");
    expect(src).toContain("rows: data.lines");
    expect(src).toContain('testid: "orders-detail-lines"');
    expect(
      parseRawResult(withPlurals(inPage(src)))
        .parserErrors.map((e) => e.message)
        .join("\n"),
    ).toBe("");
  });

  it("pairs a provenanced field's value with a ProvenanceInfo disclosure", async () => {
    const { model, errors } = await parseString(
      withPlurals(`
      system S {
        context C {
          aggregate Order is optimisticallyConcurrent {
            reference: string
            total: int provenanced
          }
        }
      }
    `),
    );
    expect(errors).toEqual([]);
    const order = findNode(model, "Aggregate", "Order");
    const src = printExpr(scaffoldDetails(order, links));
    // The provenanced field wraps value + a "?" disclosure in a Group.  The
    // FIGURE reads the wire carrier's `value` member (M-T6.12) — a bare
    // `data.total` would render the whole `{ value, lineage }` object.
    expect(src).toContain("Group {");
    expect(src).toContain("Text { data.total.value }");
    expect(src).toContain(
      'ProvenanceInfo { of: data, field: "total", testid: "orders-detail-total-prov" }',
    );
    // A plain field gets no disclosure — exactly one ProvenanceInfo on the page.
    expect(flat(src)).toContain("KeyValueRow { label(Order.reference), Text { data.reference }");
    expect(src.match(/ProvenanceInfo \{/g)).toHaveLength(1);
    // Still prints to re-parseable `.ddd` source (unfold-safe).
    expect(
      parseRawResult(withPlurals(inPage(src)))
        .parserErrors.map((e) => e.message)
        .join("\n"),
    ).toBe("");
  });
});

describe("scaffold instance builders — observable workflow pages", () => {
  it("scaffoldInstanceList: correlation column links to detail, rest dispatch by type", async () => {
    const { model, errors } = await parseString(withPlurals(observable));
    expect(errors).toEqual([]);
    const wf = findNode(model, "Workflow", "Fulfillment");
    const src = printExpr(scaffoldInstanceList(wf, links));
    expect(flat(src)).toContain(
      'Column { label(Fulfillment.orderId), i => Anchor { i.orderId, to: "/workflows/fulfillment/instances/" + i.orderId } }',
    );
    expect(src).toContain("Column { label(Fulfillment.status), i => EnumBadge { i.status } }");
    expect(src).toContain('rowTestid: row => "fulfillment-instances-row-" + row.orderId');
    expect(src).toContain("of: Fulfillment.instances.all,");
    expect(src).toContain('Heading { "Fulfillment instances", level: 2 }');
    expect(src).toContain('testid: "fulfillment-instances-list"');
    expect(
      parseRawResult(withPlurals(inPage(src)))
        .parserErrors.map((e) => e.message)
        .join("\n"),
    ).toBe("");
  });

  it("scaffoldInstanceDetails: KeyValueRows over the instance shape, queried by id", async () => {
    const { model } = await parseString(withPlurals(observable));
    const wf = findNode(model, "Workflow", "Fulfillment");
    const src = printExpr(scaffoldInstanceDetails(wf, links));
    expect(src).toContain(
      "KeyValueRow { label(Fulfillment.orderId), IdLink { data.orderId, of: Order } }",
    );
    expect(src).toContain("KeyValueRow { label(Fulfillment.status), EnumBadge { data.status } }");
    expect(src).toContain("of: Fulfillment.instances.byId(id),");
    expect(src).toContain("single: true,");
    expect(src).toContain(
      'Anchor { "Fulfillment instances", to: "/workflows/fulfillment/instances" }',
    );
    expect(src).toContain('Heading { "Fulfillment instance", level: 2 }');
    expect(src).toContain('color: "yellow"');
    expect(
      parseRawResult(withPlurals(inPage(src)))
        .parserErrors.map((e) => e.message)
        .join("\n"),
    ).toBe("");
  });
});

describe("a page that reads through an api", () => {
  const model = withPlurals(`
    system S {
      context C {
        aggregate Order {
          total: Money
          discount: Money?
          extras: Money[]
          contains lines: Line[]
          derived twice: Money = total * 2
          entity Line { sku: string  price: Money }
        }
      }
    }
  `);

  it("shows a built-in Money as one Money { … } in lists, rows and part tables", async () => {
    const order = findNode((await parseString(model)).model, "Aggregate", "Order") as Aggregate;
    const list = listShapeForAggregate(order, true).columns;
    expect(list.map((c) => c.name)).toEqual(["total", "discount"]);
    const src = flat(
      printExpr(scaffoldList("Order", list, links, { api: "SalesApi", paged: false })),
    );
    // No header sorts by it: the row holds an amount and a currency.
    expect(src).toContain("Column { label(Order.total), row => Money { row.total } }");
    const details = flat(printExpr(scaffoldDetails(order, links, { api: "SalesApi" })));
    for (const read of ["data.total", "data.discount", "data.twice", "row", "row.price"]) {
      expect(details).toContain(`Money { ${read} }`);
    }
    expect(details).not.toContain(".currency");
  });

  it("keeps the flattened rows on a page with no api, which a frozen ui renders", async () => {
    const order = findNode((await parseString(model)).model, "Aggregate", "Order") as Aggregate;
    expect(listShapeForAggregate(order).columns).toEqual([]);
    const details = flat(printExpr(scaffoldDetails(order, links)));
    expect(details).toContain("data.total.currency");
    expect(details).not.toContain("Money { data.total }");
  });

  it("shows a workflow instance through InstanceView", async () => {
    const { model: m } = await parseString(withPlurals(observable));
    const src = flat(
      printExpr(
        scaffoldInstanceDetails(findNode(m, "Workflow", "Fulfillment"), links, "OrdersApi"),
      ),
    );
    expect(src).toContain("InstanceView { of: OrdersApi.getFulfillmentInstance(id: id) }");
    expect(src).not.toContain("QueryView");
  });
});

describe("scalarColumnsForAggregate — resolves columns from the aggregate AST", () => {
  it("dispatches each field by type and skips value-objects / arrays", async () => {
    const { model, errors } = await parseString(
      withPlurals(`
      system S {
        context C {
          enum OrderStatus { Draft, Confirmed }
          valueObject Cost { amount: decimal  currency: string }
          aggregate Customer is optimisticallyConcurrent { name: string }
          aggregate Order is optimisticallyConcurrent {
            buyer: Customer id
            createdAt: datetime
            active: bool
            total: Cost
            status: OrderStatus
            note: string
            tags: Customer id[]
          }
        }
      }
    `),
    );
    expect(errors).toEqual([]);
    const order = findNode(model, "Aggregate", "Order");
    expect(order, "Order aggregate should parse").toBeTruthy();
    const cols = scalarColumnsForAggregate(order);
    // value-object (`total: Cost`) and array (`tags: Customer id[]`) drop out
    // of a list table (no plain-cell rendering).
    // `provenanced` is false on every column here — none of these fields carry
    // the modifier, so no cell reads through the wire carrier (M-T6.12).
    expect(cols).toEqual([
      // `serverSortable` mirrors the server `?sort=` whitelist (M-T1.36 F4):
      // a reference is off it.
      {
        name: "buyer",
        kind: { tag: "id", targetName: "Customer" },
        provenanced: false,
        serverSortable: false,
      },
      { name: "createdAt", kind: { tag: "datetime" }, provenanced: false, serverSortable: true },
      { name: "active", kind: { tag: "bool" }, provenanced: false, serverSortable: true },
      { name: "status", kind: { tag: "enum" }, provenanced: false, serverSortable: true },
      { name: "note", kind: { tag: "text" }, provenanced: false, serverSortable: true },
      // no `version` — the default-on optimistic-concurrency token (M-T3.4) is
      // transport-only and stays off the list.
    ]);
  });
});

// ---------------------------------------------------------------------------
// M-FT.6 / finding C4 — the scaffolded Home page is a LAUNCHER for the sidebar
// it sits next to, not a description of the model in metamodel vocabulary.
// ---------------------------------------------------------------------------
describe("scaffoldHome", () => {
  const nav = {
    aggregates: [
      { aggregate: "Issue", label: "Issues", route: "/issues" },
      { aggregate: "Project", label: "Projects", route: "/projects" },
    ],
  };

  it("renders one launcher card per sidebar entry, linking its route", () => {
    const body = flat(printExpr(scaffoldHome({ aggregates: 2, workflows: 1 }, links, [], nav)));
    // The sidebar's own labels + routes — not "2 aggregates".
    expect(body).toContain(
      'Card { Heading { plural(Issue), level: 4 }, Anchor { "Open issues →", to: "/issues" } }',
    );
    expect(body).toContain(
      'Card { Heading { plural(Project), level: 4 }, Anchor { "Open projects →", to: "/projects" } }',
    );
    // The workflows index is one more sidebar entry, so one more card.
    expect(body).toContain('Anchor { "Open workflows →", to: "/workflows" }');
  });

  it("never speaks the metamodel's vocabulary at the user", () => {
    const body = printExpr(scaffoldHome({ aggregates: 2, workflows: 1 }, links, [], nav));
    // "2 aggregates" / "1 workflow" named nothing a user of the app can look
    // for; `aggregate` is a word from the modelling language, not the product.
    expect(body).not.toMatch(/\d+ aggregates?/);
    expect(body).not.toContain("Manage records of each kind");
  });

  it("drops the 'jump straight in below' promise when there is nothing below", () => {
    const body = printExpr(scaffoldHome({ aggregates: 0, workflows: 0 }, links, [], {}));
    expect(body).toContain('"Pick a section from the sidebar to start."');
    expect(body).not.toContain("jump straight in below");
  });
});
