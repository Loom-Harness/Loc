import { readdirSync, readFileSync, statSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";
import { LIVE_FENCES } from "../_helpers/live-fences.js";

// ---------------------------------------------------------------------------
// No capability-NAME gates in the emitters.
//
// A capability is an ordinary bundle of members (fields, stamps, filters,
// save-time preconditions).  Every behaviour it brings is either expressed by
// those members or triggered by a declared shape the reader can see; nothing
// may hinge on the compiler recognising the capability's NAME.  A name gate
// breaks that twice: an unfolded capability (the same members written by hand)
// silently loses the behaviour, and a user capability that happens to reuse the
// name silently gains it.
//
// THE DETECTOR, over every `.ts` file under the scanned roots (syntax only, no
// type checker):
//
//   1. a DIRECT gate — a call `<recv>.includes|indexOf|some|has(…)` whose
//      receiver, after stripping parentheses, `!` and a `?? []` fallback, is a
//      property access named `capabilities`
//      (`agg.capabilities?.includes("softDeletable")`,
//      `(agg.capabilities ?? []).includes(X)`);
//   2. a HELPER call — a call to a function declared OUTSIDE the scanned roots
//      (the shared `src/ir/util/` helpers and their kin) whose own body holds
//      a direct gate (`aggregateIsVersioned`, `hasTenantOwned`, …).  Helpers
//      are found by the same detector, so a new wrapper is covered the day it
//      is written.  A helper declared INSIDE a scanned root is caught at its
//      own gate, so its callers are not counted twice.
//
// A site is migrated onto the member it really depends on (a field, a filter,
// a stamp, a save-time precondition's plan fact) or waived below.  Every waiver
// is `deferred` with a `reviewUntil` and the fence it waits on: the census
// fails once the date passes, once a waiver's site is gone, and once its fence
// leaves LIVE_FENCES.
// ---------------------------------------------------------------------------

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

const SCANNED_ROOTS = ["src/generator", "src/platform", "src/ir/plan"] as const;
const GATE_METHODS = new Set(["includes", "indexOf", "some", "has"]);
const MAX_DEFERRAL_DAYS = 180;

interface Waiver {
  deferred: string;
  reviewUntil: string;
  blockedBy: string;
}

const VERSIONED: Omit<Waiver, "deferred"> = { reviewUntil: "2027-03-31", blockedBy: "#6703" };
const versioned = (what: string): Waiver => ({
  deferred:
    `${what} keys optimistic concurrency on the \`versioned\` name through ` +
    "`aggregateIsVersioned`; it moves onto the save-time precondition plan fact with the name gates.",
  ...VERSIONED,
});
const DEMAGIC: Omit<Waiver, "deferred"> = { reviewUntil: "2027-03-31", blockedBy: "#6703" };
const softDeletable = (what: string): Waiver => ({
  deferred:
    `${what} keys soft-delete behaviour on the \`softDeletable\` name instead of the ` +
    "capability's declared filter/field.",
  ...DEMAGIC,
});
const tenantOwned = (what: string): Waiver => ({
  deferred:
    `${what} keys tenant scoping on the \`tenantOwned\`/\`tenantRegistry\` name; the ` +
    "missing primitive is a filter with a prefix-match operator (#6703).",
  ...DEMAGIC,
});

/** Site id → waiver.  Id: `<file>#<enclosing function>#<gate>[$N]`, where the
 *  gate is the capability literal of a direct gate or the helper's name. */
const WAIVERS: Readonly<Record<string, Waiver>> = {
  // -- versioned ------------------------------------------------------------
  "src/generator/_frontend/occ.ts#sendsIfMatchPrecondition#aggregateIsVersioned": versioned(
    "The frontend If-Match echo",
  ),
  "src/generator/_walker/walker-model-enriched.ts#walkerOperationOf#aggregateIsVersioned":
    versioned("The walker's If-Match flag"),
  "src/generator/dotnet/emit/efcore.ts#renderConfiguration#aggregateIsVersioned": versioned(
    "The EF concurrency-token mapping",
  ),
  "src/generator/java/emit/entity.ts#renderJavaEntity#aggregateIsVersioned":
    versioned("The JPA @Version column"),
  "src/generator/java/emit/entity.ts#renderJavaAbstractBaseEntity#aggregateIsVersioned": versioned(
    "The JPA @Version column on a base entity",
  ),
  "src/generator/python/repository-document-builder.ts#buildPyDocumentRepositoryFile#aggregateIsVersioned":
    versioned("The document repository"),
  "src/generator/python/repository-document-builder.ts#findMethod#aggregateIsVersioned":
    versioned("The document read"),
  "src/generator/python/repository-document-builder.ts#entityFromDoc#aggregateIsVersioned":
    versioned("The document hydration"),
  "src/generator/python/repository-eventsourced-builder.ts#buildPyEventSourcedRepositoryFile#aggregateIsVersioned":
    versioned("The event-sourced repository"),
  "src/generator/python/repository-eventsourced-builder.ts#buildPyEventSourcedRepositoryFile#aggregateIsVersioned$2":
    versioned("The event-sourced repository"),
  "src/generator/python/routes-builder.ts#versionedSave#aggregateIsVersioned":
    versioned("The FastAPI 409 route"),
  "src/generator/python/routes-builder.ts#operationRoute#aggregateIsVersioned": versioned(
    "The FastAPI If-Match route",
  ),
  // -- softDeletable --------------------------------------------------------
  "src/generator/typescript/emit/mikroorm-entities.ts#mikroUniquesLines#softDeletable":
    softDeletable("The MikroORM partial unique index"),
  "src/generator/typescript/emit/schema.ts#uniqueIndexEntries#softDeletable": softDeletable(
    "The Drizzle partial unique index",
  ),
  "src/generator/typescript/emit/schema.ts#indexedColumnsFor#fkIndexedFields": softDeletable(
    "The Drizzle FK index set",
  ),
  "src/generator/dotnet/emit/efcore.ts#renderConfiguration#fkIndexedFields":
    softDeletable("The EF FK index set"),
  // -- tenantOwned / tenantRegistry -----------------------------------------
  "src/ir/plan/ref-scope.ts#refScopeOf#hasTenantOwned": tenantOwned("The ref-scope plan"),
  "src/ir/plan/event-org.ts#sharedContexts#eventOrg": tenantOwned("The shared-context list"),
  "src/ir/plan/event-org.ts#orglessTenantRefs#eventOrg": tenantOwned(
    "The org-less reference check",
  ),
  "src/ir/plan/event-org.ts#orglessEventNames#eventOrg": tenantOwned(
    "The tenant-less reaction frame",
  ),
  "src/ir/plan/tenant-index.ts#hasTenantReadIndex#hasTenantOwned": tenantOwned(
    "The tenant read index the migration and the ORM schema share",
  ),
  "src/ir/plan/tenant-index.ts#hasTenantReadIndex#hasTenantOwned$2": tenantOwned(
    "The tenant read index of a shared table",
  ),
  "src/ir/plan/tenant-scope.ts#isCrossTenantEvent#eventOrg": tenantOwned(
    "The tenant-less body check",
  ),
  "src/ir/plan/unique-key.ts#uniqueKeyPerOrg#hasTenantOwned": tenantOwned("The per-org unique key"),
  "src/generator/typescript/ref-admission.ts#refAdmissionLines#hasTenantRegistry": tenantOwned(
    "The reference admission scope",
  ),
  "src/generator/typescript/ref-admission.ts#foreignGateLines#hasTenantRegistry": tenantOwned(
    "The foreign reference gate",
  ),
  "src/generator/typescript/ref-admission.ts#mikroRefAdmissionLines#hasTenantRegistry": tenantOwned(
    "The MikroORM reference admission",
  ),
  "src/ir/plan/read-port.ts#admitsByExistence#hasTenantRegistry": tenantOwned(
    "The read port's admission of a registry reference",
  ),
  "src/ir/plan/cross-tenant-writes.ts#readsAcrossTenants#hasTenantOwned": tenantOwned(
    "The cross-tenant write plan",
  ),
  // -- tenantMembership -----------------------------------------------------
  "src/ir/plan/membership-role.ts#membershipRole#membershipAggregateOf": {
    deferred:
      "The membership plan finds the membership aggregate by the `tenantMembership` tag the " +
      "macro leaves; the macro declares no member that marks the aggregate as the membership " +
      "table (#6703).",
    ...DEMAGIC,
  },
};

interface Site {
  id: string;
  file: string;
  line: number;
  gate: string;
}

function listTs(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name === "generated" || name === "node_modules") continue;
      out.push(...listTs(p));
    } else if (name.endsWith(".ts") && !name.endsWith(".d.ts")) {
      out.push(p);
    }
  }
  return out;
}

function parse(abs: string): ts.SourceFile {
  return ts.createSourceFile(abs, readFileSync(abs, "utf8"), ts.ScriptTarget.Latest, true);
}

function stripReceiver(e: ts.Expression): ts.Expression {
  for (;;) {
    if (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e)) e = e.expression;
    else if (
      ts.isBinaryExpression(e) &&
      e.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken
    )
      e = e.left;
    else return e;
  }
}

/** The capability a direct gate names (`"softDeletable"`, `TENANT_OWNED_CAPABILITY`,
 *  `cap`), or null when `call` is not a direct gate. */
function directGate(call: ts.CallExpression): string | null {
  const callee = call.expression;
  if (!ts.isPropertyAccessExpression(callee) || !GATE_METHODS.has(callee.name.text)) return null;
  const recv = stripReceiver(callee.expression);
  if (!ts.isPropertyAccessExpression(recv) || recv.name.text !== "capabilities") return null;
  const arg = call.arguments[0];
  if (!arg) return "<none>";
  return ts.isStringLiteralLike(arg) ? arg.text : arg.getText();
}

function hasDirectGate(node: ts.Node): boolean {
  let found = false;
  const visit = (n: ts.Node): void => {
    if (found) return;
    if (ts.isCallExpression(n) && directGate(n) !== null) {
      found = true;
      return;
    }
    ts.forEachChild(n, visit);
  };
  visit(node);
  return found;
}

/** Functions declared outside the scanned roots whose body holds a direct gate. */
function collectHelpers(files: readonly string[]): Set<string> {
  const helpers = new Set<string>();
  for (const abs of files) {
    const sf = parse(abs);
    const visit = (n: ts.Node): void => {
      if (ts.isFunctionDeclaration(n) && n.name && n.body && hasDirectGate(n.body))
        helpers.add(n.name.text);
      if (
        ts.isVariableDeclaration(n) &&
        ts.isIdentifier(n.name) &&
        n.initializer &&
        (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer)) &&
        hasDirectGate(n.initializer)
      ) {
        helpers.add(n.name.text);
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  return helpers;
}

/** The nearest enclosing top-level declaration's name — an edit-stable key. */
function enclosingName(node: ts.Node): string {
  let cur: ts.Node | undefined = node.parent;
  let name = "<module>";
  while (cur && !ts.isSourceFile(cur)) {
    if (
      (ts.isFunctionDeclaration(cur) || ts.isMethodDeclaration(cur)) &&
      cur.name &&
      ts.isIdentifier(cur.name)
    ) {
      name = cur.name.text;
    } else if (
      ts.isVariableDeclaration(cur) &&
      ts.isIdentifier(cur.name) &&
      ts.isSourceFile(cur.parent.parent.parent)
    ) {
      name = cur.name.text;
    }
    cur = cur.parent;
  }
  return name;
}

function collectSites(files: readonly string[], helpers: ReadonlySet<string>): Site[] {
  const sites: Site[] = [];
  const seen = new Map<string, number>();
  for (const abs of files) {
    const rel = path.relative(repoRoot, abs).split(path.sep).join("/");
    const sf = parse(abs);
    const visit = (n: ts.Node): void => {
      if (ts.isCallExpression(n)) {
        let gate = directGate(n);
        if (gate === null && ts.isIdentifier(n.expression) && helpers.has(n.expression.text)) {
          gate = n.expression.text;
        }
        if (gate !== null) {
          const base = `${rel}#${enclosingName(n)}#${gate}`;
          const k = (seen.get(base) ?? 0) + 1;
          seen.set(base, k);
          sites.push({
            id: k === 1 ? base : `${base}$${k}`,
            file: rel,
            line: sf.getLineAndCharacterOfPosition(n.getStart()).line + 1,
            gate,
          });
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  return sites;
}

const inScope = (abs: string): boolean => {
  const rel = path.relative(repoRoot, abs).split(path.sep).join("/");
  return SCANNED_ROOTS.some((r) => rel.startsWith(`${r}/`));
};
const allSrc = listTs(path.join(repoRoot, "src"));
const scanned = allSrc.filter(inScope);
const helpers = collectHelpers(allSrc.filter((f) => !inScope(f)));
const sites = collectSites(scanned, helpers);

describe("capability-name gate census", () => {
  it("reaches the emitters, the platform layer and the plan library", () => {
    expectReach("source files", scanned.length, 820);
    // The helpers the detector derives today; losing them means the helper
    // scan stopped reaching `src/ir/util/`.
    expect([...helpers]).toEqual(
      expect.arrayContaining(["aggregateIsVersioned", "hasTenantOwned", "fkIndexedFields"]),
    );
  });

  it("no new capability-name gate — key the behaviour on a declared member instead", () => {
    const fresh = sites.filter((s) => !Object.hasOwn(WAIVERS, s.id));
    expect(
      fresh.map(
        (s) =>
          `${s.file}:${s.line} gates on capability name \`${s.gate}\` (id ${s.id}). Key the ` +
          "behaviour on the member the capability declares (a field, a filter, a stamp, a " +
          "save-time precondition) — never on its name.",
      ),
    ).toEqual([]);
  });

  it("waivers ratchet — every entry still names a real site", () => {
    const ids = new Set(sites.map((s) => s.id));
    const stale = Object.keys(WAIVERS).filter((id) => !ids.has(id));
    expect(stale.map((id) => `${id} — no such site any more (delete the waiver)`)).toEqual([]);
  });

  it("deferred waivers expire and lean only on live fences", () => {
    const now = Date.now();
    const bad: string[] = [];
    for (const [id, w] of Object.entries(WAIVERS)) {
      const due = Date.parse(`${w.reviewUntil}T23:59:59Z`);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(w.reviewUntil) || Number.isNaN(due)) {
        bad.push(`${id} — reviewUntil "${w.reviewUntil}" is not a YYYY-MM-DD date`);
        continue;
      }
      if (due < now) bad.push(`${id} — DEFERRAL EXPIRED on ${w.reviewUntil}: "${w.deferred}"`);
      if ((due - now) / 86_400_000 > MAX_DEFERRAL_DAYS) {
        bad.push(`${id} — reviewUntil ${w.reviewUntil} is past the ${MAX_DEFERRAL_DAYS}-day cap`);
      }
      if (!Object.hasOwn(LIVE_FENCES, w.blockedBy)) {
        bad.push(`${id} — blockedBy ${w.blockedBy} is not in LIVE_FENCES`);
      }
    }
    expect(bad).toEqual([]);
  });
});
