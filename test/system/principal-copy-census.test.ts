// Census for the `principalCopy` fact (`src/ir/plan/principal-copy.ts`,
// rulings 238 / 523): the copy of the caller a record keeps is the plan's
// fixed shape, and no live emitter spells one of its own.
//
// What it checks, and why each is the strongest available tier:
//   1. The copy's field list is spelled only by the plan: `homeOrg` — the one
//      copy field no principal carries — appears nowhere else under `src/`
//      except the node auth middleware's own local of that name.  An emitter
//      that hand-built the copy would have to spell it.
//   2. Generated node output (wiring nothing boots on its own): the copy
//      module's object literals hold exactly the plan's fields in order, the
//      audit actor and the event origin both call `principalCopy`, and a
//      custom claim never appears in the copy, the actor or the origin.
//
// The frozen backends keep their own actor (each its declared claims): a
// listed known difference, not a live emitter (rows 625, 639).

import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { PRINCIPAL_COPY_FIELDS } from "../../src/ir/plan/principal-copy.js";
import { expectReach } from "../_helpers/census-reach.js";
import { generateSystemFiles } from "../_helpers/generate.js";

const SRC_DIR = path.resolve(__dirname, "../../src");

function tsFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === "generated" ? [] : tsFiles(p);
    return e.name.endsWith(".ts") ? [p] : [];
  });
}

/** Files allowed to spell `homeOrg`, each with why. */
const HOME_ORG_SPELLERS: Record<string, string> = {
  "ir/plan/principal-copy.ts": "the fact itself",
  "platform/hono/shared/auth-emit.ts":
    "the switch gate's local for the caller's home org (no copy is built there)",
  "generator/java/emit/auth.ts": "the frozen switch gate's local for the home org",
  "generator/dotnet/auth-emit.ts": "the frozen switch gate's local for the home org",
  "generator/typescript/emit/history-actors.ts":
    "the history read's lookup of a stored copy's home org (no copy is built there)",
};

const MODEL = `
system S {
  roles { admin }
  user { id: string  tenantId: string  role: string  permissions: string[]  nickname: string? }
  subdomain M {
    tenancy using Org
    context C has handlers {
      aggregate Org has crud { name: string }
      policy { write Org requires currentUser.role == admin }
      aggregate Note audited is tenantOwned, auditable {
        body: string
        create(body: string) { body := body }
        operation file() { emit NoteFiled { note: id } }
        destroy { }
      }
      event NoteFiled is tenantOwned { note: Note id }
      aggregate Receipt is tenantOwned has crud { n: int }
      workflow ack {
        note: Note id
        create(e: NoteFiled) by e.note { send CreateReceiptCommand { n: 1 } }
      }
    }
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  api A has routes(of: M)
  deployable api { platform: node contexts: [C] dataSources: [st] serves: A port: 3000 auth: required tenant: user.tenantId }
}
`;

describe("principalCopy census", () => {
  it("spells the copy's fields only in the plan", () => {
    const files = tsFiles(SRC_DIR);
    expectReach("src/ TypeScript files", files.length, 1000);
    const spellers = files
      .filter((f) => /\bhomeOrg\b/.test(fs.readFileSync(f, "utf8")))
      .map((f) => path.relative(SRC_DIR, f).split(path.sep).join("/"));
    expect(spellers.sort()).toEqual(Object.keys(HOME_ORG_SPELLERS).sort());
  });

  it("renders the plan's copy on node, and the actor and the origin read it", async () => {
    const files = await generateSystemFiles(MODEL);
    const copy = files.get("api/platform/auth/principal-copy.ts")!;
    expect(copy, "auth/principal-copy.ts").toBeDefined();
    const objects = [...copy.matchAll(/return \{\n([\s\S]*?)\n\s*\};/g)].map((m) =>
      [...m[1]!.matchAll(/^\s*(\w+):/gm)].map((k) => k[1]),
    );
    expect(objects).toEqual([[...PRINCIPAL_COPY_FIELDS], [...PRINCIPAL_COPY_FIELDS]]);
    expect(files.get("api/platform/audit/actor.ts")).toMatch(/principalCopy\(user\)/);
    expect(files.get("api/platform/auth/middleware.ts")).toMatch(/actor: principalCopy\(/);
    for (const p of ["api/platform/auth/principal-copy.ts", "api/platform/audit/actor.ts"])
      expect(files.get(p), p).not.toMatch(/nickname/);
  });

  // Wiring no booted tier observes: `tenant_id` / `operating_org` are not on
  // any wire, so this pins that every node audit insert fills both (ruling 249):
  // the one in each aggregate's history store, whichever handler calls it.
  it("fills tenant_id and operating_org on every node audit insert", async () => {
    const files = await generateSystemFiles(MODEL);
    const inserts = [...files.entries()].flatMap(([p, src]) =>
      p.startsWith("api/") && !p.startsWith("api/platform/")
        ? (src.match(/auditId: [^,]+,[\s\S]*?parentId:/g) ?? [])
        : [],
    );
    expectReach("audit inserts", inserts.length, 1);
    for (const ins of inserts) {
      expect(ins).toMatch(/tenantId: \((\w+)\.tenantId \|\| by\.operatingOrg\) \?\? null,/);
      expect(ins).toContain("operatingOrg: by.operatingOrg,");
    }
    expect(files.get("api/c/history.store.ts")).toContain("operatingOrg: auditOperatingOrg(),");
  });
});
