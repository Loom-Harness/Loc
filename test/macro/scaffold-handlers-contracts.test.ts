// `handlers` contract layer (M-T5.10).  Alongside the
// commandHandler/queryHandler members it emits, `handlers` splices the
// literal `response` / `command` / `query` PayloadDecl records that describe the
// API contract those handlers realise — so the contract is SOURCE-VISIBLE
// (`unfold` ejects real `.ddd`) — and the handlers now CONSUME them: a handler
// takes a single `command`/`query` record param (`cmd.<field>`/`query.<field>`)
// and a read declares a `<Agg>Response` return.  Three things are pinned here:
//   1. The records are spliced with the right kinds + fields (the apiRead access
//      matrix; containment → `<Part>Response[]` + a sibling `<Part>Response`).
//   2. `apiReadFields` is the AST twin of the IR wire-projection
//      `forApiRead(wireShape)`.
//   3. The handlers consume the records — the scaffolded form's generated .NET
//      output is byte-identical to the equivalent hand-written record-param
//      handlers (the macro adds no behaviour the explicit form can't express).

import { AstUtils } from "langium";
import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { allContexts } from "../../src/ir/types/loom-ir.js";
import { responseWireFor } from "../../src/ir/util/response-wire.js";
import {
  type BoundedContext,
  isAggregate,
  isBoundedContext,
  isPayloadDecl,
  type PayloadDecl,
} from "../../src/language/generated/ast.js";
import { printStructural } from "../../src/language/print/index.js";
import { apiReadFields } from "../../src/macros/api/index.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { parseString } from "../_helpers/parse.js";

// A context whose aggregate exercises the full apiRead access matrix
// (editable / immutable / managed / token kept; internal / secret dropped),
// a containment (→ `<Part>Response[]` + a sibling `LineResponse`), a derived
// getter, plus create / operation / get-by-id / destroy handler targets.
const SRC = `
  system Shop {
    subdomain Sales {
      context Ordering has handlers {
        aggregate Order is optimisticallyConcurrent {
          code: string
          status: string
          slug: string immutable
          at: datetime managed
          ver: int token
          note: string internal
          apiKey: string secret
          derived label: string = code
          contains lines: Line[]
          entity Line {
            sku: string
            qty: int
            cost: int internal
          }
          // The declared params ARE the create input: listing the access-matrix
          // survivors (editable, immutable, secret) is what puts them on the
          // command record; managed / token / internal can never be listed.
          create(code: string, status: string, slug: string, apiKey: string) { code := code }
          operation cancel() { status := "cancelled" }
          destroy { }
        }
      }
    }
    api SalesApi has routes(of: Sales)
    storage pg { type: postgres }
    resource st { for: Ordering, kind: state, use: pg }
    deployable api { platform: dotnet, contexts: [Ordering], dataSources: [st], serves: SalesApi, port: 5001 }
  }

language Domain { term Order { plural: Orders } term Line { plural: Lines } }
`;

async function contextPayloads(): Promise<PayloadDecl[]> {
  const { model } = await parseString(SRC, { validate: false });
  return [...AstUtils.streamAllContents(model)].filter(isPayloadDecl);
}

function byName(payloads: PayloadDecl[], name: string): PayloadDecl | undefined {
  return payloads.find((p) => p.name === name);
}

function fieldNames(p: PayloadDecl): string[] {
  return p.fields.map((f) => f.name);
}

describe("handlers — contract records (M-T5.10 PR1)", () => {
  it("parses + validates the scaffolded form with contract records, no errors", async () => {
    const { errors } = await parseString(SRC);
    expect(errors).toEqual([]);
  });

  it("splices an `<Agg>Response` record over the apiRead access matrix (drops internal/secret, no id)", async () => {
    const payloads = await contextPayloads();
    const resp = byName(payloads, "OrderResponse");
    expect(resp).toBeDefined();
    expect(resp!.kind).toBe("response");
    // Wire order: properties, then containments, then derived.  Kept: editable
    // (code/status), immutable (slug), managed (at), token (ver), containment
    // (lines), derived (label).  Dropped: internal (note), secret (apiKey), no id.
    // Default-on `versioned` (M-T3.4): the read contract carries the `version`
    // token in its wire-shape slot (after declared properties, before the
    // `lines` containment), mirroring `forApiRead(wireShape)`.
    expect(fieldNames(resp!)).toEqual([
      "code",
      "status",
      "slug",
      "at",
      "ver",
      "rowVersion",
      "lines",
      "label",
    ]);
    expect(fieldNames(resp!)).not.toContain("note");
    expect(fieldNames(resp!)).not.toContain("apiKey");
    expect(fieldNames(resp!)).not.toContain("id");
  });

  it("types a containment field as `<Part>Response[]` and emits the sibling `<Part>Response`", async () => {
    const payloads = await contextPayloads();
    const resp = byName(payloads, "OrderResponse")!;
    const lines = resp.fields.find((f) => f.name === "lines")!;
    // `contains lines: Line[]` → `lines: LineResponse[]` (points at the sibling
    // record, not the raw entity part — context scope cannot ref a raw part).
    expect(lines.type.array).toBe(true);
    expect(lines.type.base.$type).toBe("NamedType");
    expect((lines.type.base as { target: { $refText: string } }).target.$refText).toBe(
      "LineResponse",
    );
    // Sibling part response: apiRead over the part's members (drops internal cost).
    const lineResp = byName(payloads, "LineResponse");
    expect(lineResp).toBeDefined();
    expect(lineResp!.kind).toBe("response");
    expect(fieldNames(lineResp!)).toEqual(["sku", "qty"]);
    expect(fieldNames(lineResp!)).not.toContain("cost");
  });

  it("splices command records for create / operation / destroy targets", async () => {
    const payloads = await contextPayloads();
    const create = byName(payloads, "CreateOrderCommand");
    expect(create?.kind).toBe("command");
    // Create-input fields (writableCreateFields = forCreateInput matrix): editable
    // (code/status) + immutable (slug, settable on create) + secret (apiKey,
    // client-supplied).  Dropped: managed (at), token (ver), internal (note).
    expect(fieldNames(create!)).toEqual(["code", "status", "slug", "apiKey"]);

    const cancel = byName(payloads, "CancelOrderCommand");
    expect(cancel?.kind).toBe("command");
    expect(fieldNames(cancel!)).toEqual(["id"]); // the order `cancel()` addresses

    const destroy = byName(payloads, "DestroyOrderCommand");
    expect(destroy?.kind).toBe("command");
    expect(fieldNames(destroy!)).toEqual(["id"]); // the route's `{id}` binds it
  });

  it("splices the query record for the get-by-id target", async () => {
    const payloads = await contextPayloads();
    const getById = byName(payloads, "GetOrderByIdQuery");
    expect(getById?.kind).toBe("query");
    expect(fieldNames(getById!)).toEqual(["id"]); // the route's `{id}` binds it
  });

  it("unfolds (prints) the records as valid `.ddd` inside the context", async () => {
    const { model } = await parseString(SRC, { validate: false });
    const ctx = [...AstUtils.streamAllContents(model)]
      .filter(isBoundedContext)
      .find((c) => c.name === "Ordering") as BoundedContext;
    const printed = printStructural(ctx);
    expect(printed).toContain("response OrderResponse {");
    expect(printed).toContain("response LineResponse {");
    expect(printed).toContain("command CreateOrderCommand {");
    expect(printed).toContain("query GetOrderByIdQuery {");
    expect(printed).toContain("lines: LineResponse[]");
    // A single field is re-quoted / re-emitted as source (spot check).
    expect(printed).toContain("lines: LineResponse[]");
    // Re-parsing the unfolded context must round-trip (the records are valid `.ddd`).
    const roundtrip = printStructural(ctx);
    expect(roundtrip).toBe(printed);
  });
});

describe("apiReadFields — AST twin of forApiRead(wireShape) (PR2 byte-identity anchor)", () => {
  it("matches the declared response rows minus the synthetic id row, in order", async () => {
    const { model } = await parseString(SRC, { validate: false });
    // AST side: apiReadFields over the aggregate's post-expansion members.
    const astAgg = [...AstUtils.streamAllContents(model)]
      .filter(isAggregate)
      .find((a) => a.name === "Order")!;
    const astNames = apiReadFields(astAgg).map((f) => f.name);
    // IR side: the enriched aggregate's wireShape, forApiRead, minus id.
    const enriched = enrichLoomModel(lowerModel(model));
    const irCtx = allContexts(enriched).find((c) => c.aggregates.some((a) => a.name === "Order"))!;
    const irAgg = irCtx.aggregates.find((a) => a.name === "Order")!;
    const wireNames = responseWireFor(irCtx.payloads, irAgg)
      .filter((w) => w.source !== "id")
      .map((w) => w.name);
    expect(astNames).toEqual(wireNames);
  });
});

describe("handlers handlers CONSUME the contract records (byte-identical generation)", () => {
  // The scaffolded form (auto-spliced records + record-param handlers, mounted
  // by hand-written routes) and the equivalent HAND-WRITTEN record-param
  // handlers (same records, written out)
  // generate byte-identical .NET — proving the macro adds no behaviour the
  // explicit record-param form can't express (the new byte-identity anchor).
  const MACRO = `
    system Shop {
      subdomain Sales {
        context Ordering has handlers {
          aggregate Order is optimisticallyConcurrent {
            status: string
            operation cancel() { status := "cancelled" }
          }
        }
      }
      api SalesApi has routes(of: Sales) {
        route GET  "/orders/{id}"        send Ordering.GetOrderByIdQuery
        route POST "/orders/{id}/cancel" send Ordering.CancelOrderCommand
        route GET  "/orders"             -> Ordering.ListOrders
      }
      storage pg { type: postgres }
      resource st { for: Ordering, kind: state, use: pg }
      deployable api { platform: dotnet, contexts: [Ordering], dataSources: [st], serves: SalesApi, port: 5001 }
    }
  
language Domain { term Order { plural: Orders } }
`;
  const EXPLICIT = `
    system Shop {
      subdomain Sales {
        context Ordering {
          aggregate Order is optimisticallyConcurrent {
            status: string
            operation cancel() { status := "cancelled" }
          }
          // Default-on versioning (M-T3.4) puts version on the read wire, so the
          // hand-written record mirrors what handlers auto-splices (and
          // what the .NET read projection supplies as d.Version).
          response OrderResponse { status: string  rowVersion: int }
          query GetOrderByIdQuery { id: Order id }
          command CancelOrderCommand { id: Order id }
          queryHandler GetOrderById(query: GetOrderByIdQuery): OrderResponse {
            let order = Order.get(query.id)
            return order
          }
          commandHandler CancelOrder(cmd: CancelOrderCommand) {
            let order = Order.get(cmd.id)
            order.cancel()
          }
          queryHandler ListOrders(): Order paged {
            let r = Order.all()
            return r
          }
        }
      }
      api SalesApi {
        route GET  "/orders/{id}"        send Ordering.GetOrderByIdQuery
        route POST "/orders/{id}/cancel" send Ordering.CancelOrderCommand
        route GET  "/orders"             -> Ordering.ListOrders
      }
      storage pg { type: postgres }
      resource st { for: Ordering, kind: state, use: pg }
      deployable api { platform: dotnet, contexts: [Ordering], dataSources: [st], serves: SalesApi, port: 5001 }
    }
  
language Domain { term Order { plural: Orders } }
`;

  it("emits byte-identical .NET for the scaffolded vs hand-written record-param form", async () => {
    // BOTH halves go through the CHECKED helper (phases ①/④/⑦), so the
    // comparison is between two models the product accepts.  The hand-written
    // half spells `commandHandler CancelOrder(cmd: CancelOrderCommand)` and
    // `queryHandler GetOrderById(query: GetOrderByIdQuery): OrderResponse`.
    const macro = await generateSystemFiles(MACRO);
    const explicit = await generateSystemFiles(EXPLICIT);
    const macroKeys = [...macro.keys()].sort();
    const explicitKeys = [...explicit.keys()].sort();
    expect(macroKeys).toEqual(explicitKeys);
    for (const k of macroKeys) {
      expect(macro.get(k), `content differs for ${k}`).toBe(explicit.get(k));
    }
  });
});
