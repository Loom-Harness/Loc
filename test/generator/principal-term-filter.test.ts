// A capability `filter` may test the principal alone — a column-free `==` /
// `!=` over `currentUser.<claim>` (`principalTerm`, src/ir/util/principal-term.ts):
//
//     filter currentUser.role == "agent" || this.customer == currentUser.customerId
//
// Every backend decides the term in its host language against the request
// principal and drops the boolean into the query as a constant, so the SQL
// never compares a bound claim to a literal (where a null claim would make
// `!=` UNKNOWN instead of Loom's `true`).  The filter rides every read — the
// synthesised by-id read included — which is what lets "agents see all,
// customers see their own" cover single-record reads.  Each block pins the
// term's rendering on one read path per backend / persistence adapter, and
// that the column half of the filter still renders beside it.

import { describe, expect, it } from "vitest";
import { inlineDapperScope } from "../_helpers/dapper-scope.js";
import { inlineDrizzleScope } from "../_helpers/drizzle-scope.js";
import { generateSystemFilesPyRoles as generateSystemFiles } from "../_helpers/index.js";
import { withPlurals } from "../_helpers/plurals.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const source = (platform: string): string => `
system Desk {
  roles { agent }
  user {
    id: string
    role: string
    tier: Tier?
    customerId: Customer id?
  }
  auth { provider: keycloak  enforcement: opt }
  subdomain S {
    context T has handlers {
      enum Tier { Gold, Basic }
      aggregate Customer has crud { name: string }
      aggregate Ticket has crud {
        subject: string
        customer: Customer id
        filter currentUser.role == agent or currentUser.tier == Gold or (currentUser.customerId != null and this.customer == currentUser.customerId)
      }
      criterion HasSubject of Ticket = subject != ""
      retrieval Recent of Ticket { where HasSubject }
    }
  }
  storage primary { type: postgres }
  resource st { for: T, kind: state, use: primary }
  deployable api { platform: ${platformSource(platform)}, contexts: [T], dataSources: [st], auth: required, port: 3000, serves: none }
}
`;

async function emitted(platform: string, pathRe: RegExp): Promise<string> {
  const files = await generateSystemFiles(withPlurals(source(platform)));
  const hits = [...files.entries()].filter(([p]) => pathRe.test(p));
  expect(hits.length, `${platform}: no file matches ${pathRe}`).toBeGreaterThan(0);
  return hits.map(([, c]) => inlineDrizzleScope(files, inlineDapperScope(c))).join("\n");
}

describe("capability filter principal terms render on every backend", () => {
  it("node / drizzle: a JS-decided constant sql`true` / sql`false`, by-id read included", async () => {
    const repo = await emitted("node", /\/ticket\.repository\.ts$/);
    expect(repo).toContain('(userOf(this.#work.caller).role === "agent" ? sql`true` : sql`false`)');
    expect(repo).toContain('(userOf(this.#work.caller).tier === "Gold" ? sql`true` : sql`false`)');
    expect(repo).toContain(
      "(userOf(this.#work.caller).customerId != null ? sql`true` : sql`false`)",
    );
    // The by-id read carries the whole filter.
    expect(repo).toMatch(
      /where\(and\(eq\(schema\.tickets\.id, id\), or\(or\(\(userOf\(this\.#work\.caller\)\.role === "agent"/,
    );
    // A nullable claim behind the CALL-rooted accessor is narrowed explicitly
    // (TS does not narrow `userOf(this.#work.caller).x` across the ternary).
    expect(repo).toContain("eq(schema.tickets.customer, userOf(this.#work.caller).customerId!)");
    // The terms live in the scope helper module, which imports what they render with.
    const scopes = await emitted("node", /\/read-scopes\.ts$/);
    expect(scopes).toMatch(/import \{[^}]*\bsql\b[^}]*\} from "drizzle-orm"/);
  });

  it("node / mikroorm: a constant raw condition per term", async () => {
    // The filter is a default schema filter: its `cond` runs per query, so the
    // principal's terms are decided when the query runs.
    const repo = await emitted("node { persistence: mikroorm }", /host\/entities\.ts$/);
    expect(repo).toContain('[raw(filterUser(em).role === "agent" ? "1 = 1" : "1 = 0")]: []');
    expect(repo).toContain('[raw(filterUser(em).tier === "Gold" ? "1 = 1" : "1 = 0")]: []');
    expect(repo).toMatch(/import \{[^}]*\braw\b[^}]*\} from "@mikro-orm\/core";/);
  });

  it("java: a Java-decided Boolean @ParamDef in the entity @Filter", async () => {
    const entity = await emitted("java", /\/Ticket\.java$/);
    expect(entity).toMatch(/:principalTerm_[0-9a-f]{8} = true/);
    expect(entity).toMatch(/@ParamDef\(name = "principalTerm_[0-9a-f]{8}", type = Boolean\.class/);
    expect(entity).toContain(
      'return (caller != null && java.util.Objects.equals(caller.role(), "agent"));',
    );
    expect(entity).toContain(
      "return (caller != null && java.util.Objects.equals(caller.tier(), com.loom.api.t.domain.Tier.Gold));",
    );
    // No query re-decides it.
    expect(await emitted("java", /TicketJpaRepository\.java$/)).not.toContain(
      "currentUserAccessor",
    );
  });
});
