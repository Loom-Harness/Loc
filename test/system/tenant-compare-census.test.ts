// Census: a compare with the caller's tenant is false without a tenant
// (`src/ir/plan/tenant-compare.ts`), wherever a model holds one, and no emitter
// writes such a compare of its own.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { callerTenantClaims } from "../../src/ir/plan/tenant-compare.js";
import type { EnrichedLoomModel, ExprIR } from "../../src/ir/types/loom-ir.js";
import { viewForEmission } from "../../src/system/deployable-view.js";
import { dropTsComments } from "../../src/util/ts-scan.js";
import { expectReach } from "../_helpers/census-reach.js";
import { REPO_ROOT } from "../_helpers/ddd-corpus.js";
import { buildLoomModel } from "../_helpers/ir.js";
import { liveSourceFiles } from "../_helpers/live-sources.js";
import { corpusSourceFor } from "../fixtures/corpus/harness.js";
import { CORPUS } from "../fixtures/corpus/manifest.js";

type Node = Record<string, unknown>;
type Binary = Extract<ExprIR, { kind: "binary" }>;
const isObject = (v: unknown): v is Node => typeof v === "object" && v !== null;

const bare = (e: ExprIR): ExprIR => (e.kind === "paren" ? bare(e.inner) : e);
const isNull = (e: ExprIR): boolean => e.kind === "literal" && e.lit === "null";
const claimOf = (e: ExprIR, claims: readonly string[]): string | undefined => {
  const x = bare(e);
  return x.kind === "member" &&
    x.receiver.kind === "ref" &&
    x.receiver.refKind === "current-user" &&
    claims.includes(x.member)
    ? x.member
    : undefined;
};
/** Whether `e` asks somewhere if `claim` is there. */
const asks = (e: unknown, claim: string): boolean => {
  if (!isObject(e)) return false;
  if (e.kind === "binary" && (e.op === "==" || e.op === "!=")) {
    const { left, right } = e as unknown as Binary;
    if ((claimOf(left, [claim]) && isNull(right)) || (claimOf(right, [claim]) && isNull(left)))
      return true;
  }
  return Object.values(e).some((v) => asks(v, claim));
};

interface Found {
  compares: number;
  /** Compares of two references that name no claim. */
  pairs: number;
  open: string[];
}

/** Whether `e` asks somewhere if `side` is there. */
const asksFor = (e: unknown, side: ExprIR): boolean => {
  if (!isObject(e)) return false;
  const text = (x: ExprIR): string =>
    JSON.stringify(bare(x), (k, v) => (k === "origin" ? undefined : v));
  if (e.kind === "binary" && (e.op === "==" || e.op === "!=")) {
    const { left, right } = e as unknown as Binary;
    if (isNull(right) && text(left) === text(side)) return true;
  }
  return Object.values(e).some((v) => asksFor(v, side));
};

/** The compares under `root` that hold for two that have no tenant: with the caller's
 *  tenant, or of two references to the registry that can both be absent. */
function census(
  root: unknown,
  claims: readonly string[],
  registry: string | undefined,
  where: string,
  found: Found,
): void {
  const optionalTenant = (t: Binary["leftType"]): boolean =>
    t?.kind === "optional" && t.inner.kind === "id" && t.inner.targetName === registry;
  const seen = new WeakSet<object>();
  const visit = (node: unknown, asked: readonly unknown[], streamRows: boolean, at: string) => {
    if (!isObject(node)) return;
    if (asked.length === 0) {
      if (seen.has(node)) return;
      seen.add(node);
    }
    // The tenant of a stream can be null, whatever the field's type says.
    const rows = streamRows || node.persistedAs === "eventLog";
    const here = typeof node.name === "string" ? `${at}.${node.name}` : at;
    if (node.kind === "binary") {
      const e = node as unknown as Binary;
      const claim = claimOf(e.left, claims) ?? claimOf(e.right, claims);
      if (claim && (e.op === "==" || e.op === "!=") && !isNull(e.left) && !isNull(e.right)) {
        found.compares++;
        const other = claimOf(e.left, claims) ? e.right : e.left;
        const type = claimOf(e.left, claims) ? e.rightType : e.leftType;
        const alwaysThere =
          e.op === "==" &&
          !rows &&
          (bare(other).kind === "literal" || (type !== undefined && type.kind !== "optional"));
        if (!alwaysThere && !asked.some((a) => asks(a, claim))) found.open.push(`${where}${here}`);
      } else if (
        (e.op === "==" || e.op === "!=") &&
        optionalTenant(e.leftType) &&
        optionalTenant(e.rightType)
      ) {
        found.pairs++;
        if (!asked.some((a) => asksFor(a, e.left) || asksFor(a, e.right)))
          found.open.push(`${where}${here}`);
      }
      if (e.op === "&&" || e.op === "||") {
        visit(e.left, [...asked, e.right], rows, here);
        visit(e.right, [...asked, e.left], rows, here);
        return;
      }
    }
    for (const [key, value] of Object.entries(node))
      if (key !== "origin") visit(value, asked, rows, here);
  };
  visit(root, [], false, "");
}

const live = CORPUS.filter((c) => c.backends.includes("node"));

/** The dead letters of a tenancy, which read the outbox's rows. */
const LETTERS = fs.readFileSync(path.join(REPO_ROOT, "test/behavioral/dead-letters.ddd"), "utf8");

function openCompares(name: string, loom: EnrichedLoomModel, found: Found): void {
  for (const declared of loom.systems)
    for (const d of declared.deployables) {
      if (d.platform !== "node") continue;
      const view = viewForEmission(declared, d);
      census(view.subdomains, callerTenantClaims(view), view.tenancy?.registryName, name, found);
    }
}

describe("a tenant compare is false without a tenant", () => {
  it.each([
    0, 1, 2, 3, 4, 5, 6, 7,
  ])("in every view a live deployable is emitted from (%i)", async (k) => {
    const found: Found = { compares: 0, pairs: 0, open: [] };
    for (const [i, c] of live.entries())
      if (i % 8 === k)
        openCompares(c.id, await buildLoomModel(corpusSourceFor(c.id, "node")), found);
    expect(found.open).toEqual([]);
    expectReach("tenant compares", found.compares, 20);
  });

  it("of two references that can both be absent", async () => {
    const found: Found = { compares: 0, pairs: 0, open: [] };
    const loom = await buildLoomModel(corpusSourceFor("tenant-compare", "node"));
    openCompares("tenant-compare", loom, found);
    expect(found.open).toEqual([]);
    expectReach("pairs of references", found.pairs, 5);
  });

  it("on the rows of a runtime table, which can belong to no tenant", async () => {
    const found: Found = { compares: 0, pairs: 0, open: [] };
    openCompares("dead letters", await buildLoomModel(LETTERS), found);
    expect(found.open).toEqual([]);
    expectReach("tenant compares", found.compares, 3);
  });
});

/** The compares emitters write themselves, and why no tenant on both sides admits nothing. */
const REVIEWED: Record<string, Record<string, string>> = {
  "src/generator/typescript/emit/audit-history.ts": {
    "!== tenant": "the tenant entered is always one",
  },
  "src/generator/typescript/emit/history-actors.ts": {
    "=== tenant": "groups the rows by their own tenant",
    "homeTenant !== tenant": "asks for the actor's tenant first",
  },
  "src/generator/typescript/emit/read-port.ts": {
    "tenant !== ${WORK}.caller.tenant": "the rows are tenant data: each has a tenant",
  },
  "src/generator/typescript/state-ref-admission.ts": {
    "tenant !== work.caller.tenant": "the rows are tenant data: each has a tenant",
  },
  "src/platform/hono/shared/auth-callers.ts": {
    "tenant === beganIn(caller":
      "picks the log frame of a delivery, which grants nothing; two times no tenant is one frame",
    "=== caller.tenant": "the named tenant is always one: a caller in none does not equal it",
    "homeTenant !== org": "the tenant asked about is always one",
  },
  "src/platform/hono/shared/auth-emit.ts": {
    "operatingTenant !== homeTenant":
      "both are texts; equal needs no reason, and the empty one reads no row",
  },
  "src/platform/hono/shared/file-address.ts": {
    "tenant === user?.${source.claim}`": "picks the spelling of an address, which grants nothing",
  },
  "src/platform/hono/shared/files-store-builder.ts": {
    "tenant !== digest(uuid,": "a file of no tenant is told by its own digest and its user",
  },
  "src/platform/hono/shared/realtime-builder.ts": {
    'tenant === "string"': "a type test",
  },
  "src/platform/hono/shared/workflow/statements.ts": {
    "org === `${local}.${guard.tenantField}`": "compares the emitted texts",
  },
};

const TENANT = String.raw`(?:operatingTenant|homeTenant|caller\.tenant|within\.tenant|\btenant\b|\borg\b)`;
const NOTHING = `(?!null|undefined|""|''|"none"|"tenant"|"self"|"claim"|"column")`;
const COMPARE = new RegExp(
  String.raw`(?:${TENANT}[^=!<>,;(){}]{0,12}\s(?:===|!==)\s${NOTHING}|(?:===|!==)\s[\w.$?{} ]*${TENANT}(?!\w))[^)\s;:]*`,
);

describe("an emitter writes no tenant compare of its own", () => {
  it("but the reviewed ones", () => {
    const files = [
      ...liveSourceFiles("src/generator/typescript"),
      ...liveSourceFiles("src/platform/hono"),
    ];
    const seen: Record<string, string[]> = {};
    for (const file of files) {
      const text = dropTsComments(fs.readFileSync(path.join(REPO_ROOT, file), "utf8"));
      for (const line of text.split("\n")) {
        const hit = /["'`]/.test(line) && COMPARE.exec(line);
        if (hit) seen[file] = [...(seen[file] ?? []), hit[0]];
      }
    }
    const reviewed = Object.fromEntries(
      Object.entries(REVIEWED).map(([file, compares]) => [file, Object.keys(compares).sort()]),
    );
    const sorted = Object.fromEntries(
      Object.entries(seen).map(([file, hits]) => [file, [...new Set(hits)].sort()]),
    );
    expect(sorted).toEqual(reviewed);
  });
});
