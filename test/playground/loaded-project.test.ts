// The build worker loads a project once for the migration check, the generate and its
// map-carrying twin, and loads it again as soon as a file it read says something else.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { generateSystemsFromLoom, withHatchStubs } from "../../src/system/index.js";
import { migrationPlan } from "../../web/src/build/evolution.js";
import { currentProject, loadProject } from "../../web/src/build/loaded-project.js";
import { MemoryVfs } from "../../web/src/vfs/memory-vfs.js";

const MAIN = "/workspace/main.ddd";
const SHOP = "/workspace/shop.ddd";

const shop = (field: string): string => `subdomain Shop { context Sales has handlers {
  aggregate Order has crud { ${field}: string }
} }
`;

const files = (over: Record<string, string> = {}): Record<string, string> => ({
  [MAIN]: `import "./shop.ddd"
system S {
  api ShopApi has routes(of: Shop)
  storage pg { type: postgres }
  resource salesState { for: Sales, kind: state, use: pg }
  deployable d {
    platform: node
    contexts: [Sales]
    resources: [salesState]
    serves: ShopApi
    port: 4000
  }
}
`,
  [SHOP]: shop("title"),
  ...over,
});

const entries = (of: Record<string, string>) =>
  Object.entries(of).map(([p, content]) => ({ kind: "file" as const, path: p, content }));

function vfsOf(of: Record<string, string>): MemoryVfs {
  const vfs = new MemoryVfs();
  vfs.hydrate(entries(of));
  return vfs;
}

describe("the build worker's loaded project", () => {
  it("is one for every reader of the same files, a load under way included", async () => {
    const first = currentProject(MAIN, vfsOf(files()));
    expect(currentProject(MAIN, vfsOf(files()))).toBe(first);
    const project = await first;
    expect(project.all.flatMap((d) => d.diagnostics ?? []).filter((d) => d.severity === 1)).toEqual(
      [],
    );
    expect(await currentProject(MAIN, vfsOf(files()))).toBe(project);
  });

  it("is the one the migration check read", async () => {
    const tree = { [MAIN]: files()[MAIN]!, [SHOP]: shop("checked") };
    const plan = await migrationPlan({ current: { entryPath: MAIN, files: entries(tree) } });
    expect(plan.ok).toBe(true);
    const reused = currentProject(MAIN, vfsOf(tree));
    // A fresh load has only begun here; the kept one has its documents already.
    let settled = false;
    void reused.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(true);
  });

  it("is loaded again when an imported file changes, and not for a file it never read", async () => {
    const before = await currentProject(MAIN, vfsOf(files()));
    const beside = vfsOf(files({ "/workspace/notes.ddd": "context Notes {}" }));
    expect(await currentProject(MAIN, beside)).toBe(before);
    const after = await currentProject(MAIN, vfsOf(files({ [SHOP]: shop("label") })));
    expect(after).not.toBe(before);
    const fields = (p: typeof after) =>
      p.enriched().systems[0]!.subdomains[0]!.contexts[0]!.aggregates[0]!.fields.map((f) => f.name);
    expect(fields(before)).toContain("title");
    expect(fields(after)).toContain("label");
    expect(fields(after)).not.toContain("title");
  });

  it("does not keep a load that failed", async () => {
    const broken = vfsOf({ [MAIN]: files()[MAIN]! });
    await expect(currentProject(MAIN, broken)).rejects.toThrow("not found in VFS");
    // The reads answer the same; the message is another one.
    broken.mkdir(SHOP);
    await expect(currentProject(MAIN, broken)).rejects.toThrow("is a directory");
    broken.rmdir(SHOP);
    broken.hydrate(entries({ [SHOP]: shop("title") }));
    expect((await currentProject(MAIN, broken)).all).toHaveLength(2);
  });

  // A reader that wrote into the kept model would change what the next one emits.
  it("emits the same after other readers as a fresh load does (ERP example)", async () => {
    const root = path.resolve(import.meta.dirname, "../../web/src/examples/erp");
    const erp: Record<string, string> = {};
    for (const rel of fs.readdirSync(root, { recursive: true, encoding: "utf8" })) {
      if (rel.endsWith(".ddd")) {
        erp[`/workspace/${rel.replaceAll(path.sep, "/")}`] = fs.readFileSync(
          path.join(root, rel),
          "utf8",
        );
      }
    }
    await migrationPlan({ current: { entryPath: MAIN, files: entries(erp) } });
    const kept = await currentProject(MAIN, vfsOf(erp));
    const emit = (p: typeof kept) =>
      withHatchStubs(
        generateSystemsFromLoom(p.enriched(), {
          sourcemap: true,
          unrecordedChanges: "render-chain",
        }),
      );
    emit(kept);
    const second = emit(kept);
    const fresh = emit(await loadProject(MAIN, vfsOf(erp)));
    expect(second.size).toBeGreaterThan(500);
    expect([...second.keys()]).toEqual([...fresh.keys()]);
    for (const [file, text] of fresh) expect(second.get(file), file).toBe(text);
  }, 120_000);
});
