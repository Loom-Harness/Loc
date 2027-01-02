// Census: a repository's statement on tenant data names the row's tenant
// (`src/generator/typescript/row-tenant.ts`).
//
// Checked on the emitted text because nothing else can see it: a save loads its row
// through the tenant filter and a document's predicate runs again in the app, so
// leaving the tenant out of a WHERE changes no answer.  It is the second lock on the
// write, and what keeps the other tenants' documents out of the process.

import { describe, expect, it } from "vitest";
import { rowTenantField } from "../../src/ir/plan/tenant-tables.js";
import { expectReach } from "../_helpers/census-reach.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { buildLoomModel, enrichedContexts } from "../_helpers/ir.js";
import { corpusSourceFor } from "../fixtures/corpus/harness.js";

/** Saves of every saving shape, and a document read with `ignoring`. */
const CASES = [
  "tenant-child-rows",
  "policy-document",
  "row-rules-ignoring",
  "tenancy-owned",
  "unique-per-org",
] as const;

const WRITE = /\.(?:update|delete)\(schema\.|\.native(?:Update|Delete)\(/;
const UPSERT = /\.onConflictDoUpdate\(|\bem\.upsert(?:Many)?\(/;
/** An upsert that leaves the row it meets as it is overwrites nothing, like Drizzle's
 *  `onConflictDoNothing`. */
const KEEPS = /\bonConflictAction: "ignore"/;
const READ = /\.from\(schema\.|\bem\.find(?:One)?\(/;

interface Statement {
  readonly method: string;
  readonly text: string;
}

/** The lines of `file` that match `which`, each with the method it is in. */
function statements(file: string, which: RegExp): Statement[] {
  let method = "";
  return file.split("\n").flatMap((text) => {
    method = /^ {2}(?:private )?async (#?\w+)/.exec(text)?.[1] ?? method;
    return which.test(text) ? [{ method, text: text.trim() }] : [];
  });
}

/** The conditions of a statement: a Drizzle WHERE, or the first object of a MikroORM
 *  call, which is its filter. */
function conditionsOf(text: string): string {
  if (text.includes(".where(")) return text.slice(text.lastIndexOf(".where("));
  const from = /\(\w+Row, \{/.exec(text);
  if (from === null) return "";
  let at = from.index + from[0].length;
  for (let depth = 1; depth > 0 && at < text.length; at++)
    depth += text[at] === "{" ? 1 : text[at] === "}" ? -1 : 0;
  return text.slice(from.index, at);
}

/** What an upsert finds the row it overwrites by: its conflict key, and the condition on
 *  the update.  The values it sets name the tenant too, and hold nothing back. */
function overwritesBy(text: string): string {
  const key =
    /\btarget: (\[[^\]]*\]|[\w.]+)|\bonConflictFields: (\[[^\]]*\])/.exec(text)?.[0] ?? "";
  const only = text.indexOf("setWhere:");
  return only < 0 ? key : key + text.slice(only);
}

/** A read that drops the tenant filter (`ignoring tenantOwned`) must not ask for it. */
const DROPS = /IgnoringTenantOwned$/;

describe.each([undefined, "mikroorm"] as const)("a statement on tenant data (%s)", (adapter) => {
  it.each(CASES)("names the tenant: %s", async (id) => {
    const source = corpusSourceFor(id, "node", adapter);
    const files = await generateSystemFiles(source);
    const open: string[] = [];
    let seen = 0;
    for (const ctx of enrichedContexts(await buildLoomModel(source)))
      for (const agg of ctx.aggregates) {
        if (!rowTenantField(agg)) continue;
        const name = `${agg.name[0]!.toLowerCase()}${agg.name.slice(1)}.repository.ts`;
        const path = [...files.keys()].find((f) => f.endsWith(`/${name}`));
        if (path === undefined) continue;
        const document = agg.savingShape === "document";
        for (const s of statements(files.get(path)!, WRITE)) {
          seen++;
          if (!/tenant/i.test(conditionsOf(s.text)))
            open.push(`${agg.name}.${s.method}: ${s.text}`);
        }
        for (const s of statements(files.get(path)!, UPSERT)) {
          seen++;
          if (KEEPS.test(s.text)) continue;
          if (!/tenant/i.test(overwritesBy(s.text)))
            open.push(`${agg.name}.${s.method}: ${s.text}`);
        }
        if (!document) continue;
        for (const s of statements(files.get(path)!, READ)) {
          seen++;
          if (/tenant/i.test(conditionsOf(s.text)) === DROPS.test(s.method))
            open.push(`${agg.name}.${s.method}: ${s.text}`);
        }
      }
    expect(open).toEqual([]);
    expectReach(`statements of ${id}`, seen, 2);
  });
});
