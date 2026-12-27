// The built-in `AuditEntry` aggregate (`AUDIT_STORE`,
// `src/util/builtin-aggregates.ts`; `src/language/builtin-audit-entries.ts`):
// which contexts see it, that it is write-once, that its generated table
// agrees with its descriptor, and that a frozen backend refuses it.  Its
// runtime behaviour on node is the `audit-entry-store` corpus fixture.

import { describe, expect, it } from "vitest";
import { refusesAlways } from "../../src/ir/plan/save-preconditions.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { AUDIT_STORE } from "../../src/util/builtin-aggregates.js";
import { AUDIT_KINDS } from "../../src/util/builtin-type-names.js";
import { snake } from "../../src/util/naming.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { buildLoomModel, buildLoomModelUnchecked, enrichedContexts } from "../_helpers/ir.js";
import { nodeFile } from "../_helpers/node-layout.js";
import { parseString } from "../_helpers/parse.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const system = (opts: { platform?: string; ctx?: string; top?: string } = {}) => `
system S {
  ${opts.top ?? ""}
  subdomain M {
    context C has handlers {
      aggregate Order has crud { n: string }
      ${opts.ctx ?? "policy { read AuditEntry requires true }"}
    }
  }
  api A has routes(of: M)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: ${platformSource(opts.platform ?? "node")} contexts: [C] dataSources: [st] serves: A port: 4000 }
}`;

const TENANT = `user { id: string  tenantId: Organization id }
  subdomain Reg { tenancy using Organization context R { aggregate Organization has crud { name: string } } }`;

describe("built-in AuditEntry", () => {
  it("a context that names it holds an append-only AuditEntry with no operations", async () => {
    const ctx = enrichedContexts(await buildLoomModel(system())).find((c) => c.name === "C")!;
    const agg = ctx.aggregates.find((a) => a.name === "AuditEntry");
    expect(agg?.builtin).toBe(true);
    expect(agg?.operations).toEqual([]);
    expect(refusesAlways(agg!, "update")).toBe(true);
    expect(refusesAlways(agg!, "delete")).toBe(true);
    expect(ctx.repositories.map((r) => r.name)).toContain("AuditEntries");
    expect(ctx.enums.map((e) => e.name)).toContain("AuditKind");
  });

  it("a handler over the repository is use enough", async () => {
    const src = system({
      ctx: `query Trail { }  queryHandler Trail(q: Trail): AuditEntryResponse paged {
        let r = AuditEntries.all()
        return r
      }`,
    });
    const ctx = enrichedContexts(await buildLoomModel(src)).find((c) => c.name === "C")!;
    expect(ctx.aggregates.some((a) => a.name === "AuditEntry")).toBe(true);
  });

  it("is read by its own name, as any aggregate is", async () => {
    const trail = (read: string) =>
      system({
        ctx: `query Trail { }  queryHandler Trail(q: Trail): AuditEntryResponse paged {
        let r = ${read}.all()
        return r
      }
      criterion TrailOf(row: string) of AuditEntry = targetId == row
      query Of { row: string }
      queryHandler Of(q: Of): AuditEntryResponse paged {
        let r = ${read}.all(TrailOf(q.row))
        return r
      }`,
      });
    expect((await parseString(trail("AuditEntry"), { validate: true })).errors).toEqual([]);
    const byName = await generateSystemFiles(trail("AuditEntry"));
    const byRepository = await generateSystemFiles(trail("AuditEntries"));
    expect([...byName]).toEqual([...byRepository]);
  });

  it("a context that names neither sees none of it", async () => {
    const ctx = enrichedContexts(await buildLoomModel(system({ ctx: "" }))).find(
      (c) => c.name === "C",
    )!;
    expect(ctx.aggregates.some((a) => a.builtin)).toBe(false);
    expect(ctx.enums.some((e) => e.name === "AuditKind")).toBe(false);
  });

  it("under tenancy it is tenant-owned", async () => {
    const ctx = enrichedContexts(await buildLoomModel(system({ top: TENANT }))).find(
      (c) => c.name === "C",
    )!;
    const agg = ctx.aggregates.find((a) => a.name === "AuditEntry");
    expect(agg?.fields.map((f) => f.name)).toContain("tenantId");
    expect(agg?.capabilities).toEqual(expect.arrayContaining(["appendOnly", "tenantOwned"]));
  });

  it("refuses a write from Loom code (loom.builtin-readonly)", async () => {
    const { diagnostics } = await parseString(
      system({
        ctx: `policy { read AuditEntry requires true }
        command Wipe { entry: Order id }
        commandHandler Wipe(cmd: Wipe) {
          let e = AuditEntries.get(cmd.entry)
          AuditEntries.remove(e)
        }`,
      }),
    );
    expect(diagnostics.map((d) => String(d.code ?? ""))).toContain("loom.builtin-readonly");
  });

  it("an observer's append is use enough, and is the one write admitted", async () => {
    const src = system({ ctx: "" }).replace("has crud {", "has crud, is changeAudited {");
    const { diagnostics } = await parseString(src);
    expect(diagnostics.filter((d) => d.severity === 1).map((d) => d.code)).toEqual([]);
    const ctx = enrichedContexts(await buildLoomModel(src)).find((c) => c.name === "C")!;
    expect(ctx.aggregates.some((a) => a.name === "AuditEntry")).toBe(true);
  });

  it("refuses an append outside an observer (loom.builtin-readonly)", async () => {
    const { diagnostics } = await parseString(
      system({
        ctx: `command Forge { }  commandHandler Forge(cmd: Forge) {
          AuditEntry.create(kind: change, targetType: "Order", targetId: "x", action: "a",
            commandId: "c", at: now())
        }`,
      }),
    );
    expect(diagnostics.map((d) => String(d.code ?? ""))).toContain("loom.builtin-readonly");
  });

  it("reserves its names", async () => {
    for (const name of ["AuditEntries", "AuditEntryResponse", "AuditKind"]) {
      const { diagnostics } = await parseString(`context X { valueObject ${name} { v: int } }`);
      expect(diagnostics.map((d) => d.message).join("\n"), name).toMatch(
        /is a declaration Loom provides/,
      );
    }
  });

  it("refuses a use on a frozen backend (loom.target-frozen-unsupported)", async () => {
    const loom = await buildLoomModelUnchecked(
      system({ platform: "dotnet" }),
      "a frozen backend refuses the audit store it names",
    );
    const refused = validateLoomModel(loom).filter(
      (d) => d.code === "loom.target-frozen-unsupported",
    );
    expect(refused.map((d) => d.message)).toEqual([
      expect.stringMatching(/naming 'AuditEntry'.*built-in aggregates/),
    ]);
  });

  it("node's table agrees with the descriptor: columns, enum check, index", async () => {
    const files = await generateSystemFiles(system());
    const schema = nodeFile(files, "d/db/schema.ts") ?? "";
    const table =
      /export const auditEntriesOf\w+ = \w+Schema\.table\("audit_entries", \{([\s\S]*?)\n\}(?:\)|, \(table\) => )/.exec(
        schema,
      );
    expect(table, "audit_entries table in the drizzle schema").not.toBeNull();
    for (const f of AUDIT_STORE.fields) {
      expect(table![1], f.name).toContain(`("${f.column}"`);
      expect(snake(f.name), f.name).toBe(f.column);
    }
    const sql = [...files]
      .filter(([p]) => p.endsWith(".sql"))
      .map(([, t]) => t)
      .join("\n");
    const ddl = /CREATE TABLE "\w+"\."audit_entries" \(([\s\S]*?)\n\);/.exec(sql);
    expect(ddl, "audit_entries DDL").not.toBeNull();
    for (const f of AUDIT_STORE.fields) expect(ddl![1], f.name).toContain(`"${f.column}"`);
    expect(ddl![1]).toContain(`"kind" IN (${AUDIT_KINDS.map((k) => `'${k}'`).join(", ")})`);
    expect(sql).toMatch(/CREATE INDEX "audit_entries_target_type_target_id_idx"/);
    expect(nodeFile(files, "d/c/auditEntry.repository.ts") ?? "").toContain(
      `SavePreconditionError("Immutable"`,
    );
  });
});
