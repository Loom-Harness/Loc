import { AstUtils } from "langium";
import { NodeFileSystem } from "langium/node";
import { parseHelper } from "langium/test";
import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { stmtHasProv } from "../../src/ir/util/prov-id.js";
import { createDddServices } from "../../src/language/ddd-module.js";
import { isProperty, type Model, type Property } from "../../src/language/generated/ast.js";
import { captureSnapshots } from "../../src/system/loomsnap.js";
import { type ChainEntry, serializeEntry } from "../../src/system/migration-chain.js";
import { diagText } from "../_helpers/diagnostics.js";
import {
  generateEvolvedSystemFiles,
  generateSystemFiles,
  recordChain,
} from "../_helpers/generate.js";
import { nodeFile } from "../_helpers/node-layout.js";

// ---------------------------------------------------------------------------
// `provenanced` stored-field modifier — per-write-site rule snapshots
// instrumented on the TypeScript/Hono backend.  Covers the grammar flag,
// IR lowering, code emission + emission toggle, and the `ddd snapshot`
// capture artefact.
// ---------------------------------------------------------------------------

const services = createDddServices(NodeFileSystem);
const parse = parseHelper<Model>(services.Ddd);

async function parseModel(
  src: string,
): Promise<{ model: Model; errors: string[]; warnings: string[] }> {
  const doc = await parse(src, { validation: true });
  const diags = doc.diagnostics ?? [];
  return {
    model: doc.parseResult.value,
    errors: diags.filter((d) => d.severity === 1).map(diagText),
    warnings: diags.filter((d) => d.severity === 2).map(diagText),
  };
}

const SYSTEM = (body: string) => `
system S {
  subdomain M {
    context C has handlers {
      aggregate Cart {
        label: string
        derived display: string = label
        total: int provenanced
        discount: int
${body}
        operation applyTotal(base: int, qty: int) {
          total := base * qty - discount
        }
      }
      criterion CartsByLabel(label: string) of Cart = this.label == label
    }
  }
  storage pg { type: postgres }
  resource cState { for: C, kind: state, use: pg }
  api MApi has routes(of: M)
  deployable api { platform: node, contexts: [C], dataSources: [cState], port: 3000, serves: MApi }
}

language Domain { term Cart { plural: Carts } }
`;

describe("provenanced — grammar", () => {
  it("sets Property.provenanced on a stored field", async () => {
    const { model, errors } = await parseModel(SYSTEM(""));
    expect(errors).toEqual([]);
    const prop = findProperty(model, "Cart", "total");
    expect(prop.provenanced).toBe(true);
    expect(findProperty(model, "Cart", "discount").provenanced).toBeFalsy();
  });

  it("provenanced property in an aggregate with a `derived display` parses cleanly", async () => {
    // Display is now a `derived display: string = ...` clause on the
    // aggregate, not a property annotation; it is structurally
    // orthogonal to `provenanced`, which stays on the property.
    const src = SYSTEM("").replace("label: string\n", "label: string provenanced\n");
    const { model, errors } = await parseModel(src);
    expect(errors).toEqual([]);
    const label = findProperty(model, "Cart", "label");
    expect(label.provenanced).toBe(true);
  });

  it("is rejected on a `derived` member (grammar guard)", async () => {
    const src = SYSTEM("        derived doubled: int provenanced = total * 2\n");
    const { errors } = await parseModel(src);
    expect(errors.length).toBeGreaterThan(0);
  });

  // `provenanced` / `sensitive(...)` / the access modifier parse in ANY
  // order relative to each other (`ddd.langium`'s `Property` rule — a
  // repeating alternation, since Langium's true unordered-group operator
  // rejects optional-cardinality elements). This used to be a fixed-order
  // footgun: appending `provenanced` to a field that already had a later
  // modifier — the natural instinct when marking an *existing*
  // `sensitive(...)` / access field provenanced — was a parse error, not a
  // validation warning. `= default` / `check ...` still must come LAST
  // (kept out of the reorderable set deliberately — `Expression` can end in
  // a bare identifier, and the access-modifier names double as valid
  // identifiers, so an unconsumed flag keyword after an in-progress default
  // risks the expression greedily swallowing it).
  describe("provenanced — flag-modifier order", () => {
    const aggWith = (fieldLine: string) => `
system S { subdomain M { context C has handlers {
  aggregate Cart { ${fieldLine}
    operation noop() { }
  }
} } api MApi has routes(of: M) deployable api { platform: node, contexts: [C], port: 3000, serves: MApi } }

language Domain { term Cart { plural: Carts } }
`;

    it("parses when `provenanced` precedes sensitivity, access, and a default", async () => {
      const src = aggWith("total: int provenanced sensitive(pii) managed = 0");
      const { errors } = await parseModel(src);
      expect(errors).toEqual([]);
    });

    it("parses when `provenanced` is written after `sensitive(...)` (regression)", async () => {
      const src = aggWith("total: int sensitive(pii) provenanced");
      const { model, errors } = await parseModel(src);
      expect(errors).toEqual([]);
      const prop = findProperty(model, "Cart", "total");
      expect(prop.provenanced).toBe(true);
      expect(prop.sensitivity?.tags).toEqual(["pii"]);
    });

    it("parses when `provenanced` is written after an access modifier (regression)", async () => {
      const src = aggWith("total: int managed provenanced");
      const { model, errors } = await parseModel(src);
      expect(errors).toEqual([]);
      const prop = findProperty(model, "Cart", "total");
      expect(prop.provenanced).toBe(true);
      expect(prop.access).toBe("managed");
    });

    it("parses with all three flags in a third order (access, provenanced, sensitivity)", async () => {
      const src = aggWith("total: int managed provenanced sensitive(pii, phi)");
      const { model, errors } = await parseModel(src);
      expect(errors).toEqual([]);
      const prop = findProperty(model, "Cart", "total");
      expect(prop.provenanced).toBe(true);
      expect(prop.access).toBe("managed");
      expect(prop.sensitivity?.tags).toEqual(["pii", "phi"]);
    });

    it("is still a PARSE error when written after a `= default`", async () => {
      // `default` / `check` stay fixed-last — not part of the reorderable
      // flag set (see the block comment above).
      const src = aggWith("total: int = 0 provenanced");
      const { errors } = await parseModel(src);
      expect(errors.length).toBeGreaterThan(0);
    });
  });
});

describe("provenanced — validation", () => {
  it("warns when a provenanced field is never written", async () => {
    // `total` is provenanced but no operation assigns it here.
    const src = `
system S { subdomain M { context C has handlers {
  aggregate Cart is optimisticallyConcurrent {
    label: string
    derived display: string = label
    total: int provenanced
    operation noop(x: int) { precondition x > 0 }
  }
  criterion CartsByLabel(label: string) of Cart = this.label == label
} } api MApi has routes(of: M) deployable api { platform: node, contexts: [C], port: 3000, serves: MApi } }

language Domain { term Cart { plural: Carts } }
`;
    const { warnings } = await parseModel(src);
    expect(warnings.some((w) => /Provenanced field 'total'.*never written/.test(w))).toBe(true);
  });

  it("does not warn when the field is written", async () => {
    const { warnings } = await parseModel(SYSTEM(""));
    expect(warnings.some((w) => /never written/.test(w))).toBe(false);
  });
});

describe("provenanced — IR lowering", () => {
  it("flags the field and attaches a prov snapshot to the write-site", async () => {
    const { model, errors } = await parseModel(SYSTEM(""));
    expect(errors).toEqual([]);
    const loom = enrichLoomModel(lowerModel(model));
    const cart = loom.systems[0]!.subdomains[0]!.contexts[0]!.aggregates[0]!;
    expect(cart.fields.find((f) => f.name === "total")?.provenanced).toBe(true);

    const op = cart.operations.find((o) => o.name === "applyTotal")!;
    const writes = op.statements.filter(stmtHasProv);
    expect(writes).toHaveLength(1);
    const prov = writes[0]!.prov;
    expect(prov.target).toEqual({ type: "Cart", field: "total" });
    expect(prov.exprText).toBe("base * qty - discount");
    expect(prov.snapshotId).toMatch(/^[0-9a-f]{8}$/);
  });

  it("leaves non-provenanced writes without a snapshot", async () => {
    // discount is not provenanced — an op assigning it carries no prov.
    const src = SYSTEM("        operation setDiscount(d: int) { discount := d }\n");
    const { model } = await parseModel(src);
    const loom = enrichLoomModel(lowerModel(model));
    const cart = loom.systems[0]!.subdomains[0]!.contexts[0]!.aggregates[0]!;
    const op = cart.operations.find((o) => o.name === "setDiscount")!;
    expect(op.statements.some(stmtHasProv)).toBe(false);
  });

  it("derives a content-addressed, stable snapshotId (same rule ⇒ same id)", async () => {
    const a = enrichLoomModel(lowerModel((await parseModel(SYSTEM(""))).model));
    const b = enrichLoomModel(lowerModel((await parseModel(SYSTEM(""))).model));
    const idOf = (loom: typeof a) =>
      loom.systems[0]!.subdomains[0]!.contexts[0]!.aggregates[0]!.operations.find(
        (o) => o.name === "applyTotal",
      )!.statements.filter(stmtHasProv)[0]!.prov.snapshotId;
    expect(idOf(a)).toBe(idOf(b));
  });
});

describe("provenanced — TypeScript emission", () => {
  it("emits the lineage types and the co-located backing field + history buffer", async () => {
    const files = await generateSystemFiles(SYSTEM(""));
    expect(files.has("api/kernel/provenance.ts")).toBe(true);
    expect(files.get("api/kernel/provenance.ts")!).toContain("export interface ProvLineage");
    const cart = files.get("api/c/cart.ts")!;
    expect(cart).toContain('import { type ProvLineage } from "../kernel/provenance";');
    // co-located backing field + getter + history buffer + drain
    expect(cart).toContain("private _total_provenance: ProvLineage | null;");
    expect(cart).toContain("get total_provenance(): ProvLineage | null");
    expect(cart).toContain("private _provTraces: ProvLineage[] = [];");
    expect(cart).toContain("drainProv(): ProvLineage[]");
    // inputs captured before the mutation, then both sinks fed
    expect(cart).toMatch(/const __prov_\d+ = \[.*\];\n\s*this\._total =/);
    expect(cart).toMatch(/this\._total_provenance = __lin_\d+;/);
    expect(cart).toMatch(/this\._provTraces\.push\(__lin_\d+\);/);
  });

  it("persists the co-located column and the history table in the schema", async () => {
    const files = await generateSystemFiles(SYSTEM(""));
    const schema = nodeFile(files, "api/db/schema.ts")!;
    expect(schema).toContain("  jsonb,\n} from");
    expect(schema).toContain('total_provenance: jsonb("total_provenance").$type<');
    // In the context's schema, behind the per-aggregate lookup the writers use.
    expect(schema).toContain(
      'export const cProvenanceRecords = cSchema.table("provenance_records"',
    );
    expect(schema).toContain(
      "export const provenanceRecordsOf = {\n  C: {\n    Cart: cProvenanceRecords,",
    );
  });

  // `db/schema.ts` (Drizzle) declares the co-located `<field>_provenance`
  // column and the `cProvenanceRecords` table above; both must also exist in
  // the SQL the boot-time `migrate(...)` applies.  They are ordinary
  // MigrationsIR DDL, so they arrive in the chain's own generations — never in
  // a separate out-of-chain migration.
  describe("provenanced — TypeScript migration", () => {
    it("creates the co-located column and the history table in the context's Initial", async () => {
      const files = await generateSystemFiles(SYSTEM(""));
      const initial = (chain: string) =>
        [...files.entries()].find(([k]) =>
          new RegExp(`migrations/[^/]+/[^/]+/\\d+_${chain}_initial\\.sql$`).test(k),
        )?.[1];
      // Schema-qualified: the deployable binds a `resource` for context C, so
      // its tables live in the `c` Postgres schema — the shape a real user gets.
      expect(initial("c")).toMatch(
        /CREATE TABLE "c"\."carts" \([^;]*"total_provenance" JSONB NULL/,
      );
      // The history table is the context's, in its schema and its chain.
      expect(initial("c")).toContain('CREATE TABLE "c"."provenance_records" (');
      expect(initial("c")).toContain('"snapshot_id" TEXT NOT NULL');
      // No out-of-chain migration beside it: the deployable chain holds only
      // the deployable's runtime tables.
      const sqlFiles = [...files.keys()]
        .filter((k) => k.startsWith("api/migrations/contexts/") && k.endsWith(".sql"))
        .sort();
      expect(sqlFiles).toHaveLength(1);
      const journal = JSON.parse(files.get("api/migrations/contexts/C/meta/_journal.json")!);
      expect(journal.entries.map((e: { tag: string }) => e.tag)).toEqual(
        sqlFiles.map((f) =>
          f
            .split("/")
            .pop()!
            .replace(/\.sql$/, ""),
        ),
      );
    });

    it("marking an existing field `provenanced` adds its column in a NEW generation", async () => {
      // A field marked `provenanced` after the aggregate already had
      // migrations.  The applied Initial must stay byte-identical (a changed
      // applied migration never re-runs, and Flyway refuses its checksum), and
      // the column arrives in the next generation, which sorts above it.
      const before = SYSTEM("");
      const after = before.replace("discount: int", "discount: int provenanced");
      const v1 = await generateEvolvedSystemFiles([before]);
      const v2 = await generateEvolvedSystemFiles([before, after]);
      const migs = (files: Map<string, string>) =>
        [...files.keys()]
          .filter((k) => /^api\/migrations\/contexts\/C\/[^/]+\.sql$/.test(k))
          .sort();
      expect(migs(v1)).toHaveLength(1);
      expect(migs(v2)).toHaveLength(2);
      for (const initial of migs(v1)) expect(v2.get(initial)).toBe(v1.get(initial));
      const added = v2.get(migs(v2)[1]!)!;
      // `IF NOT EXISTS`: a database deployed while these columns came from a
      // hand-emitted migration outside the chain may already hold one.
      expect(added).toBe(
        'ALTER TABLE "c"."carts" ADD COLUMN IF NOT EXISTS "discount_provenance" JSONB NULL;\n',
      );
      const journal = JSON.parse(v2.get("api/migrations/contexts/C/meta/_journal.json")!);
      const whens = journal.entries.map((e: { when: number }) => e.when);
      expect(whens).toEqual([...whens].sort((a, b) => a - b));
      expect(new Set(whens).size).toBe(whens.length);
    });

    it("emits no provenance migration when nothing is provenanced", async () => {
      const src = SYSTEM("").replace("total: int provenanced", "total: int");
      const files = await generateSystemFiles(src);
      const sql = [...files.entries()].filter(([k]) =>
        /^api\/migrations\/contexts\/[^/]+\/[^/]+\.sql$/.test(k),
      );
      expect(sql).toHaveLength(1);
      expect(sql[0]![1]).not.toContain("provenance");
    });

    it("records the lineage column in the chain, without its derivation stamp", async () => {
      const before = SYSTEM("");
      const after = before.replace("discount: int", "discount: int provenanced");
      const all = await recordChain([before, after]);
      const chain = { entries: all.entries.filter((e) => e.chain === "context") };
      expect(chain.entries.map((e) => e.name)).toEqual(["Initial", "Gen1"]);
      // The committed entry file carries the column as plain schema …
      const carts = (i: number) =>
        (JSON.parse(serializeEntry(chain.entries[i]!)) as ChainEntry).schema.tables.find(
          (t) => t.name === "carts",
        )!.columns;
      expect(carts(0).find((c) => c.name === "total_provenance")).toEqual({
        name: "total_provenance",
        type: { kind: "json" },
        nullable: true,
      });
      expect(carts(1).map((c) => c.name)).toContain("discount_provenance");
      // … and the step that adds it is the IF NOT EXISTS add.
      expect(chain.entries[1]!.steps).toEqual([
        expect.objectContaining({
          op: "addColumn",
          table: "carts",
          column: expect.objectContaining({ name: "discount_provenance", nullable: true }),
          ifNotExists: true,
        }),
      ]);
    });

    it("dropping `provenanced` drops the lineage column as a destructive step", async () => {
      // `discount` stays provenanced, so the history table stays too.
      const before = SYSTEM("").replace("discount: int", "discount: int provenanced");
      const after = before.replace("total: int provenanced", "total: int");
      await expect(recordChain([before, after], { allowDestructive: false })).rejects.toThrow(
        /total_provenance/,
      );
      const chain = await recordChain([before, after]);
      expect(chain.entries.filter((e) => e.chain === "context")[1]!.steps).toEqual([
        expect.objectContaining({ op: "dropColumn", table: "carts", name: "total_provenance" }),
      ]);
    });
  });

  it("flushes the history transactionally and rides the lineage on the wire", async () => {
    const files = await generateSystemFiles(SYSTEM(""));
    // The scaffolded command handler's dispatch owns the transaction.
    const dispatch = files.get("api/c/dispatch.ts")!;
    expect(dispatch).toContain("await db.transaction(async (tx) => {");
    expect(dispatch).toContain("const __prov_o = o.drainProv();");
    expect(dispatch).toContain("for (const t of __prov_o) {");
    expect(dispatch).toContain("tx.insert(schema.provenanceRecordsOf.C.Cart).values({");
    const routes = files.get("api/m-api/cart.routes.ts")!;
    // The lineage rides INSIDE the provenanced field's own response key as the
    // `Provenanced<T>` carrier (M-T6.12) — no trailing `total_provenance`
    // sibling — over the shared nullable lineage schema.
    expect(routes).toContain("const ProvenanceLineage = z.object({");
    expect(routes).toContain(
      'total: z.object({ value: z.number().int().openapi({ format: "int32" }), lineage: ProvenanceLineage.nullable() }),',
    );
    expect(routes).not.toContain("total_provenance: ProvenanceLineage");
    // The serializer folds the domain's split pair (value property + co-located
    // lineage getter) into that one carrier.
    const repo = files.get("api/c/cart.repository.ts")!;
    expect(files.get("api/c/cart.wire.ts")!).toContain(
      "total: { value: root.total, lineage: root.total_provenance ?? null }",
    );
    // The PERSISTENCE row still writes the two columns apart — storage is
    // unchanged by the wire fold.
    expect(repo).toContain("total_provenance: aggregate.total_provenance");
  });

  it("stamps the request correlation id + scope id + actor id onto each provenance row", async () => {
    const files = await generateSystemFiles(SYSTEM(""));
    const schema = nodeFile(files, "api/db/schema.ts")!;
    expect(schema).toContain('correlationId: text("correlation_id")');
    expect(schema).toContain('scopeId: text("scope_id")');
    expect(schema).toContain('actorId: text("actor_id")');
    expect(schema).toContain('index("provenance_records_correlation_idx").on(t.correlationId)');
    const routes = files.get("api/c/dispatch.ts")!;
    expect(routes).toContain("import {\n  requestContext");
    expect(routes).toContain("const __provCtx_o = requestContext();");
    // Inside the drainProv loop, each row carries the carrier ids.
    expect(routes).toContain("correlationId: __provCtx_o?.correlationId ?? null,");
    expect(routes).toContain("scopeId: __provCtx_o?.scopeId ?? null,");
    // The carrier's who-computed slice (request-context.md): the principal id.
    expect(routes).toContain("actorId: __provCtx_o?.actorId ?? null,");
  });

  it("emits nothing when no field is provenanced (toggle off)", async () => {
    const src = SYSTEM("").replace("total: int provenanced", "total: int");
    const files = await generateSystemFiles(src);
    expect(files.has("api/kernel/provenance.ts")).toBe(false);
    expect(files.get("api/c/cart.ts")).not.toContain("ProvLineage");
    expect(nodeFile(files, "api/db/schema.ts")).not.toContain("provenance_records");
    expect(files.get("api/c/dispatch.ts")).not.toContain("drainProv");
  });

  it("does not auto-emit a snapshot artefact on generate", async () => {
    const files = await generateSystemFiles(SYSTEM(""));
    expect([...files.keys()].some((p) => p.startsWith("provenance/"))).toBe(false);
  });
});

describe("provenanced — snapshot capture", () => {
  it("captures one timestamped+GUID file whose ids match the generated lineage", async () => {
    const { model } = await parseModel(SYSTEM(""));
    const loom = enrichLoomModel(lowerModel(model));
    const snaps = captureSnapshots(loom);
    expect(snaps.size).toBe(1);
    const [name, content] = [...snaps][0]!;
    expect(name).toMatch(/^provenance\/\d{8}T\d{6}Z-[0-9a-f-]+\.json$/);
    const doc = JSON.parse(content);
    expect(doc.system).toBe("S");
    // the write-site's snapshotId appears both in the artefact and in code.
    const id = Object.keys(doc.snapshots)[0]!;
    const gen = (await generateSystemFiles(SYSTEM(""))).get("api/c/cart.ts")!;
    expect(gen).toContain(`snapshotId: ${JSON.stringify(id)}`);
    expect(doc.snapshots[id].expression.text).toBe("base * qty - discount");
  });

  it("labels the envelope with the host-supplied commit, else 'uncommitted'", async () => {
    const { model } = await parseModel(SYSTEM(""));
    const loom = enrichLoomModel(lowerModel(model));
    const envelope = (snaps: Map<string, string>) => JSON.parse([...snaps.values()][0]!);
    expect(envelope(captureSnapshots(loom, { commitHash: "abc123" })).commitHash).toBe("abc123");
    expect(envelope(captureSnapshots(loom)).commitHash).toBe("uncommitted");
  });

  it("captures nothing when no provenanced field is written", async () => {
    const src = SYSTEM("").replace("total: int provenanced", "total: int");
    const { model } = await parseModel(src);
    const loom = enrichLoomModel(lowerModel(model));
    expect(captureSnapshots(loom).size).toBe(0);
  });
});

// A workflow calls aggregate operations inline; the provenanced writes they
// make used to be dropped (only the per-operation HTTP route flushed them).
// The workflow now flushes provenance for its saved aggregates, inside a CHILD
// frame so the rows carry their call-structure scope (parentId = the request).
const SYSTEM_WF = `
system S {
  subdomain M {
    context C has handlers {
      aggregate Cart is optimisticallyConcurrent {
        label: string
        total: int provenanced
        discount: int
        operation applyTotal(base: int, qty: int) {
          total := base * qty - discount
        }
      }
      workflow buildCart {
        create(base: int, qty: int) {
          let cart = Cart.create(label: "seed", discount: 0, total: 0)
          cart.applyTotal(base, qty)
        }
      }
    }
  }
  storage pg { type: postgres }
  resource cState { for: C, kind: state, use: pg }
  api MApi has routes(of: M)
  deployable api { platform: node, contexts: [C], dataSources: [cState], port: 3000, serves: MApi }
}

language Domain { term Cart { plural: Carts } }
`;

describe("provenanced — workflow capture", () => {
  it("flushes provenance for workflow-driven writes inside a child frame", async () => {
    const files = await generateSystemFiles(SYSTEM_WF);
    const wf = files.get("api/host/workflows.ts")!;
    expect(wf).toBeDefined();
    // The workflow body runs in a child frame so its provenance rows record a
    // distinct scope under the request (parentId chains to the root).
    expect(wf).toContain("await runInChildContext(async () => {");
    // The saved aggregate's accumulated lineage is drained + persisted —
    // previously these writes were lost (no flush in the workflow path).
    expect(wf).toContain("for (const t of cart.drainProv()) {");
    expect(wf).toContain(".insert(schema.provenanceRecordsOf.C.Cart).values({");
    expect(wf).toContain("parentId: reqCtx?.parentId ?? null,");
    expect(wf).toContain("actorId: reqCtx?.actorId ?? null,");
    // Imports threaded by the body scan.
    expect(wf).toContain('import { randomUUID } from "node:crypto";');
    expect(wf).toMatch(/import \{[^}]*runInChildContext[^}]*\} from "\.\.\/platform\/obs\/als"/);
    expect(wf).toMatch(/import \* as schema from "\.\/schema"/);
    // The history table carries the call-structure column on Hono too.
    const schema = nodeFile(files, "api/db/schema.ts")!;
    expect(schema).toContain('parentId: text("parent_id")');
  });

  it("leaves provenance-free workflows without a flush or child frame", async () => {
    // Drop `provenanced` → no aggregate has a prov write-site → no flush, and
    // the workflow body stays in the root frame (byte-identical to before).
    const src = SYSTEM_WF.replace("total: int provenanced", "total: int");
    const wf = (await generateSystemFiles(src)).get("api/host/workflows.ts")!;
    expect(wf).not.toContain("runInChildContext");
    expect(wf).not.toContain("drainProv");
  });
});

// An event-triggered reactor (`on <Event>`) also invokes ops inline, so a
// provenanced write it makes used to be dropped (the reactor never drained it).
// It now flushes inside a child frame, exactly like the workflow command path.
const SYSTEM_REACTOR = `
system S {
  subdomain M {
    context C has handlers {
      aggregate Order is optimisticallyConcurrent { customerId: string  status: string }
      aggregate Shipment is optimisticallyConcurrent {
        orderRef: Order id
        fee: int provenanced
        operation rate(base: int) { fee := base * 2 }
      }
      event OrderPlaced { order: Order id, at: datetime }
      event ShipmentRequested { shipment: Shipment id, order: Order id, at: datetime }
      channel Lifecycle { carries: [OrderPlaced, ShipmentRequested]  delivery: broadcast  retention: ephemeral }
      workflow Fulfillment {
        orderId: Order id
        create(p: OrderPlaced) by p.order {
          let ship = Shipment.create(orderRef: p.order, fee: 0)
          emit ShipmentRequested { shipment: ship.id, order: p.order, at: now() }
        }
        on(s: ShipmentRequested) by s.order {
          let ship = Shipment.get(s.shipment)
          ship.rate(10)
        }
      }
    }
  }
  storage pg { type: postgres }
  resource cState { for: C, kind: state, use: pg }
  api MApi has routes(of: M)
  deployable api { platform: node, contexts: [C], dataSources: [cState], port: 3000, serves: MApi }
}

language Domain { term Order { plural: Orders } term Shipment { plural: Shipments } term Fulfillment { plural: Fulfillments } }
`;

describe("provenanced — reactor capture", () => {
  it("flushes provenance for reactor-driven writes inside a child frame", async () => {
    const wf = (await generateSystemFiles(SYSTEM_REACTOR)).get("api/host/workflows.ts")!;
    expect(wf).toBeDefined();
    // The reactor's inline op-call drains + persists its lineage (previously
    // dropped), in a child frame so the rows carry their call-structure scope.
    expect(wf).toContain("await runInChildContext(async () => {");
    expect(wf).toContain("for (const t of ship.drainProv()) {");
    expect(wf).toContain(".insert(schema.provenanceRecordsOf.C.Shipment).values({");
    expect(wf).toContain("parentId: reqCtx?.parentId ?? null,");
    // The route-to-existing drop+log guard stays at function level, before the
    // frame opens (the early return must not be swallowed by the wrapper).
    expect(wf).toMatch(/event_unrouted[\s\S]*?return;[\s\S]*?await runInChildContext/);
  });

  it("leaves a provenance-free reactor without a flush or child frame", async () => {
    const src = SYSTEM_REACTOR.replace("fee: int provenanced", "fee: int");
    const wf = (await generateSystemFiles(src)).get("api/host/workflows.ts")!;
    expect(wf).not.toContain("runInChildContext");
    expect(wf).not.toContain("drainProv");
  });
});

function findProperty(model: Model, agg: string, field: string): Property {
  for (const node of AstUtils.streamAst(model)) {
    if (
      isProperty(node) &&
      node.name === field &&
      AstUtils.getContainerOfType(
        node,
        (n): n is import("../../src/language/generated/ast.js").Aggregate =>
          n.$type === "Aggregate",
      )?.name === agg
    ) {
      return node;
    }
  }
  throw new Error(`property ${agg}.${field} not found`);
}
