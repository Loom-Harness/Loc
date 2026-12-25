// ---------------------------------------------------------------------------
// ProvenanceInfo disclosure — scaffold + cross-frontend render gate.
//
// A `provenanced` field records the lineage of every value it holds
// (docs/provenance.md).  Since M-T6.12 the value and its lineage ride the wire
// as ONE `Provenanced<T>` carrier — `{ value, lineage }` — stamped into
// `wireShape` once by `responseWireFor`, so EVERY frontend's response type
// carries the lineage rather than the React-first opt-in it used to be.  On a
// scaffolded DETAIL page the figure reads `<record>.<field>.value` and pairs
// with a `ProvenanceInfo` "?" disclosure over `<record>.<field>.lineage`.
//
// This suite is the cross-target gate on BOTH halves: that each frontend types
// the carrier (not a bare `T`, and not the old trailing `<field>_provenance`
// sibling), and that each renders the disclosure off the carrier's lineage
// member — through the real generators, not a unit stub.
//
// HEEx is the documented exception: Phoenix LiveView renders server-side off
// the Ecto struct, where the pair is still SPLIT, so it reads the value column
// and the `<field>_provenance` jsonb column directly.
// ---------------------------------------------------------------------------

import { describe, expect, it } from "vitest";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../../_helpers/index.js";
import { designClauseFor } from "../../fixtures/corpus/backends.js";

/** The static-bundle frameworks render on `platform: web`, named by the ui's
 *  `framework:`; feliz and flutter are their own platforms. */
const isWeb = (frontend: string): boolean => frontend !== "feliz" && frontend !== "flutter";
const hostFor = (frontend: string): string => (isWeb(frontend) ? "web" : frontend);
const frameworkClause = (frontend: string): string =>
  isWeb(frontend) ? `framework: ${frontend}` : "";

/** A scaffolded aggregate with a `provenanced` `total`, served by a node
 *  backend and hosted on `frontend`. */
const provScaffoldSystem = (frontend: string): string =>
  bindUiApis(`
  system ProvDemo {
    subdomain Ordering {
      context Ordering has handlers {
        aggregate Order has crud {
          reference: string
          quantity: int
          unitPrice: int
          discount: int
          total: int provenanced
          operation reprice(qty: int, price: int) {
            quantity := qty
            unitPrice := price
            total := qty * price - discount
          }
          derived display: string = reference
        }
      }
    }
    ui Web has scaffold(subdomains: [Ordering]) { ${frameworkClause(frontend)} }
    storage primary { type: postgres }
    resource orderingState { for: Ordering, kind: state, use: primary }
    api OrderingApi has routes(of: Ordering)
    deployable api {
      platform: node, contexts: [Ordering], dataSources: [orderingState], port: 3000, serves: OrderingApi
    }
    deployable web { platform: ${hostFor(frontend)}${designClauseFor(frontend)}, targets: api, ui: Web, port: 3001 }
  }

language Domain { term Order { plural: Orders } }
`);

/** Concatenate every generated file so the assertions stay path-agnostic. */
function allFiles(files: Map<string, string>): string {
  let all = "";
  for (const content of files.values()) all += `\n${content}`;
  return all;
}

/** The FRONTEND deployable's files only.  The negative assertions below ("no
 *  trailing `<field>_provenance` key any more") have to be scoped: the BACKEND
 *  in the same system still names that column everywhere — its Drizzle schema,
 *  its domain class, its migration — because STORAGE keeps the pair split.
 *  Only the wire folded. */
function webFiles(files: Map<string, string>): string {
  let all = "";
  for (const [path, content] of files) if (path.startsWith("web/")) all += `\n${content}`;
  return all;
}

describe("ProvenanceInfo — React renders a `<details>` disclosure over the lineage", () => {
  it("surfaces the lineage on the response schema + shared lib", async () => {
    const files = await generateSystemFiles(provScaffoldSystem("react"));
    const out = allFiles(files);
    const web = webFiles(files);
    // The shared lib exports the nullable lineage carrier.
    expect(out).toContain("export const provLineageSchema = z.object({");
    expect(out).toContain("snapshotId: z.string()");
    // The Order response schema types the field as the CARRIER, not a bare
    // number and not a trailing sibling key.
    expect(out).toContain('import { provLineageSchema } from "../lib/schemas";');
    expect(out).toContain(
      "total: z.object({ value: z.number().int(), lineage: provLineageSchema.nullish() }),",
    );
    expect(web).not.toMatch(/total(_p|P)rovenance/);
  });

  it("renders the disclosure on the scaffolded detail page", async () => {
    const out = allFiles(await generateSystemFiles(provScaffoldSystem("react")));
    expect(out).toContain('data-testid="orders-detail-total-prov"');
    expect(out).toMatch(/<details className="app-provenance"/);
    // Null-guarded on the carrier's lineage half, then rule id + computed value
    // + input list.
    expect(out).toMatch(/\.total\.lineage != null \? \(/);
    expect(out).toContain(".total.lineage.snapshotId}");
    expect(out).toContain("String(");
    expect(out).toMatch(/\.total\.lineage\.inputs\.map\(\(inp\) => \(/);
    // The FIGURE renders next to the disclosure, through the carrier's value
    // half — a bare `.total}` would render the whole object.
    expect(out).toContain(".total.value}");
  });
});

describe("ProvenanceInfo — Angular renders an `@if (…; as prov)` disclosure", () => {
  it("surfaces the lineage on the response interface (no shared zod lib)", async () => {
    const files = await generateSystemFiles(provScaffoldSystem("angular"));
    const out = allFiles(files);
    const web = webFiles(files);
    // Angular has no zod lib — the lineage is a plain TS interface, and the
    // carrier is spelled inline on the field.
    expect(out).toContain("export interface ProvLineage {");
    expect(out).toContain("total: { value: number; lineage: ProvLineage | null };");
    expect(web).not.toMatch(/total(_p|P)rovenance/);
  });
});

// ---------------------------------------------------------------------------
// The BARE read — a hand-written page body that reads a `provenanced` field
// without spelling the carrier hop.
//
// M-T6.12 moved the lineage INSIDE the field's wire entry, which changed what
// `<record>.<field>` denotes: a `{ value, lineage }` object where the field's
// DECLARED type still says `int`.  Only the scaffold macro was taught to append
// `.value`, so a hand-written `Text { o.total }` put the whole carrier object
// into a text slot — TS2322 under `tsc --noEmit` on the JSX frontends,
// "Objects are not valid as a React child" at runtime, a stringified record on
// Feliz/Flutter — and no `loom.*` code said a word.
//
// The walker now appends the hop itself, so the two spellings agree: the
// DECLARED type keeps meaning what it says, and `.value` stays legal for an
// author who prefers to be explicit (it must not double into `.value.value`).
// HEEx is the documented exception in the OTHER direction — LiveView renders
// off the Ecto struct, where the field is still the scalar column — so both
// spellings must render the bare column there.
// ---------------------------------------------------------------------------

/** A HAND-WRITTEN detail page reading the provenanced `total` twice: once bare,
 *  once through the explicit `.value` hop.  Both must render the figure. */
const bareReadSystem = (frontend: string): string =>
  bindUiApis(`
  system BareRead {
    api SalesApi has routes(of: Sales)
    subdomain Sales {
      context Orders has handlers {
        aggregate Order has crud {
          name: string
          total: int provenanced
        }
      }
    }
    storage primary { type: postgres }
    ui Web {
      ${frameworkClause(frontend)}
      page OrderDetail(id: Order id) {
        route: "/orders/:id"
        body: QueryView {
          of: SalesApi.Order.byId(id),
          data: o => Stack { Text { o.total }, Text { string(o.total.value) } }
        }
      }
    }
    resource ordersState { for: Orders, kind: state, use: primary }
    deployable api {
      platform: node, contexts: [Orders], dataSources: [ordersState],
      serves: SalesApi, port: 3000
    }
    deployable web { platform: ${hostFor(frontend)}${designClauseFor(frontend)}, targets: api, ui: Web, port: 3001 }
  }

language Domain { term Order { plural: Orders } }
`);

/** The HEEx twin — Phoenix LiveView is fullstack, so the ui is hosted ON the
 *  elixir backend rather than on a separate frontend deployable. */
const bareReadHeex = `
  system BareRead {
    api SalesApi has routes(of: Sales)
    subdomain Sales {
      context Orders has handlers {
        aggregate Order is optimisticallyConcurrent, has crud {
          name: string
          total: int provenanced
        }
      }
    }
    storage primary { type: postgres }
    ui Web {
      page OrderDetail(id: Order id) {
        route: "/orders/:id"
        body: QueryView {
          of: SalesApi.Order.byId(id),
          data: o => Stack { Text { o.total }, Text { string(o.total.value) } }
        }
      }
    }
    resource ordersState { for: Orders, kind: state, use: primary }
    deployable app {
      platform: elixir design: coreComponents, contexts: [Orders], dataSources: [ordersState],
      serves: SalesApi, ui: Web { SalesApi: app }, port: 4000
    }
  }

language Domain { term Order { plural: Orders } }
`;

/** Per-frontend: the exact text the DETAIL page must contain for the bare read,
 *  and the substring that proves the explicit hop did not double. */
const BARE_READ_EXPECTATIONS: readonly {
  frontend: string;
  /** How the bare `o.total` must render — with the hop appended. */
  bare: string;
  /** How the explicit `o.total.value` must still render. */
  explicit: string;
}[] = [
  {
    frontend: "react",
    bare: "<Text>{order.data.total.value}</Text>",
    explicit: "<Text>{String(order.data.total.value)}</Text>",
  },
  {
    frontend: "vue",
    bare: "{{ orderById.data.total.value }}",
    explicit: "{{ String(orderById.data.total.value) }}",
  },
  {
    frontend: "svelte",
    bare: ">{orderById.data.total.value}<",
    explicit: ">{String(orderById.data.total.value)}<",
  },
  {
    frontend: "angular",
    bare: "{{ orderById.data()!.total.value }}",
    explicit: "{{ String(orderById.data()!.total.value) }}",
  },
  {
    frontend: "feliz",
    bare: "Html.text (string (orderById.total.value))",
    explicit: "Html.text ((string orderById.total.value))",
  },
  {
    frontend: "flutter",
    bare: "Text('${orderById.total.value}')",
    explicit: "Text(orderById.total.value.toString())",
  },
];

describe("a hand-written page body reading a `provenanced` field bare", () => {
  for (const { frontend, bare, explicit } of BARE_READ_EXPECTATIONS) {
    it(`${frontend}: the bare read gets the carrier hop, the explicit one is left alone`, async () => {
      const out = allFiles(await generateSystemFiles(bareReadSystem(frontend)));
      // The bug: the bare read emitted the `{ value, lineage }` object itself.
      expect(out).toContain(bare);
      // …and the explicit spelling must not double into `.value.value`.
      expect(out).toContain(explicit);
      expect(out).not.toContain(".total.value.value");
    });
  }

  it("heex: BOTH spellings read the scalar column — the hop is dropped, not added", async () => {
    const out = allFiles(await generateSystemFiles(bareReadHeex));
    // LiveView renders server-side off the Ecto struct, where `total` is the
    // typed column and the lineage is a separate jsonb sibling.  A `.value` hop
    // would raise on an integer, so the HEEx expression renderer strips it — and must not
    // acquire the JS walker's opposite edit.
    expect(out).toContain("<%= @o.total %>");
    expect(out).toContain("<%= to_string(@o.total) %>");
    expect(out).not.toContain("@o.total.value");
  });
});
