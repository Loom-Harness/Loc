// A built-in store is read by its aggregate's name (`DeadLetter.all()`), like
// every aggregate.  Its plural is an author's to declare, and a declaration by
// that name never captures a read of the store.

import { AstUtils } from "langium";
import { describe, expect, it } from "vitest";
import { isBoundedContext, isQueryHandler } from "../../src/language/generated/ast.js";
import { printStructural } from "../../src/language/print/print-structural.js";
import { buildLoomModel, enrichedContexts } from "../_helpers/ir.js";
import { parseString } from "../_helpers/parse.js";

const system = (ctx: string) => `
system S {
  user { id: string  tenantId: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain M {
    tenancy using Org
    context C has handlers {
      aggregate Org has crud { name: string }
      aggregate Order has crud { n: string  operation go() { emit Gone { n: 1 } } }
      event Gone { n: int }
      channel Orders { carries: Gone  retention: log }
      policy { read AuditEntry requires true  read DeadLetter requires true }
      ${ctx}
    }
  }
  api A has routes(of: M)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node contexts: [C] dataSources: [st] serves: A port: 4000 auth: required }
}`;

const errors = async (src: string) =>
  (await parseString(src, { validate: true })).diagnostics
    .filter((d) => d.severity === 1)
    .map((d) => ({ code: String(d.code), message: String(d.message) }));

const STORES = [
  ["DeadLetter", "DeadLetters"],
  ["AuditEntry", "AuditEntries"],
  ["AccessRecord", "AccessRecords"],
] as const;

describe("the names of a built-in store", () => {
  for (const [agg, plural] of STORES) {
    for (const written of [plural, `${agg}Repository`]) {
      it(`refuses ${written}.all(), naming ${agg}.all(…)`, async () => {
        const errs = await errors(
          system(
            `query Q { }  queryHandler Q(q: Q): int { let r = ${written}.all()  return r.count }`,
          ),
        );
        expect(errs.map((e) => e.code)).toContain("loom.repository-unknown");
        expect(errs.map((e) => e.message).join()).toContain(`Write \`${agg}.all(…)\``);
      });
    }

    it(`${plural} is an author's to declare`, async () => {
      expect(
        await errors(
          system(`valueObject ${plural} { v: int }
            aggregate Box has crud { held: ${plural} }`),
        ),
      ).toEqual([]);
    });
  }

  it("an author's declaration captures no read of the store", async () => {
    const ctx = enrichedContexts(
      await buildLoomModel(
        system(`valueObject DeadLetters { v: int }
          enum AuditEntries { a, b }
          query Letters { }  queryHandler Letters(q: Letters): DeadLetterResponse paged { let r = DeadLetter.all()  return r }
          query Trail { }  queryHandler Trail(q: Trail): AuditEntryResponse paged { let r = AuditEntry.all()  return r }`),
      ),
    ).find((c) => c.name === "C")!;
    const reads = ctx.queryHandlers
      .filter((h) => ["Letters", "Trail"].includes(h.name))
      .flatMap((h) => h.statements)
      .flatMap((s) => (s.kind === "repo-let" ? [[s.aggName, s.repoName]] : []));
    expect(reads).toEqual([
      ["DeadLetter", "DeadLetterRepository"],
      ["AuditEntry", "AuditEntryRepository"],
    ]);
  });

  it("an aggregate of that name is read as itself", async () => {
    const ctx = enrichedContexts(
      await buildLoomModel(
        system(`aggregate AccessRecords has crud { v: int }
          query One { row: AccessRecords id }  queryHandler One(q: One): AccessRecordsResponse {
            let r = AccessRecords.get(q.row)
            return r
          }`),
      ),
    ).find((c) => c.name === "C")!;
    const [read] = ctx.queryHandlers.find((h) => h.name === "One")!.statements;
    expect(read).toMatchObject({ kind: "repo-let", aggName: "AccessRecords" });
  });

  it("a scaffolded read prints the aggregate's name, so it parses again", async () => {
    const { model } = await parseString(system(""), { validate: false });
    const ctx = AstUtils.streamAllContents(model)
      .filter(isBoundedContext)
      .find((c) => c.name === "C")!;
    const text = ctx.members
      .filter(isQueryHandler)
      .map((h) => printStructural(h))
      .join("\n");
    expect(text).toContain("DeadLetter.get(");
    expect(text).toContain("Order.all(");
    expect(text).not.toMatch(/(DeadLetters|DeadLetterRepository|AuditEntryRepository)\./);
  });
});
