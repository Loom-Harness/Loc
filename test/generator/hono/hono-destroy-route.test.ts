import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";
import { withPlurals } from "../../_helpers/plurals.js";

// ---------------------------------------------------------------------------
// Hono canonical-destroy consumption.
//
// The Hono backend emits a `DELETE /{id}` route + a repo `delete(id)` method
// ONLY when the aggregate has a canonical (unnamed) destroy in the IR —
// declared, or contributed by the `crud` macro.  Aggregates without one
// keep their existing route/repo files byte-for-byte (no DELETE), so this is
// purely additive.  See routes-builder.ts + repository-builder.ts.
// ---------------------------------------------------------------------------

const FIXTURE = `system AcmeDel {
  subdomain Ops {
    context Ops has handlers {
      // crud injects a canonical create + destroy + update.
      aggregate Widget is optimisticallyConcurrent, has crud {
        label: string
        size: int
      }
      // Plain aggregate — no lifecycle actions, so no DELETE route.
      aggregate Gadget is optimisticallyConcurrent {
        name: string
      }
    }
  }
  api OpsApi has routes(of: Ops)
  storage pg { type: postgres }
  resource opsState { for: Ops, kind: state, use: pg }
  deployable opsApi {
    platform: node
    contexts: [Ops]
    dataSources: [opsState]
    serves: OpsApi
    port: 3000
  }
}
`;

async function build() {
  return await generateSystemFiles(withPlurals(FIXTURE));
}

function find(files: Map<string, string>, re: RegExp): string {
  for (const [k, v] of files) if (re.test(k)) return v;
  throw new Error(`no file matched ${re}`);
}

describe("Hono canonical-destroy → DELETE route", () => {
  it("emits a DELETE /{id} route for the crud (lifecycle-bearing) aggregate", async () => {
    const files = await build();
    const routes = find(files, /ops-api\/routes\.ts$/);
    const dispatch = find(files, /ops\/dispatch\.ts$/);
    expect(routes).toContain('method: "delete"');
    expect(routes).toContain('path: "/widgets/{id}"');
    // Canonical operationId token → camelId(["destroy","Widget"]).
    expect(routes).toContain('operationId: "destroyWidget"');
    // 404 guard then hard delete.
    expect(dispatch).toContain("await widgets.getById(cmd.id);");
    expect(dispatch).toContain("await widgets.remove(await destroyWidget(work, widget");
    expect(routes).toContain("return answerEmpty(c, 204);");
    // Still-referenced → 409 (the shared error ladder maps ReferencedInUseError).
    // The SQLSTATE is `restrict_violation` (23001), not `foreign_key_violation`
    // (23503): the FK is emitted `ON DELETE RESTRICT`, and a RESTRICT check raises
    // its own code.  23503 stays in the set for a NO ACTION FK.
    expect(dispatch).toContain(
      '["23001", "23503"].includes(((err as { code?: string }).code ?? (err as { cause?: { code?: string } }).cause?.code) as string)',
    );
    expect(dispatch).toContain('throw new ReferencedInUseError("Widget")');
  });

  it("emits an `async delete(id)` method on the crud aggregate's repository", async () => {
    const files = await build();
    const repo = find(files, /widget\.repository\.ts$/i);
    expect(repo).toContain(
      "async delete(id: Ids.WidgetId, expectedVersion?: number): Promise<void>",
    );
    expect(repo).toContain("tx.delete(schema.widgets).where(and(eq(schema.widgets.id, id), ");
  });

  it("does NOT emit a DELETE route or delete() for a plain aggregate (gating)", async () => {
    const files = await build();
    const routes = find(files, /ops-api\/routes\.ts$/);
    const dispatch = find(files, /ops\/dispatch\.ts$/);
    expect(routes).not.toMatch(/method: "delete",\s+path: "\/gadgets\/\{id\}"/);
    expect(dispatch).not.toMatch(/gadgets\.(delete|remove)\(/);
    const repo = find(files, /gadget\.repository\.ts$/i);
    expect(repo).not.toContain("async delete(");
  });
});
