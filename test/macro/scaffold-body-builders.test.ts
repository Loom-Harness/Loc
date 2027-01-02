import { beforeEach, describe, expect, it } from "vitest";
import type { Aggregate, Api } from "../../src/language/generated/ast.js";
import { printExpr } from "../../src/language/print/print-expr.js";
import { callExpr, nameRefExpr } from "../../src/macros/api/index.js";
import {
  cardEntries,
  columnEntries,
  fieldEntries,
  listShapeForAggregate,
  offeredActions,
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
import { pageLink, type SiteLinks } from "../../src/macros/stdlib/scaffold/_links.js";
import { setDeclaredPlurals } from "../../src/util/naming.js";
import { parseRawResult } from "../_helpers/index.js";
import { parseString } from "../_helpers/parse.js";
import { withPlurals } from "../_helpers/plurals.js";

/** The links of a ui with a `Home`; `scaffold-links.test.ts` has the others. */
const links: SiteLinks = {
  to: (path, args) => ({ name: "to", value: pageLink(path, args) }),
  home: () => ({ name: "to", value: pageLink(["Home"]) }),
  workflows: () => ({ name: "to", value: pageLink(["WorkflowsIndex"]) }),
};
const api = "SalesApi";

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

/** What the page macros of a scaffolded list and Detail page write for `agg`. */
const columnsOf = (agg: Aggregate, serverPaged = true): string =>
  columnEntries(agg, { sorts: true, serverPaged })
    .map((e) => printExpr(e.value))
    .join(", ");
const shownOf = (agg: Aggregate): string => {
  const data = () => nameRefExpr("data");
  const parts = agg.members.filter((m) => m.$type === "EntityPart");
  return [
    ...fieldEntries(agg, data, false),
    ...cardEntries(agg, data, (part) => part.name, false),
    ...parts.flatMap((part) => columnEntries(part, { sorts: false, serverPaged: false })),
  ]
    .map((e) => printExpr(e.value))
    .join(", ");
};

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

/** An aggregate with no members of its own. */
const declared = (name: string) =>
  ({ $type: "Aggregate", name, members: [] }) as unknown as Parameters<typeof scaffoldNewForm>[0];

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
    const src = printExpr(scaffoldNewForm(declared("Order"), links, { api }));
    expect(src).toContain("Stack {");
    expect(flat(src)).toContain(
      'Breadcrumbs { Anchor { "Home", to: Home() }, Anchor { plural(Order), to: Orders.List() }, Text { "New" } }',
    );
    expect(src).toContain('Heading { "Create order", level: 1 }');
    expect(src).toContain('Card { CreateForm { SalesApi.createOrder, testid: "orders-new" } }');
    expect(src).toContain('testid: "orders-new-page"');
    expect(
      parseRawResult(withPlurals(inPage(src)))
        .parserErrors.map((e) => e.message)
        .join("\n"),
    ).toBe("");
  });

  it("scaffoldList scaffolds a list: toolbar + QueryView over a column table", () => {
    const src = printExpr(scaffoldList("Order", links, { api, leftOut: ["status"] }));
    // breadcrumb + toolbar with a "New order" button
    expect(src).toContain('Breadcrumbs { Anchor { "Home", to: Home() }, Text { plural(Order) } }');
    expect(src).toContain("Heading { plural(Order), level: 1 }");
    expect(src).toContain('Button { "New order", to: Orders.New(), testid: "orders-list-create" }');
    // QueryView over the server-paged list operation: it takes the
    // page window + sort controls and the view carries `paged: true`. The
    // whole tree is deep enough to wrap onto indented, one-entry-per-line
    // form (print-expr.ts's `wrapArgList`/`printBuilderCall`).
    expect(src).toContain("QueryView {");
    expect(src).toContain("SalesApi.listOrders(");
    expect(src).toContain("paged: true,");
    expect(src).toContain("loading: Skeleton { count: 5 }");
    expect(src).toContain('error: Alert { "Couldn\'t load orders" }');
    expect(src).toContain('empty: Empty { "No orders yet." }');
    expect(src).toContain("data: rows => Paper {");
    expect(src).toContain("Table {");
    // The ID column links to detail; the others are what `columns` writes.
    expect(src).toContain(
      'Column { "ID", row => IdLink { row.id, of: Order }, sortable: true, field: "id" }',
    );
    expect(src).toContain("columns(of: Order, except: [status])");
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

  it("dispatches each column cell by its resolved type", async () => {
    const { model, errors } = await parseString(
      withPlurals(`system S { context C {
        enum Status { Open }
        aggregate Customer { name: string }
        aggregate Order {
          ref: Customer id  createdAt: datetime  active: bool  total: int
          status: Status  note: string  blob: File
        }
      } }`),
    );
    expect(errors).toEqual([]);
    // A reference column is off the server's `?sort=` whitelist
    // (`sortableFields`), so the server-paged list renders it unsortable.
    const src = columnsOf(findNode(model, "Aggregate", "Order"));
    expect(flat(src)).toContain(
      "Column { label(Order.ref), row => IdLink { row.ref, of: Customer } }",
    );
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
    expect(flat(src)).toContain(
      'Column { label(Order.blob), row => FileLink { row.blob }, sortable: true, field: "blob" }',
    );
    expect(
      parseRawResult(withPlurals(inPage(`Table { ${src} }`)))
        .parserErrors.map((e) => e.message)
        .join("\n"),
    ).toBe("");
  });

  it("uses the aggregate's own pluralisation/casing", () => {
    const src = printExpr(scaffoldNewForm(declared("Category"), links, { api }));
    expect(src).toContain("Anchor { plural(Category), to: Categories.List() }");
    expect(src).toContain('Heading { "Create category", level: 1 }');
    expect(src).toContain('CreateForm { SalesApi.createCategory, testid: "categories-new" }');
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
    const src = printExpr(
      scaffoldWorkflowForm("placeOrder", links, { api, call: "startPlaceOrder" }),
    );
    expect(flat(src)).toContain(
      'Breadcrumbs { Anchor { "Home", to: Home() }, Anchor { "Workflows", to: WorkflowsIndex() }, Text { label(placeOrder) } }',
    );
    expect(src).toContain("Heading { label(placeOrder), level: 1 }");
    expect(src).toContain(
      'Card { WorkflowForm { SalesApi.startPlaceOrder, testid: "workflow-place_order" } }',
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
      subdomain Sales {
        context C has handlers {
          aggregate Order {
            reference: string
            ${members}
          }
        }
      }
      api SalesApi has routes(of: Sales)
    }`;
  /** What `actions(…)` writes on the page of an `order`. */
  const operationsOf = (model: unknown, order: Aggregate) => {
    const entries = scaffoldOperations(
      offeredActions(order, {
        via: [findNode(model, "Api", api) as Api],
        id: () => nameRefExpr("id"),
        record: () => nameRefExpr("data"),
        list: ["Orders", "List"],
      }),
    );
    return callExpr(
      "Stack",
      entries.map((value) => ({ value })),
    );
  };

  it("emits one Modal per public operation; first trigger is primary", async () => {
    const { model, errors } = await parseString(
      withPlurals(withOps("operation approve() { } operation cancel() { }")),
    );
    expect(errors).toEqual([]);
    const order = findNode(model, "Aggregate", "Order");
    const src = printExpr(operationsOf(model, order));
    expect(src).toContain(
      'OperationForm { SalesApi.approveOrder(id: id), testid: "orders-op-approve" },',
    );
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

  it("skips private operations and writes nothing when none are public", async () => {
    const { model } = await parseString(withPlurals(withOps("private operation recompute() { }")));
    const order = findNode(model, "Aggregate", "Order");
    expect(printExpr(operationsOf(model, order))).toBe("Stack {}");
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
  // "restore keeps its modal" arm.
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
      const src = flat(printExpr(operationsOf(model, order)));
      expect(src).toContain(
        'Action { data.softDelete, then: navigate("/orders"), testid: "orders-op-softDelete" }',
      );
      // It must not ALSO keep a modal — that would leave the page mounted.
      expect(src).not.toContain('testid: "orders-op-softDelete"),\n      title:');
      expect(src).not.toMatch(/OperationForm\(SalesApi\.softDelete/);
      expect(
        parseRawResult(withPlurals(inPage(printExpr(operationsOf(model, order)))))
          .parserErrors.map((e) => e.message)
          .join("\n"),
      ).toBe("");
    });

    it("`restore` writes the same field with false, and keeps its modal", async () => {
      const { model } = await parseString(withPlurals(softDeletable));
      const order = findNode(model, "Aggregate", "Order");
      const src = flat(printExpr(operationsOf(model, order)));
      expect(src).toContain("OperationForm { SalesApi.restoreOrder(id: id)");
      expect(src).not.toContain("Action { data.restore");
      // …and an ordinary operation is untouched.
      expect(src).toContain("OperationForm { SalesApi.approveOrder(id: id)");
    });

    it("an operation with parameters is never treated as a record removal", async () => {
      const { model } = await parseString(
        withPlurals(
          withOps("isDeleted: bool\noperation purge(reason: string) { isDeleted := true }"),
        ),
      );
      const order = findNode(model, "Aggregate", "Order");
      const src = flat(printExpr(operationsOf(model, order)));
      // It needs its form — an `Action` fires with no arguments.
      expect(src).toContain("OperationForm { SalesApi.purgeOrder(id: id)");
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
  // `token rowVersion: int` counter is on the wire too but is transport-only, so
  // the display bodies drop it (pinned in its own describe below).
  const withAccessFields = `
    system S {
      context C {
        aggregate Widget is optimisticallyConcurrent {
          name: string
          internal tenantId: string
          secret apiKey: string
          protected deletedAt: datetime?
          token revision: int
        }
      }
    }
  `;

  it("scalarColumnsForAggregate drops internal + secret, keeps stamped", async () => {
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
    const src = shownOf(widget);
    expect(src).toContain("KeyValueRow { label(Widget.name)");
    expect(flat(src)).toContain("KeyValueRow { label(Widget.deletedAt)");
    expect(src).not.toContain("tenantId");
    expect(src).not.toContain("apiKey");
  });
});

describe("scaffold list/detail — the optimistic-concurrency counter stays off the page", () => {
  // Every non-event-sourced aggregate is `versioned` by default: the expander
  // splices `token rowVersion: int = 1`.  That counter is transport-only (read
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
    const details = shownOf(task);
    expect(details).toContain("KeyValueRow { label(Task.title)");
    expect(details).not.toContain("RowVersion");
    expect(details).not.toContain("rowVersion");
  });

  it("keeps a user-declared `version` field — plain data", async () => {
    const { model, errors } = await parseString(withPlurals(src));
    expect(errors).toEqual([]);
    const release = findNode(model, "Aggregate", "Release");
    expect(scalarColumnsForAggregate(release).map((c) => c.name)).toEqual(["name", "version"]);
    expect(flat(shownOf(release))).toContain("KeyValueRow { label(Release.version)");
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
    const src = printExpr(scaffoldDetails(order, links, { api }));
    // shell: breadcrumbs / heading / by-id query
    expect(flat(src)).toContain(
      'Breadcrumbs { Anchor { "Home", to: Home() }, Anchor { plural(Order), to: Orders.List() }, Text { "Detail" } }',
    );
    expect(src).toContain('Heading { "Order detail", level: 1 }');
    expect(src).toContain("of: SalesApi.getOrderById(id: id),");
    expect(src).toContain("single: true,");
    expect(src).toContain('Alert { "No order matches that id.", color: "yellow" }');
    expect(src).toContain("Card { Stack { fields(of: Order, from: data) } }");
    expect(src).toContain("cards(of: Order, from: data)");
    const shown = shownOf(order);
    // field card: scalar row carries a testid; value-object flattens to labelled leaves
    expect(flat(shown)).toContain(
      'KeyValueRow { label(Order.reference), Text { data.reference }, testid: "orders-detail-reference" }',
    );
    expect(shown).toContain('KeyValueRow { "Total Amount", Text { data.total.amount } }');
    expect(shown).toContain('KeyValueRow { "Total Currency", Text { data.total.currency } }');
    // related collection → a framed table card over data.lines
    expect(shown).toContain("Heading { label(Order.lines), level: 4 }");
    expect(shown).toContain("Column { label(OrderLine.sku), row => Text { row.sku } }");
    expect(shown).toContain("Column { label(OrderLine.quantity), row => Text { row.quantity } }");
    expect(shown).toContain("rows: data.lines");
    expect(shown).toContain('testid: "orders-detail-lines"');
    expect(
      parseRawResult(withPlurals(inPage(src)))
        .parserErrors.map((e) => e.message)
        .join("\n"),
    ).toBe("");
  });

  it("says so where a mask may hide the label: the row's link and the detail's line", async () => {
    const { model, errors } = await parseString(
      withPlurals(`
      system S {
        user { id: string  vip: bool }
        context C {
          aggregate Patient is optimisticallyConcurrent {
            name: string mask unless currentUser.vip
            code: string
            derived display: string = name
            derived tag: string = code
          }
        }
      }
    `),
    );
    expect(errors).toEqual([]);
    const patient = findNode(model, "Aggregate", "Patient");
    const shape = listShapeForAggregate(patient);
    const list = flat(printExpr(scaffoldList("Patient", links, { api, ...shape })));
    expect(list).toContain('Anchor { row.display != null ? row.display : "—", ');
    const shown = flat(shownOf(patient));
    expect(shown).toContain('data.display != null ? Text { data.display } : Text { "—" }');
    expect(shown).toContain("label(Patient.tag), Text { data.tag }");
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
    const src = shownOf(order);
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
  });
});

describe("scaffold instance builders — observable workflow pages", () => {
  it("scaffoldInstanceList: correlation column links to detail, `columns` writes the rest by type", async () => {
    const { model, errors } = await parseString(withPlurals(observable));
    expect(errors).toEqual([]);
    const wf = findNode(model, "Workflow", "Fulfillment");
    const src = printExpr(scaffoldInstanceList(wf, links, api));
    expect(flat(src)).toContain(
      "Column { label(Fulfillment.orderId), i => Anchor { i.orderId, to: FulfillmentInstanceDetail(i.orderId) } }",
    );
    expect(src).toContain("columns(of: Fulfillment, except: [orderId])");
    const written = columnEntries(wf, { sorts: false, serverPaged: false });
    expect(written.map((e) => printExpr(e.value))).toContain(
      "Column { label(Fulfillment.status), i => EnumBadge { i.status } }",
    );
    expect(src).toContain('rowTestid: row => "fulfillment-instances-row-" + row.orderId');
    expect(src).toContain("of: SalesApi.listFulfillmentInstances(),");
    expect(src).toContain('Heading { "Fulfillment instances", level: 1 }');
    expect(src).toContain('testid: "fulfillment-instances-list"');
    expect(
      parseRawResult(withPlurals(inPage(src)))
        .parserErrors.map((e) => e.message)
        .join("\n"),
    ).toBe("");
  });
});

describe("built-in Money and workflow instances", () => {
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
    const list = listShapeForAggregate(order).columns;
    expect(list.map((c) => c.name)).toEqual(["total", "discount"]);
    const src = flat(columnsOf(order, false));
    // No header sorts by it: the row holds an amount and a currency.
    expect(src).toContain("Column { label(Order.total), row => Money { row.total } }");
    const details = flat(shownOf(order));
    for (const read of ["data.total", "data.discount", "data.twice", "row", "row.price"]) {
      expect(details).toContain(`Money { ${read} }`);
    }
    expect(details).not.toContain(".currency");
  });

  it("shows a workflow instance through InstanceView", async () => {
    const { model: m } = await parseString(withPlurals(observable));
    const src = flat(
      printExpr(scaffoldInstanceDetails(findNode(m, "Workflow", "Fulfillment"), links, api)),
    );
    expect(src).toContain("InstanceView { of: SalesApi.getFulfillmentInstance(id: id) }");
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
      { aggregate: "Issue", label: "Issues" },
      { aggregate: "Project", label: "Projects" },
    ],
  };

  beforeEach(() =>
    setDeclaredPlurals(
      new Map([
        ["Issue", "Issues"],
        ["Project", "Projects"],
      ]),
    ),
  );

  it("renders one launcher card per sidebar entry, linking its page", () => {
    const body = flat(printExpr(scaffoldHome({ aggregates: 2, workflows: 1 }, links, [], nav)));
    // The sidebar's own labels and pages — not "2 aggregates".
    expect(body).toContain(
      'Card { Heading { plural(Issue), level: 4 }, Anchor { "Open issues →", to: Issues.List() } }',
    );
    expect(body).toContain(
      'Card { Heading { plural(Project), level: 4 }, Anchor { "Open projects →", to: Projects.List() } }',
    );
    // The workflows index is one more sidebar entry, so one more card.
    expect(body).toContain('Anchor { "Open workflows →", to: WorkflowsIndex() }');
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
