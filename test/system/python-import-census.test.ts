// The import census of the python context-first tree, over generated output.
//
// `app/platform` and `app/kernel` are shared units: they import no context and
// no api unit.  The one door from a shared unit to a context's published ids
// is `app/host/ids.py` (a user claim typed `X id`).  What names every context
// at once — the read-scope hook, the auth middleware's registry gate — is host
// code.
//
// Each fixture below reaches a different way a shared module used to name a
// context: the read-scope hook (tenancy, capability filters), the auth
// middleware's registry gate (organizationContext) and an id-typed user claim.

import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";
import { generateCorpusCase } from "../fixtures/corpus/harness.js";

const FIXTURES = [
  "auth-oidc",
  "auth-id-claim",
  "tenancy-owned",
  "tenancy-hierarchy",
  "cache-by-id",
  "find-bypass",
  "policy-document",
];

/** `from app.<unit>` / `import app.<unit>` of every line. */
function appUnits(text: string): string[] {
  return [...text.matchAll(/^\s*(?:from|import)\s+app\.(\w+)/gm)].map((m) => m[1] as string);
}

describe("python import census", () => {
  const seen = { shared: 0, facade: 0, hostReadScope: 0 };

  for (const feature of FIXTURES) {
    it(`${feature}: platform and kernel import no context`, async () => {
      const files = await generateCorpusCase(feature, "python");
      for (const [path, text] of files) {
        const m = /(?:^|\/)app\/(platform|kernel)\/.+\.py$/.exec(path);
        if (!m) continue;
        seen.shared++;
        for (const unit of appUnits(text)) {
          if (unit === "platform" || unit === "kernel") continue;
          // The facade is the one sanctioned door to a context's ids.
          const facade = unit === "host" && /^\s*from app\.host\.ids import/m.test(text);
          if (facade) seen.facade++;
          expect(facade, `${path} imports app.${unit}`).toBe(true);
        }
      }
      if (files.has("d/app/host/read_scope.py")) seen.hostReadScope++;
    });

    it(`${feature}: every app module an emitted file imports is emitted`, async () => {
      const files = await generateCorpusCase(feature, "python");
      const modules = new Set<string>();
      for (const p of files.keys()) {
        const m = /^(.*?)app\/(.+)\.py$/.exec(p);
        if (m) modules.add(`${m[1]}app.${m[2]?.replaceAll("/", ".").replace(/\.__init__$/, "")}`);
      }
      for (const [path, text] of files) {
        const m = /^(.*?)app\/.+\.py$/.exec(path);
        if (!m) continue;
        for (const im of text.matchAll(/^\s*from\s+(app(?:\.\w+)+)\s+import/gm)) {
          expect(modules.has(`${m[1]}${im[1]}`), `${path} imports missing ${im[1]}`).toBe(true);
        }
      }
    });
  }

  it("reaches shared modules, the ids facade and the host read scope", () => {
    expectReach("python shared modules scanned", seen.shared, 50);
    expect(seen.facade).toBeGreaterThan(0);
    expect(seen.hostReadScope).toBeGreaterThan(0);
  });
});
