// Code-layout census: a backend's emitters do not decide where generated code
// lives.  Which context and which part a piece of code belongs to is the plan
// fact `src/ir/plan/code-layout.ts`; each backend spells that answer in ONE
// layout module.  A layout folder spelled anywhere else in a backend's
// emitters — a path (`domain/ids.ts`), an import specifier
// (`../db/schema.js`), a namespace (`${ns}.Domain.Ids`), a package
// (`.features.`), a module path (`app.db.`) — is a placement decided ad hoc.
//
// The scan reads every string and template-literal piece of each backend's
// emitter sources (comments and code are not text) and counts matches of the
// backend's folder pattern.  The emitters still spell today's flat layout, so
// each file's count is PINNED in `code-layout-census.pins.ts` and may only
// fall: a file above its pin fails, an unpinned file is allowed 0, and a pin
// above the file's count fails until it is lowered.  The pins of a backend
// share one deferral that expires.

import * as fs from "node:fs";
import * as path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";
import { LAYOUT_PINS } from "./code-layout-census.pins.js";

const ROOT = path.resolve(__dirname, "../..");
const MAX_DEFERRAL_DAYS = 180;

interface BackendLayout {
  /** Emitter source roots. */
  readonly roots: readonly string[];
  /** The one module allowed to spell the backend's layout folders. */
  readonly layoutModule: string;
  /** A layout folder spelled inside a string or template piece. */
  readonly folder: RegExp;
}

const BACKEND_LAYOUTS: Readonly<Record<string, BackendLayout>> = {
  node: {
    roots: ["src/platform/hono/shared", "src/generator/typescript"],
    layoutModule: "src/generator/typescript/layout.ts",
    folder: /(?:^|\/)(?:domain|db|http|obs|host|platform|kernel)\//g,
  },
  dotnet: {
    roots: ["src/generator/dotnet"],
    layoutModule: "src/generator/dotnet/layout.ts",
    folder:
      // `System.Text.Json.Serialization.` is a framework namespace, not a folder.
      /(?:^|[/.])(?:Domain|Application|Infrastructure|Api|Middleware|Observability|(?<!Json\.)Serialization|Migrations)(?:[/.](?=[A-Z$])|\/)/g,
  },
  java: {
    roots: ["src/generator/java"],
    layoutModule: "src/generator/java/layout.ts",
    // A package segment right after a substituted base package, or a path folder.
    folder:
      /^\.(?:domain|features|application|api|config|infrastructure|kernel|platform|host|persistence|web|auth|resources)\b|(?:^|\/)(?:domain|features|infrastructure|kernel|platform|host|persistence)\//g,
  },
  python: {
    roots: ["src/generator/python"],
    layoutModule: "src/generator/python/layout.ts",
    folder:
      /(?:^|[\s.])app\.(?:domain|db|http|application|obs|auth|resources|platform|kernel|host)\b|(?:^|\/)app\/(?:domain|db|http|application|obs|auth|resources|platform|kernel|host)\/|from \.{1,2}(?:domain|db|http|application|obs)\b/g,
  },
  vanilla: {
    roots: ["src/generator/elixir"],
    layoutModule: "src/generator/elixir/layout.ts",
    // `lib/` of the mix project, not the OS's `/var/lib/apt`.
    folder:
      /(?:^|(?<!\/var)\/)lib\/|_web\/(?:api|controllers)\/|Web\.Api\.|\.(?:Events|Workflows|Handlers|Retrievals)\./g,
  },
};

function sourceFiles(dir: string): string[] {
  const abs = path.join(ROOT, dir);
  if (!fs.existsSync(abs)) return [];
  const out: string[] = [];
  for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) out.push(...sourceFiles(rel));
    else if (e.name.endsWith(".ts") && !e.name.endsWith(".test.ts") && !e.name.endsWith(".d.ts"))
      out.push(rel);
  }
  return out;
}

/** The text of every string literal and template piece in `rel`. */
function stringPieces(rel: string): string[] {
  const sf = ts.createSourceFile(
    rel,
    fs.readFileSync(path.join(ROOT, rel), "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const out: string[] = [];
  const visit = (n: ts.Node): void => {
    if (
      ts.isStringLiteral(n) ||
      ts.isNoSubstitutionTemplateLiteral(n) ||
      ts.isTemplateHead(n) ||
      ts.isTemplateMiddle(n) ||
      ts.isTemplateTail(n)
    ) {
      out.push(n.text);
    }
    // Module specifiers of the emitter's own imports are not emitted text.
    if (ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) return;
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/** Layout-folder spellings per emitter file of `backend`, layout module
 *  excluded; files with none are omitted. */
function layoutSpellings(backend: string): Record<string, number> {
  const b = BACKEND_LAYOUTS[backend];
  const counts: Record<string, number> = {};
  for (const f of b.roots.flatMap(sourceFiles).sort()) {
    if (f === b.layoutModule) continue;
    let n = 0;
    for (const piece of stringPieces(f)) n += piece.match(b.folder)?.length ?? 0;
    if (n > 0) counts[f] = n;
  }
  return counts;
}

describe("code-layout census", () => {
  it("reaches every backend's emitters and its folder spellings", () => {
    for (const [backend, b] of Object.entries(BACKEND_LAYOUTS)) {
      expectReach(`${backend} emitter files`, b.roots.flatMap(sourceFiles).length, 40);
    }
    expect(fs.existsSync(path.join(ROOT, "src/ir/plan/code-layout.ts"))).toBe(true);
  });

  for (const backend of Object.keys(BACKEND_LAYOUTS)) {
    it(`${backend}: no emitter spells a layout folder beyond its pin`, () => {
      const counts = layoutSpellings(backend);
      const pins = LAYOUT_PINS[backend]?.files ?? {};
      const over = Object.entries(counts)
        .filter(([f, n]) => n > (pins[f] ?? 0))
        .map(([f, n]) => `${f}: ${n} > pin ${pins[f] ?? 0}`);
      expect(over, "a layout folder is spelled outside the layout module").toEqual([]);
      const stale = Object.entries(pins)
        .filter(([f, n]) => (counts[f] ?? 0) < n)
        .map(([f, n]) => `${f}: pin ${n} > ${counts[f] ?? 0}; lower it`);
      expect(stale, "stale pin").toEqual([]);
    });
  }

  it("pins name only known backends, and their deferrals expire", () => {
    const today = Date.now();
    for (const [backend, p] of Object.entries(LAYOUT_PINS)) {
      expect(BACKEND_LAYOUTS[backend], backend).toBeDefined();
      expect(p.deferred.length).toBeGreaterThan(0);
      const until = new Date(p.reviewUntil).getTime();
      expect(until, `${backend}: deferral expired`).toBeGreaterThanOrEqual(today);
      expect((until - today) / 86_400_000, `${backend}: parked too far out`).toBeLessThanOrEqual(
        MAX_DEFERRAL_DAYS,
      );
    }
  });
});
