// `mask unless` crossed with the saving shapes that are not relational
// (`shape: document`, `shape: embedded`, `persistedAs: eventLog`), and the
// principal filters of those shapes.  A single-feature fixture reaches neither
// crossing.
//
// The assertions come in two tiers, because a compile-only proof of an
// authorization feature is a hollow green: a serializer that never redacts
// type-checks just as well as one that does.
//
//   structural — the emitted routes answer through the serializer, for a caller;
//   runtime    — the emitted serializer is TRANSPILED AND EXECUTED, and asserted
//                on VALUES: the masked field comes back null while its unmasked
//                neighbour survives.

import ts from "typescript";
import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { nodeFile } from "../../_helpers/node-layout.js";

// --- fixtures --------------------------------------------------------------

/** `mask unless` on a non-relational saving shape.  `header` is the aggregate's
 *  header and `layout` the binding's layout clause; everything else is held
 *  constant so the three cases differ ONLY in the axis under test. */
const maskSource = (header: string, extra = "", layout = ""): string => `
system MaskShape {
  user { id: string  role: string  permissions: string[] }
  auth { provider: keycloak  enforcement: opt }
  subdomain Cms {
    permissions { unmask }
    context Cms has handlers {
      aggregate Article ${header} {
        title: string
        secretNote: string mask unless currentUser.permissions.contains(permissions.unmask)
        viewCount: int = 0
        ${extra}
      }
    }
  }
  api CmsApi has routes(of: Cms)
  storage primary { type: postgres }
  resource cmsState { for: Cms, kind: __KIND__, use: primary${layout} }
  deployable d {
    platform: node
    contexts: [Cms]
    dataSources: [cmsState]
    serves: CmsApi
    port: 4000
    auth: required
  }
}
`;

const DOCUMENT_SRC = maskSource("has crud", "", ", shape: { Article: document }").replace(
  "__KIND__",
  "state",
);
const EMBEDDED_SRC = maskSource(
  "has crud",
  "contains sections: Section[]\n        entity Section { heading: string }",
  ", shape: { Article: embedded }",
).replace("__KIND__", "state");
const EVENTLOG_SRC = maskSource(
  "persistedAs: eventLog",
  `create open(title: string, secretNote: string) { emit Opened { article: id, title: title, secretNote: secretNote } }
        operation bump() { emit Bumped { article: id } }
        apply(e: Opened) { title := e.title  secretNote := e.secretNote  viewCount := 0 }
        apply(e: Bumped) { viewCount := viewCount + 1 }`,
)
  .replace("__KIND__", "eventLog")
  .replace(
    "    context Cms has handlers {",
    `    context Cms has handlers {
      event Opened { article: Article id, title: string, secretNote: string mask unless currentUser.permissions.contains(permissions.unmask) }
      event Bumped { article: Article id }`,
  );

// --- helpers ---------------------------------------------------------------

/** Transpile a TS snippet and evaluate it, returning whatever it exports via
 *  `return`.  `stubs` are bound as parameters, so the emitted code's free
 *  names (its imports, in the real project) resolve to test doubles. */
function evalTs(code: string, stubs: Record<string, unknown> = {}): unknown {
  const js = ts.transpileModule(code, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).outputText;
  const names = Object.keys(stubs);
  // `new Function` over the transpiled text: executing the emitted code IS the
  // test, so the indirection is the point rather than a smell.
  const factory = new Function(...names, js) as (...args: unknown[]) => unknown;
  return factory(...names.map((n) => stubs[n]));
}

const repoFileOf = (files: Map<string, string>, agg: string): string => {
  const path = `d/db/repositories/${agg}-repository.ts`;
  const src = nodeFile(files, path);
  expect(src, `emitted ${path}`).toBeDefined();
  return src as string;
};

// --- F2 --------------------------------------------------------------------

describe("F2 — `mask unless` on the non-relational saving shapes", () => {
  // Each case pairs its source with a WITNESS: a string only that shape's
  // builder emits.  Without it a fixture whose shape clause silently failed to
  // apply would be checked against the RELATIONAL builder.
  const CASES: ReadonlyArray<readonly [string, string, string]> = [
    ["shape: document", DOCUMENT_SRC, "articleFromDoc("],
    ["shape: embedded", EMBEDDED_SRC, "sectionFromDoc("],
    ["persistedAs: eventLog", EVENTLOG_SRC, "_fromEvents("],
  ];

  it.each(
    CASES,
  )("%s — the routes answer through the masking serializer, for the caller", async (shape, src, witness) => {
    const files = await generateSystemFiles(src);
    const repo = repoFileOf(files, "article");
    expect(repo, `${shape} reached its own repository builder`).toContain(witness);
    const routes = [...files]
      .filter(([p]) => p.endsWith("/dispatch.ts") || p.endsWith("-api/routes.ts"))
      .map(([, t]) => t)
      .join("\n");
    expect(routes, "emitted handlers").not.toBe("");

    expect(routes).toMatch(/\barticleWire\(\w+, viewer\)/);
  });

  it("a mask-free aggregate on the same shape names no user in its repository", async () => {
    const files = await generateSystemFiles(DOCUMENT_SRC.replace(/ mask unless [^\n]+/, ""));
    expect(repoFileOf(files, "article")).not.toContain("auth/user-types");
  });

  it("the emitted mask REDACTS — an unprivileged principal reads null", async () => {
    // Whether it redacts is a VALUE question, so execute the emitted serializer.
    const files = await generateSystemFiles(DOCUMENT_SRC);
    const module = [...files].find(([p]) => p.endsWith("/article.wire.ts"))![1];
    // The kit's marks return their argument; the file's imports are types or those.
    const functions = module.slice(module.indexOf("export function")).replace(/^export /gm, "");
    const articleWire = evalTs(
      `const wire = (v) => v, snapshot = wire;\n${functions}\nreturn articleWire;`,
    ) as (r: unknown, u: unknown) => Record<string, unknown>;
    const row = { id: "a1", title: "T", secretNote: "nuclear-codes", viewCount: 3, version: 1 };

    // Unprivileged (authenticated, but without `cms.unmask`): the masked field
    // is null and its unmasked NEIGHBOURS on the same projection survive — the
    // half that a blanket "return {}" would also satisfy.
    const unprivileged = articleWire(row, { permissions: ["cms.read"] });
    expect(unprivileged.secretNote).toBeNull();
    expect(unprivileged.title).toBe("T");
    expect(unprivileged.viewCount).toBe(3);

    // Unauthenticated → fail-closed, never "no principal, no predicate, pass".
    expect(articleWire(row, null).secretNote).toBeNull();

    // Privileged: the mask is load-bearing in BOTH directions.  A mask that
    // always fires is merely useless; one that never fires is a leak — only
    // asserting both proves the predicate is actually evaluated.
    expect(articleWire(row, { permissions: ["cms.unmask"] }).secretNote).toBe("nuclear-codes");
  });
});

// --- F5 --------------------------------------------------------------------
