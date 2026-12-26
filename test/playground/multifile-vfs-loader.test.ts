import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { EmptyFileSystem } from "langium";
import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel, lowerProject, mergeLoomModels } from "../../src/ir/lower/lower.js";
import { createDddServices } from "../../src/language/ddd-module.js";
import type { Model } from "../../src/language/generated/ast.js";
import { loadProjectFromVfs } from "../../web/src/build/project-loader.js";
import { MemoryVfs } from "../../web/src/vfs/memory-vfs.js";
import { generateSystemFilesFromLoom } from "../_helpers/generate.js";
import { nodeFile } from "../_helpers/node-layout.js";
import { asRoots } from "../_helpers/versioned.js";

function makeVfs(files: Record<string, string>): MemoryVfs {
  const vfs = new MemoryVfs();
  vfs.hydrate(Object.entries(asRoots(files)));
  return vfs;
}

describe("playground project loader (VFS-backed)", () => {
  it("loads a single-file project (no imports) just like single-doc parse", async () => {
    const services = createDddServices(EmptyFileSystem);
    const vfs = makeVfs({
      "/workspace/main.ddd": `
        context Sales {
          aggregate Order {
            sku: string
          }
        }
      `,
    });
    const { entry, all } = await loadProjectFromVfs("/workspace/main.ddd", services.shared, vfs);
    expect(all).toHaveLength(1);
    // Langium's URI normalises `inmemory:///x` → `inmemory:/x`; the
    // exact form isn't important, just that it's stable and ends with
    // the VFS path so re-generates land on the same document.
    expect(entry.uri.toString().endsWith("/workspace/main.ddd")).toBe(true);
    expect(entry.uri.toString().startsWith("inmemory:")).toBe(true);
    const errors = (entry.diagnostics ?? []).filter((d) => d.severity === 1);
    expect(errors).toEqual([]);
  });

  it("walks transitive imports through the VFS", async () => {
    const services = createDddServices(EmptyFileSystem);
    const vfs = makeVfs({
      "/workspace/main.ddd": `
        import "./shared/money.ddd"
        import "./orders.ddd"
        system Shop {
          subdomain M { }
          deployable api { platform: node, contexts: [Orders], serves: none
}
        }
      `,
      "/workspace/shared/money.ddd": `
        valueObject Cost {
          amount: decimal
          currency: string
        }
      `,
      "/workspace/orders.ddd": `
        context Orders has handlers {
          aggregate Order {
            total: Cost
          }
        }
      `,
    });

    const { all } = await loadProjectFromVfs("/workspace/main.ddd", services.shared, vfs);
    // main, money, orders.
    expect(all).toHaveLength(3);
    // No parse / resolution errors — root-level Cost resolves
    // across documents.
    const errors = all.flatMap((d) => (d.diagnostics ?? []).filter((x) => x.severity === 1));
    expect(errors.map((e) => e.message)).toEqual([]);

    // Merge + enrich → root Cost present, Order references it.
    const loom = enrichLoomModel(lowerProject(all.map((d) => d.parseResult?.value as Model)));
    expect(loom.rootValueObjects.map((v) => v.name)).toEqual(["Cost"]);
    const allCtxs = [
      ...loom.contexts,
      ...loom.systems.flatMap((s) => s.subdomains.flatMap((m) => m.contexts)),
    ];
    expect(allCtxs.map((c) => c.name)).toContain("Orders");
  });

  it("rejects a missing import with the resolved path in the message", async () => {
    const services = createDddServices(EmptyFileSystem);
    const vfs = makeVfs({
      "/workspace/main.ddd": `
        import "./missing.ddd"
        context X { }
      `,
    });
    await expect(loadProjectFromVfs("/workspace/main.ddd", services.shared, vfs)).rejects.toThrow(
      /import not found in VFS:.*missing\.ddd.*\/workspace\/missing\.ddd/,
    );
  });

  it("detects circular imports", async () => {
    const services = createDddServices(EmptyFileSystem);
    const vfs = makeVfs({
      "/workspace/a.ddd": `
        import "./b.ddd"
        context A { }
      `,
      "/workspace/b.ddd": `
        import "./a.ddd"
        context B { }
      `,
    });
    await expect(loadProjectFromVfs("/workspace/a.ddd", services.shared, vfs)).rejects.toThrow(
      /circular \.ddd import/,
    );
  });

  it("deduplicates a file imported by two paths", async () => {
    const services = createDddServices(EmptyFileSystem);
    const vfs = makeVfs({
      "/workspace/main.ddd": `
        import "./a.ddd"
        import "./b.ddd"
        context Z { }
      `,
      "/workspace/a.ddd": `
        import "./shared.ddd"
        context A { }
      `,
      "/workspace/b.ddd": `
        import "./shared.ddd"
        context B { }
      `,
      "/workspace/shared.ddd": `
        valueObject Shared { v: int }
      `,
    });
    const { all } = await loadProjectFromVfs("/workspace/main.ddd", services.shared, vfs);
    expect(all).toHaveLength(4); // not 5 — shared dedup'd
    const merged = mergeLoomModels(all.map((d) => lowerModel(d.parseResult?.value as Model)));
    expect(merged.rootValueObjects.map((v) => v.name)).toEqual(["Shared"]);
  });

  it("resolves `..` segments and rejects root escape", async () => {
    const services = createDddServices(EmptyFileSystem);
    const vfs = makeVfs({
      "/workspace/sub/main.ddd": `
        import "../shared.ddd"
        context X { }
      `,
      "/workspace/shared.ddd": `
        valueObject Cost { amount: decimal }
      `,
    });
    const { all } = await loadProjectFromVfs("/workspace/sub/main.ddd", services.shared, vfs);
    expect(all).toHaveLength(2);
    expect(all.some((d) => d.uri.toString().endsWith("/workspace/shared.ddd"))).toBe(true);

    const escVfs = makeVfs({
      "/workspace/main.ddd": `
        import "../../etc/passwd"
        context X { }
      `,
    });
    await expect(
      loadProjectFromVfs("/workspace/main.ddd", services.shared, escVfs),
    ).rejects.toThrow(/escapes root/);
  });

  // Mirrors the worker's full pipeline (`build.worker.ts`
  // handleGenerateFromPath path): load via VFS → `lowerProject` →
  // enrich → validate → generate.  Proves the playground
  // wiring actually produces a usable file map for a real
  // multi-file source.
  it("end-to-end: VFS multi-file project produces a system file map", async () => {
    const services = createDddServices(EmptyFileSystem);
    const vfs = makeVfs({
      "/workspace/main.ddd": `
        import "./shared/money.ddd"
        system Tiny {
          subdomain M {
            context Catalog has handlers {
              aggregate Product is optimisticallyConcurrent {
                sku: string
                price: Cost
                create(sku: string, price: Cost) { sku := sku  price := price }
              }
            }
          }
          storage pg { type: postgres }
          resource catalogState { for: Catalog, kind: state, use: pg }
          api CatalogApi has routes(of: M)
          deployable api { platform: node, contexts: [Catalog], dataSources: [catalogState], serves: CatalogApi }
        }
      `,
      "/workspace/shared/money.ddd": `
        valueObject Cost {
          amount: decimal
          currency: string
        }
      `,
    });
    const { all } = await loadProjectFromVfs("/workspace/main.ddd", services.shared, vfs);
    const errors = all.flatMap((d) => (d.diagnostics ?? []).filter((x) => x.severity === 1));
    expect(errors.map((e) => e.message)).toEqual([]);

    const loom = enrichLoomModel(lowerProject(all.map((d) => d.parseResult?.value as Model)));
    const files = await generateSystemFilesFromLoom(loom);

    // Cost emitted into the deployable's kernel value objects.
    const vos = nodeFile(files, "api/domain/value-objects.ts") ?? "";
    expect(vos).toContain("Cost");
    // Product's routes reference Cost via the shared bundle.
    const routes = files.get("api/catalog-api/routes.ts") ?? "";
    expect(routes).toContain('import { Cost } from "../host/value-objects"');
  });

  it("re-generate replays through Langium's reset path (same URI, fresh AST)", async () => {
    const services = createDddServices(EmptyFileSystem);
    const vfs = makeVfs({
      "/workspace/main.ddd": `
        context S { aggregate A { x: int } }
      `,
    });
    const first = await loadProjectFromVfs("/workspace/main.ddd", services.shared, vfs);
    // Mutate via VFS — simulates the editor saving an edit.
    vfs.write("/workspace/main.ddd", `context S { aggregate A { x: int, y: int } }`);
    const second = await loadProjectFromVfs("/workspace/main.ddd", services.shared, vfs);
    // Same URI, but fresh document.
    expect(second.entry.uri.toString()).toBe(first.entry.uri.toString());
    const firstCtx = (first.entry.parseResult?.value as Model)
      .members[0] as import("../../src/language/generated/ast.js").BoundedContext;
    const secondCtx = (second.entry.parseResult?.value as Model)
      .members[0] as import("../../src/language/generated/ast.js").BoundedContext;
    const firstAggMembers = (
      firstCtx.members[0] as import("../../src/language/generated/ast.js").Aggregate
    ).members.length;
    const secondAggMembers = (
      secondCtx.members[0] as import("../../src/language/generated/ast.js").Aggregate
    ).members.length;
    expect(secondAggMembers).toBeGreaterThan(firstAggMembers);
  });

  it("drops documents the current project no longer reaches", async () => {
    // One worker, one Langium workspace, many generates: a file the user
    // deleted or renamed (or a single-file generate's document) must not stay
    // in global scope.  Two copies of the same declarations make the
    // `has crud` body bind `Cost` to the stale copy.
    const acme = readFileSync(resolve(__dirname, "../../web/src/examples/acme.ddd"), "utf8");
    const services = createDddServices(EmptyFileSystem);
    await loadProjectFromVfs(
      "/workspace/old.ddd",
      services.shared,
      makeVfs({ "/workspace/old.ddd": acme }),
    );
    const { entry } = await loadProjectFromVfs(
      "/workspace/main.ddd",
      services.shared,
      makeVfs({ "/workspace/main.ddd": acme }),
    );
    const errors = (entry.diagnostics ?? []).filter((d) => d.severity === 1).map((d) => d.message);
    expect(errors).toEqual([]);
    expect(services.shared.workspace.LangiumDocuments.all.map((d) => d.uri.path).toArray()).toEqual(
      ["/workspace/main.ddd"],
    );
  });
});
