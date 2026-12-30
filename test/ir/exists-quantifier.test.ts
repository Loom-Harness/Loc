// `exists <Agg> as <row> where …` — the phase-⑦ position and target rules
// (`src/ir/validate/checks/exists-checks.ts`), the queryable-subset arms
// (`src/ir/validate/checks/shared.ts`) and the in-app read enrichment derives
// (`src/ir/enrich/exists-reads.ts`).  What the quantifier DOES — in a query and
// in a gate — is asserted by the `exists-quantifier` corpus fixture's
// behavioural blocks on every backend; this file pins the programs the
// compiler refuses and the derived read's shape, which no booted tier observes.

import { AstUtils } from "langium";
import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { allContexts } from "../../src/ir/types/loom-ir.js";
import { loweredAggregate } from "../../src/ir/types/lowered.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { printExpr } from "../../src/language/print/print-expr.js";
import { parseString } from "../_helpers/parse.js";

const sys = (members: string, other = ""): string => `
system S {
  subdomain M {
    context C {
      aggregate Share has crud {
        target: Doc id
        grantee: string
        revoked: bool
        filter not this.revoked
      }
      aggregate Doc has crud {
        title: string
        ${members}
      }
    }
    context Other {
      aggregate Foreign has crud { doc: string }
    }
  }
  ${other}
}
`;

async function codes(src: string): Promise<string[]> {
  const { model } = await parseString(src, { validate: false });
  return validateLoomModel(enrichLoomModel(lowerModel(model)))
    .filter((d) => d.severity === "error")
    .map((d) => d.code ?? "");
}

describe("exists quantifier", () => {
  it("is admitted in a row filter", async () => {
    const c = await codes(
      sys(`filter exists Share as s where s.target == this.id and s.grantee == this.title`),
    );
    expect(c.filter((x) => x.startsWith("loom.exists"))).toEqual([]);
    expect(c).not.toContain("loom.criterion-not-selectable");
  });

  it("is refused in a precondition (evaluated inside the aggregate)", async () => {
    const c = await codes(
      sys(`operation touch() {
          precondition exists Share as s where s.target == this.id
          title := "x"
        }`),
    );
    expect(c).toContain("loom.exists-outside-query");
  });

  it("is refused over another context's aggregate that no deployable hosts beside it", async () => {
    const c = await codes(sys(`filter exists Foreign as f where f.doc == this.title`));
    expect(c).toContain("loom.exists-cross-context");
  });

  const hosted = (storages: [string, string], platform = "node") => `
  storage a { type: postgres }
  storage b { type: postgres }
  resource cState { for: C, kind: state, use: ${storages[0]} }
  resource otherState { for: Other, kind: state, use: ${storages[1]} }
  deployable d { platform: ${platform}  contexts: [C, Other]  dataSources: [cState, otherState]  port: 4000 }`;

  it("is admitted over another context's aggregate on the same storage", async () => {
    const c = await codes(
      sys(`filter exists Foreign as f where f.doc == this.title`, hosted(["a", "a"])),
    );
    expect(c).not.toContain("loom.exists-cross-context");
  });

  it("is admitted over another context's aggregate on MikroORM", async () => {
    const mikro = hosted(["a", "a"], "node { persistence: mikroorm }");
    const c = await codes(sys(`filter exists Foreign as f where f.doc == this.title`, mikro));
    expect(c).not.toContain("loom.exists-cross-context");
  });

  it("is refused over another context's aggregate on another storage", async () => {
    const c = await codes(
      sys(`filter exists Foreign as f where f.doc == this.title`, hosted(["a", "b"])),
    );
    expect(c).toContain("loom.exists-cross-context");
  });

  it("is refused over the filtered row's own aggregate", async () => {
    const c = await codes(sys(`filter exists Doc as d where d.title == this.title`));
    expect(c).toContain("loom.exists-unsupported");
  });

  it("refuses the bare quantified row and an unknown row column", async () => {
    expect(await codes(sys(`filter exists Share as s where s.grantee == s.nope`))).toContain(
      "loom.criterion-not-selectable",
    );
    expect(
      await codes(sys(`filter exists Share as s where s.grantee.trim() == this.title`)),
    ).toContain("loom.criterion-not-selectable");
  });

  it("is admitted in a public operation's requires and when, as a synthesized read", async () => {
    const src = sys(`operation touch(by: string) when exists Share as s where s.target == this.id {
          requires exists Share as s where s.target == this.id and s.grantee == by
          title := by
        }`);
    expect((await codes(src)).filter((x) => x.startsWith("loom.exists"))).toEqual([]);
    const { model } = await parseString(src, { validate: false });
    const ctx = allContexts(enrichLoomModel(lowerModel(model))).find((c) => c.name === "C")!;
    const shares = ctx.repositories.find((r) => r.aggregateName === "Share")!;
    const reads = shares.finds.filter((f) => f.name.startsWith("findByTarget"));
    // One read per quantifier; the gate's own values (`this.id`, `by`) are
    // lifted into parameters, the row's columns stay columns.
    expect(reads.map((f) => [f.name, f.params.length, f.synthesized, f.takeFirst])).toEqual([
      ["findByTarget", 1, true, true],
      ["findByTargetAndGrantee", 2, true, true],
    ]);
  });

  it("is admitted in a create gate over a create-input argument, and over its own aggregate", async () => {
    const c = await codes(
      sys(`create(title: string) {
          requires not exists Doc as d where d.title == title
        }`),
    );
    expect(c.filter((x) => x.startsWith("loom.exists") || x.startsWith("loom.lifecycle"))).toEqual(
      [],
    );
  });

  const shareFinds = async (members: string): Promise<string[]> => {
    const { model } = await parseString(sys(members), { validate: false });
    const ctx = allContexts(enrichLoomModel(lowerModel(model))).find((c) => c.name === "C")!;
    const finds = ctx.repositories.find((r) => r.aggregateName === "Share")!.finds;
    return finds.filter((f) => f.name.startsWith("find") && f.takeFirst).map((f) => f.name);
  };

  it("shares one read between two gates that ask the same", async () => {
    const gate = "requires exists Share as s where s.target == this.id";
    expect(
      await shareFinds(`operation a() { ${gate} title := "a" }
        operation b() { ${gate} title := "b" }`),
    ).toEqual(["findByTarget"]);
  });

  it("names a read that is no plain match after the operation, numbered from the second", async () => {
    const over = (n: string) => `requires exists Share as s where s.grantee > "${n}"`;
    expect(
      await shareFinds(`operation touch() { ${over("a")} ${over("b")} title := "x" }`),
    ).toEqual(["findForDocTouch", "findForDocTouch2"]);
  });

  it("names a derived read's parameters after the fields, then after the values", async () => {
    const { model } = await parseString(
      sys(`operation rename(first: string, last: string)
          requires not exists Share as s where s.grantee >= first and s.grantee < last and s.target == this.id
        { title := first }`),
      { validate: false },
    );
    const ctx = allContexts(enrichLoomModel(lowerModel(model))).find((c) => c.name === "C")!;
    const shares = ctx.repositories.find((r) => r.aggregateName === "Share")!;
    const read = shares.finds.find((f) => f.name === "findForDocRename");
    expect(read?.params.map((p) => p.name)).toEqual(["grantee", "last", "target"]);
  });

  it("is refused in a private operation's gate (its caller is in-app)", async () => {
    const c = await codes(
      sys(`private operation touch() {
          requires exists Share as s where s.target == this.id
          title := "x"
        }`),
    );
    expect(c).toContain("loom.exists-outside-query");
  });

  // A call evaluates the callee's `exists` gate through the quantified
  // repository on the live targets; a frozen target does not render that read,
  // so it refuses the call (`call:guardedOp@body`).  The call's behaviour is the
  // `scaffold-exists-gated-op` corpus fixture's.
  const guardedCall = (platform: string): string =>
    sys(
      `operation touch() when exists Share as s where s.target == this.id {
          title := "x"
        }`,
      `storage primary { type: postgres }
  resource state { for: C, kind: state, use: primary }
  deployable d { platform: ${platform}  contexts: [C]  dataSources: [state]  port: 4000  serves: none }`,
    ).replace(
      "    }\n    context Other {",
      `      command Touch { d: Doc id }  commandHandler Touch(cmd: Touch) {
        let doc = Doc.get(cmd.d)
        doc.touch()
      }
    }
    context Other {`,
    );

  it("admits an in-app call to an operation whose gate reads a repository on the node", async () => {
    const c = await codes(guardedCall("node"));
    expect(c).not.toContain("loom.exists-outside-query");
    expect(c).not.toContain("loom.target-frozen-unsupported");
  });

  it("refuses that call on a frozen target", async () => {
    expect(await codes(guardedCall("python"))).toContain("loom.target-frozen-unsupported");
  });

  it("ANDs the write scope into a `for write` quantifier", async () => {
    const src = sys(`filter exists Share for write as s where s.target == this.id`).replace(
      "    }\n    context Other {",
      "      policy { deny write on Share }\n    }\n    context Other {",
    );
    expect((await codes(src)).filter((x) => x.startsWith("loom.exists"))).toEqual([]);
    const { model } = await parseString(src, { validate: false });
    const ctx = allContexts(enrichLoomModel(lowerModel(model))).find((c) => c.name === "C")!;
    const doc = ctx.aggregates.find((a) => a.name === "Doc")!;
    const node = loweredAggregate(doc).contextFilters.find((f) => f.kind === "exists");
    // `deny write` admits no row: the row's never-null key tested against null.
    expect(node).toBeDefined();
    expect(JSON.stringify(node)).toContain('"lit":"null"');
  });

  // The gate of `A` takes over the write rule of `B.Card`, whose `CardShare` is foreign to
  // `A`; the read behind the gate stands in `B`, where `CardShare` is not.
  it("admits a `for write` over another context's shared aggregate", async () => {
    const mayWrite = "exists Card for write as c where c.id == card";
    const c = await codes(`
      system S {
        user { id: guid  tenantId: Org id }
        auth { provider: keycloak }
        subdomain D {
          tenancy using Org
          context T { aggregate Org { name: string } }
          context A has multitenancy {
            aggregate Doc {
              card: B.Card id
              create(card: B.Card id) requires ${mayWrite} { }
            }
          }
          context B has multitenancy {
            aggregate CardShare {
              card: Card id
              grantee: Org id
              create(card: Card id, grantee: Org id) requires ${mayWrite} { }
            }
            aggregate Card { label: string }
            policy {
              allow write on Card as k where exists CardShare as s
                where s.card == k.id and s.tenant == k.tenant and s.grantee == currentUser.tenantId
            }
          }
        }
        storage pg { type: postgres }
        resource t { for: T, kind: state, use: pg }
        resource a { for: A, kind: state, use: pg }
        resource b { for: B, kind: state, use: pg }
        deployable d {
          platform: node  contexts: [T, A, B]  dataSources: [t, a, b]
          tenant: user.tenantId  port: 4000
        }
      }`);
    expect(c.filter((x) => /^loom\.(exists|policy|share)/.test(x))).toEqual([]);
  });

  describe("a reference-collection membership inside the quantifier", () => {
    const host = (platform: string) => `
  storage a { type: postgres }
  resource cState { for: C, kind: state, use: a }
  deployable d { platform: ${platform}  contexts: [C]  dataSources: [cState]  port: 4000 }`;
    const rowFilter = sys(
      `friends: Share id[]
        filter exists Share as s where this.friends.contains(s.id)`,
      host("node"),
    );

    it("is admitted on the node", async () => {
      expect(await codes(rowFilter)).toEqual([]);
    });

    const located = async (src: string) => {
      const { model } = await parseString(src, { validate: false });
      const found = validateLoomModel(enrichLoomModel(lowerModel(model))).filter(
        (d) => d.severity === "error",
      );
      expect(found.every((d) => d.origin !== undefined)).toBe(true);
      return found.map((d) => `${d.code} ${d.source}`);
    };
    const on = (src: string, platform: string) =>
      src.replace("platform: node", `platform: ${platform}`);
    // A list read renders the criterion as a retrieval; a paged one as a find.
    const read = (handler: string) =>
      sys(`friends: Share id[]`, host("node")).replace(
        "context C {",
        `context C has handlers {
      criterion Friendly(who: string) of Doc = exists Share as s where s.grantee == who and this.friends.contains(s.id)
      ${handler}`,
      );
    const listRead = read(`query Read { who: string }  queryHandler Read(q: Read): Doc[] {
        let r = Doc.all(Friendly(q.who))
        return r
      }`);
    const pagedRead = read(`query Read { who: string }  queryHandler Read(q: Read): Doc paged {
        return Doc.all(Friendly(q.who), page: { offset: 0, limit: 20 })
      }`);
    const plainFilter = sys(
      `friends: Share id[]
        buddy: Share id
        filter this.friends.contains(this.buddy)`,
      host("node"),
    );

    it.each([
      ["elixir", ["loom.criterion-not-selectable C/Doc"]],
      ["python", ["loom.exists-unsupported C/Doc"]],
      ["dotnet", ["loom.criterion-not-selectable C/Doc"]],
      ["java", ["loom.criterion-not-selectable C/Doc"]],
      ["dotnet { persistence: dapper }", []],
    ])("in a row filter, on %s", async (platform, expected) => {
      expect(await located(on(rowFilter, platform))).toEqual(expected);
    });

    it("in a list read: refused on python only", async () => {
      expect(await located(listRead)).toEqual([]);
      expect(await located(on(listRead, "python"))).toEqual([
        "loom.exists-unsupported C/findAllByFriendly",
      ]);
      for (const p of ["elixir", "dotnet", "java"])
        expect(await located(on(listRead, p))).toEqual([]);
    });

    it("in a paged read: refused on elixir too", async () => {
      expect(await located(pagedRead)).toEqual([]);
      for (const p of ["python", "elixir"]) {
        const found = await located(on(pagedRead, p));
        expect(found.length).toBeGreaterThan(0);
        expect(found.every((d) => d.startsWith("loom.exists-unsupported C/"))).toBe(true);
      }
    });

    it("outside a quantifier, a row filter is refused only where the renderer has no arm", async () => {
      // (`contains(<column>)` is its own refusal, on every host.)
      const src = plainFilter
        .replace("contains(this.buddy)", "contains(currentUser.pid)")
        .replace("system S {", "system S {\n  user { id: guid  pid: Share id }")
        .replace("port: 4000", "port: 4000 auth: required");
      expect(await located(src)).toEqual([]);
      expect(await located(on(src, "python"))).toEqual([]);
      for (const p of ["dotnet", "java", "elixir"])
        expect(await located(on(src, p))).toEqual(["loom.criterion-not-selectable C/Doc"]);
    });
  });

  it("prints back to the source it parsed from", async () => {
    const src = sys(`filter exists Share as s where s.target == this.id`);
    const { model } = await parseString(src, { validate: false });
    const found = AstUtils.streamAllContents(model).find((n) => n.$type === "ExistsExpr");
    expect(found).toBeDefined();
    expect(printExpr(found as never)).toBe("exists Share as s where s.target == this.id");
    const w = sys(`filter exists Share for write as s where s.target == this.id`);
    const parsed = await parseString(w, { validate: false });
    const node = AstUtils.streamAllContents(parsed.model).find((n) => n.$type === "ExistsExpr");
    expect(printExpr(node as never)).toBe("exists Share for write as s where s.target == this.id");
  });
});
