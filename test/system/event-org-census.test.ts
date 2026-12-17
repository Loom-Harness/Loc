// Event-tenant census.
//
// Whether an event carries a tenant is decided once, by `eventOrg`
// (`src/ir/util/tenant-stance.ts`, beside the aggregate stances): under `tenancy by` every event is a tenant event unless it is
// declared `crossTenant`.  The fold's tenant column, the realtime room and the
// shared-context list each read it.  They used to decide it three ways — the
// fold from the stance of the aggregates raising the event, realtime from the
// ids it carries — and disagreed with the envelope, which always carries the
// raiser's tenant.
//
// THE DETECTOR.  Every `<recv>.crossTenant` property access in `src/` whose
// receiver's STATIC TYPE is an `EventIR` (or a `Pick` of it), verified with the
// real TypeScript checker, so a comment, a string or an AGGREGATE's
// `crossTenant` never counts.  The sanctioned readers are the fact itself, the
// lowering that sets the flag, and the declaration checks of
// `docs/tenancy.md` → "Tenant-less bodies" (which events may be raised where),
// which read the declaration, not the tenant.

import * as path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

/** Files that may read an event's `crossTenant` flag, and why. */
const SANCTIONED: Record<string, string> = {
  "src/ir/util/tenant-stance.ts": "the fact itself (`eventOrg`)",
  "src/ir/plan/event-org.ts": "the org-less references of a `crossTenant` event",
  "src/ir/lower/lower.ts": "lowering sets the flag from the declaration",
  "src/ir/plan/tenant-scope.ts":
    "`isCrossTenantEvent`: the declaration predicate of the tenant-less-body checks",
  "src/ir/validate/checks/tenant-scope-checks.ts":
    "`loom.cross-tenant-event-ui`: a check on the declaration",
};

interface Scan {
  /** `.crossTenant` accesses scanned in `src/`. */
  reads: number;
  /** Accesses on an `EventIR` receiver outside SANCTIONED. */
  sites: string[];
  /** Files calling `eventOrg(`. */
  consumers: Set<string>;
}

let cached: Scan | null = null;

function scan(): Scan {
  if (cached) return cached;
  const configFile = ts.readConfigFile(path.join(repoRoot, "tsconfig.json"), ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(configFile.config, ts.sys, repoRoot);
  const program = ts.createProgram({ rootNames: parsed.fileNames, options: parsed.options });
  const checker = program.getTypeChecker();
  const out: Scan = { reads: 0, sites: [], consumers: new Set() };
  for (const sf of program.getSourceFiles()) {
    if (sf.isDeclarationFile) continue;
    const rel = path.relative(repoRoot, sf.fileName).replaceAll(path.sep, "/");
    if (!rel.startsWith("src/") || rel.startsWith("src/language/generated/")) continue;
    const visit = (node: ts.Node): void => {
      if (ts.isPropertyAccessExpression(node) && node.name.text === "crossTenant") {
        out.reads++;
        const recv = checker.typeToString(
          checker.getTypeAtLocation(node.expression),
          undefined,
          ts.TypeFormatFlags.NoTruncation,
        );
        if (/\bEventIR\b/.test(recv) && !(rel in SANCTIONED)) {
          const line = sf.getLineAndCharacterOfPosition(node.getStart()).line + 1;
          out.sites.push(`${rel}:${line} \`${node.getText(sf)}\``);
        }
      }
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "eventOrg"
      ) {
        out.consumers.add(rel);
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  cached = out;
  return out;
}

describe("event-tenant census — an event's tenant is decided by eventOrg", () => {
  it("scans the `crossTenant` reads", () => {
    expectReach("`.crossTenant` reads", scan().reads, 20);
  });

  it("the fold verdict, the realtime rooms and the shared-context list read the fact", () => {
    const { consumers } = scan();
    for (const f of [
      "src/ir/enrich/fold-tenancy.ts",
      "src/ir/util/realtime-rooms.ts",
      "src/ir/plan/event-org.ts",
    ]) {
      expect([...consumers], `${f} must call eventOrg`).toContain(f);
    }
  });

  it("reads no event's `crossTenant` outside the sanctioned files", () => {
    const { sites } = scan();
    expect(
      sites,
      `${sites.join("\n")}\n— ask \`eventOrg(sys, event)\` (src/ir/util/tenant-stance.ts) whether ` +
        "the event carries an org instead of reading the declaration here.",
    ).toEqual([]);
  });
});
