// Collection + nested page-state mutation across the JS frontends (DEBT-10).
//
//   tags += v   → append   (immutable: [...tags, v])
//   tags -= v   → remove    (tags.filter(x => x !== v))
//   addr.zip := v → nested write — React spreads + setter (immutable);
//                   Vue refs / Svelte $state mutate in place.
//
// `+=`/`-=` are overloaded: arithmetic for a scalar target, append/remove
// for a collection target.  The signal rides the IR (`add`/`remove`
// `collection` flag, set from the lowered target type); the walker reads
// it.  The nested-write idiom is a per-target seam (`renderNestedStateWrite`).

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";
import { designClauseFor } from "../../fixtures/corpus/backends.js";

const sys = (framework: string, state: string, handler: string): string => `
  valueObject Address { city: string  zip: string }
  system S {
    subdomain M { context C has handlers { aggregate Thing has crud { name: string } } }
    ui WebApp {
      framework: ${framework}
      page Form {
        route: "/form"
        state { ${state} }
        action go() { ${handler} }
        body: Stack { Button { "Go", onClick: go } }
      }
    }
    storage loomDb { type: postgres }
    resource cState { for: C, kind: state, use: loomDb }
    deployable api { platform: node, contexts: [C], dataSources: [cState], port: 3000, serves: none }
    deployable web { platform: web${designClauseFor(framework)}, targets: api, ui: WebApp, port: 3001 }
  }
`;

const SUFFIX: Record<string, string> = {
  react: "pages/form.tsx",
  vue: "pages/form.vue",
  // Svelte routes land under a `(app)` group, so match by suffix.
  svelte: "form/+page.svelte",
};

async function page(framework: string, state: string, handler: string): Promise<string> {
  const files = await generateSystemFiles(sys(framework, state, handler));
  for (const [p, c] of files) {
    if (p.endsWith(SUFFIX[framework]!)) return c;
  }
  throw new Error(`MISSING *${SUFFIX[framework]}; keys=${[...files.keys()].join(",")}`);
}

describe("collection state mutation — append / remove (DEBT-10)", () => {
  it("React: += appends immutably, -= removes by value", async () => {
    expect(await page("react", `tags: string[]`, `tags += "x"`)).toContain(
      'setTags((tags) => [...tags, "x"]);',
    );
    expect(await page("react", `tags: string[]`, `tags -= "x"`)).toContain(
      'setTags((tags) => tags.filter((value) => value !== "x"));',
    );
  });

  // Vue writes carry `.value`: the handler is a named `action`, which hoists to
  // a `<script setup>` const.  (The inline-lambda form these fixtures used to
  // carry rendered into the TEMPLATE, where the SFC compiler unwraps the ref —
  // but that form is rejected by `loom.effect-in-lambda`.)
  it("Vue: += / -= reassign the ref with the spread / filtered list", async () => {
    expect(await page("vue", `tags: string[]`, `tags += "x"`)).toContain(
      'tags.value = [...tags.value, "x"];',
    );
    expect(await page("vue", `tags: string[]`, `tags -= "x"`)).toContain(
      'tags.value = tags.value.filter((value) => value !== "x");',
    );
  });

  it("Svelte: += / -= reassign $state with the spread / filtered list", async () => {
    expect(await page("svelte", `tags: string[]`, `tags += "x"`)).toContain(
      'tags = [...tags, "x"];',
    );
    expect(await page("svelte", `tags: string[]`, `tags -= "x"`)).toContain(
      'tags = tags.filter((value) => value !== "x");',
    );
  });

  it("scalar += stays arithmetic on every frontend (not append)", async () => {
    expect(await page("react", `n: int = 0`, `n += 1`)).toContain("setN((n) => n + 1);");
    expect(await page("vue", `n: int = 0`, `n += 1`)).toContain("n.value = n.value + 1;");
    expect(await page("svelte", `n: int = 0`, `n += 1`)).toContain("n = n + 1;");
  });
});

describe("nested state mutation — immutable spread vs in-place (DEBT-10)", () => {
  const ADDR = `addr: Address = Address { city: "", zip: "" }`;

  it("React spreads the state root + setter (immutable)", async () => {
    expect(await page("react", ADDR, `addr.zip := "90210"`)).toContain(
      'setAddr((addr) => ({ ...addr, zip: "90210" }));',
    );
  });

  it("Vue mutates the ref in place (no spread of the root)", async () => {
    const p = await page("vue", ADDR, `addr.zip := "90210"`);
    expect(p).toContain('addr.value.zip = "90210";');
    expect(p).not.toContain("...addr");
  });

  it("Svelte mutates $state in place (deeply reactive)", async () => {
    const p = await page("svelte", ADDR, `addr.zip := "90210"`);
    expect(p).toContain('addr.zip = "90210";');
    expect(p).not.toContain("...addr");
  });
});
