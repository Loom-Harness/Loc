// Census: whether a menu link is hidden is decided once, in
// `src/ir/plan/nav-link-gate.ts` (`navLinkGate` / `navLinkGates`): the link
// evaluates its target page's `requires`, and only where the ui has a session
// to evaluate it against.  A generator that reads `page.requires` to gate a nav
// entry or a `NavLink` has re-derived that decision, so the reference target's
// menus ask the plan instead.
//
// THE DETECTOR (TypeScript AST, so comments and strings never count): a
// property read `.requires` off an identifier named `page`, `p` or `pg` in a
// generator source.  Two sets of files may read it:
//
//   PAGE_GATE   the page's OWN guard (Forbidden fallback, per-page route
//               guard) — a different question from menu visibility;
//   FROZEN_NAV  the menus of frozen targets, which take no change
//               (CLAUDE.md → "Frozen targets take no new rendering").
//
// Every other file asks the plan.  Both sets ratchet: a listed file that no
// longer reads the property fails, so draining a waiver deletes its entry.

import * as fs from "node:fs";
import * as path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";

const ROOT = path.resolve(__dirname, "../..");

const PAGE_GATE = new Set([
  "src/generator/react/pages-emitter.ts",
  "src/generator/svelte/routes-emitter.ts",
  "src/generator/vue/walker/page-shell.ts",
  "src/generator/angular/walker/page-shell.ts",
  "src/generator/feliz/auth-gate.ts",
  "src/generator/flutter/from-contract.ts",
  "src/generator/elixir/heex-walker-core.ts",
]);

const FROZEN_NAV = new Set([
  "src/generator/svelte/routes-emitter.ts",
  "src/generator/vue/from-contract.ts",
  "src/generator/angular/from-contract.ts",
  "src/generator/feliz/from-contract.ts",
  "src/generator/flutter/menu-emit.ts",
  "src/generator/elixir/sidebar-emit.ts",
]);

const RECEIVERS = new Set(["page", "p", "pg"]);

function sources(dir: string): string[] {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = path.posix.join(dir, e.name);
    if (e.isDirectory()) return sources(rel);
    return e.name.endsWith(".ts") ? [rel] : [];
  });
}

function readsPageRequires(file: string): boolean {
  const text = fs.readFileSync(path.join(ROOT, file), "utf8");
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  let found = false;
  const visit = (n: ts.Node): void => {
    if (
      !found &&
      ts.isPropertyAccessExpression(n) &&
      n.name.text === "requires" &&
      ts.isIdentifier(n.expression) &&
      RECEIVERS.has(n.expression.text)
    ) {
      found = true;
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return found;
}

describe("nav-link gate census", () => {
  const files = sources("src/generator");
  const readers = files.filter(readsPageRequires);

  it("reaches the generator tree", () => {
    expectReach("generator sources", files.length, 400);
    expectReach("page.requires readers", readers.length, 8);
  });

  it("only a page guard or a frozen menu reads a page's gate", () => {
    const offenders = readers.filter((f) => !PAGE_GATE.has(f) && !FROZEN_NAV.has(f));
    expect(offenders, "ask navLinkGate(page, authUi) (src/ir/plan/nav-link-gate.ts)").toEqual([]);
  });

  it("every listed file still reads it", () => {
    const stale = [...PAGE_GATE, ...FROZEN_NAV].filter((f) => !readers.includes(f));
    expect(stale, "drop the entry: the read is gone").toEqual([]);
  });

  it("the reference target's menus read the plan", () => {
    for (const f of [
      "src/generator/_frontend/menu-emitter.ts",
      "src/generator/_walker/primitives/frame.ts",
      "src/generator/react/pages-emitter.ts",
    ]) {
      expect(fs.readFileSync(path.join(ROOT, f), "utf8")).toMatch(/navLinkGates?\b|navGates/);
    }
  });
});
