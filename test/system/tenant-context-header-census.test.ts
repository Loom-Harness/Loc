import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { ACCESS_REASON_HEADER, CURRENT_TENANT_HEADER } from "../../src/util/principal.js";
import { expectReach } from "../_helpers/census-reach.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { platformSource } from "../fixtures/corpus/backends.js";

// ---------------------------------------------------------------------------
// The operating-tenant request header has ONE spelling, `CURRENT_TENANT_HEADER`.
//
// Two readers must agree on it byte for byte: the auth layer that gates the
// switch and the api client that forwards it to the callee.  A hand-spelled
// copy in either drifts silently — the forwarded header stops matching the
// gate and the callee quietly operates in the caller's home tenant.  The scan is
// on string/template literal TEXT in the AST, so prose in comments is fine.
//
// Behaviour note: a booted proof needs tenancy plus a tenant registry on the
// callee AND a probe that echoes the operating tenant; the `api-call` corpus has
// neither, so the forwarding half is pinned at the string tier below (the
// emitted carrier on every backend), not by a wire golden.
// ---------------------------------------------------------------------------

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const ROOTS = ["src/generator", "src/platform"].map((r) => path.join(repoRoot, r));

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) sourceFiles(full, out);
    else if (/\.[cm]?tsx?$/.test(entry.name)) out.push(full);
  }
  return out;
}

/** String / template-literal fragments of one source text that spell the header. */
function literalSpellings(
  fileName: string,
  text: string,
  header: string = CURRENT_TENANT_HEADER,
): string[] {
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true);
  const hits: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      (ts.isStringLiteral(node) ||
        ts.isNoSubstitutionTemplateLiteral(node) ||
        ts.isTemplateHead(node) ||
        ts.isTemplateMiddle(node) ||
        ts.isTemplateTail(node)) &&
      node.text.toLowerCase().includes(header)
    ) {
      hits.push(`${sf.getLineAndCharacterOfPosition(node.getStart()).line + 1}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return hits;
}

describe("current-tenant header census", () => {
  const files = ROOTS.flatMap((r) => sourceFiles(r));

  it("scans the emitters (guard against a vacuous pass)", () => {
    expectReach("emitter source files", files.length, 500);
  });

  it("the scanner flags a literal and ignores comments and identifiers", () => {
    expect(literalSpellings("a.ts", 'const h = "x-tenant-context";')).toHaveLength(1);
    expect(literalSpellings("a.ts", 'const h = `a "X-Tenant-Context" ${b}`;')).toHaveLength(1);
    expect(
      literalSpellings("a.ts", "// the x-tenant-context header\nconst h = CURRENT_TENANT_HEADER;"),
    ).toEqual([]);
  });

  it("no emitter hand-spells the header; all read CURRENT_TENANT_HEADER", () => {
    const offenders = files.flatMap((f) =>
      literalSpellings(f, fs.readFileSync(f, "utf8")).map(
        (line) => `${path.relative(repoRoot, f).split(path.sep).join("/")}:${line}`,
      ),
    );
    expect(
      offenders,
      "Import CURRENT_TENANT_HEADER from src/util/principal.ts and interpolate it.",
    ).toEqual([]);
  });
});

describe("api clients forward the tenant switch alongside the credential", () => {
  // String tier (see the header): the carrier that copies the inbound
  // credential also copies the tenant-switch header, on every backend.
  const src = fs.readFileSync(
    path.join(repoRoot, "test/fixtures/corpus/api-call-auth.ddd"),
    "utf8",
  );
  for (const platform of ["node", "dotnet", "java", "python", "elixir"]) {
    it(platform, async () => {
      const files = await generateSystemFiles(
        src.replaceAll("__PLATFORM__", platformSource(platform)),
      );
      const carriers = [...files].filter(
        ([, c]) => c.includes("x-dev-claims") && c.includes(CURRENT_TENANT_HEADER),
      );
      expect(
        carriers.length,
        "a file forwarding both the credential and the org switch",
      ).toBeGreaterThan(0);
    });
  }
});

describe("the access-reason header has one spelling", () => {
  const files = ROOTS.flatMap((r) => sourceFiles(r));

  it("no emitter hand-spells the header; all read ACCESS_REASON_HEADER", () => {
    const offenders = files.flatMap((f) =>
      literalSpellings(f, fs.readFileSync(f, "utf8"), ACCESS_REASON_HEADER).map(
        (line) => `${path.relative(repoRoot, f).split(path.sep).join("/")}:${line}`,
      ),
    );
    expect(offenders, "Import ACCESS_REASON_HEADER from src/util/principal.ts.").toEqual([]);
  });

  // String tier (absence): only a system with an access record forwards the reason
  // beside the tenant switch; any other system's output carries no trace of it.
  it("a system with no access record forwards no reason", async () => {
    const src = fs
      .readFileSync(path.join(repoRoot, "test/fixtures/corpus/api-call-auth.ddd"), "utf8")
      .replaceAll("__PLATFORM__", platformSource("node"));
    const plain = await generateSystemFiles(src);
    expect([...plain].some(([, c]) => c.includes(ACCESS_REASON_HEADER))).toBe(false);
  });
});

describe("one word, tenant", () => {
  it("no text a generated app answers or logs says `organization`", () => {
    // The refusals of the switch gate and the claim stamp (docs/target-language.md
    // section 8).  An author's own `Organization` never comes from a literal here.
    const files = [
      ...ROOTS.flatMap((r) => sourceFiles(r)),
      path.join(repoRoot, "src/ir/util/principal-stamp.ts"),
    ];
    expectReach("emitter source files", files.length, 500);
    const hits = files.flatMap((f) =>
      literalSpellings(f, fs.readFileSync(f, "utf8"), "organization").map(
        (line) => `${path.relative(repoRoot, f)}:${line}`,
      ),
    );
    expect(hits).toEqual([]);
  });
});
