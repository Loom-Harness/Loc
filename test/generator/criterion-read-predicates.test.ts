// Criterion reads (`Repo.all(C(…))` / `Repo.find(C(…))`) desugar to a
// synthetic `findAllBy<C>` retrieval each backend renders as a runner.  Three
// predicate shapes the runners got wrong:
//
//  - python: the runner appends its own `offset` / `limit` paging keywords, so a
//    criterion param of either name was a duplicate argument (SyntaxError).
//    The colliding param is renamed in the signature AND the predicate.
//  - .NET EF: `this.<refColl>.contains(p)` over an `X id[]` field read the
//    navigation EF `Ignore`s (it lives in the join table) — untranslatable.
//    The repository filters through the join set; the spec keeps the sort.
//  - elixir: the same membership rendered the in-memory `Enum.member?` inside
//    an Ecto `where:`, which does not compile.  It is an `id in subquery(…)`
//    over the `many_to_many` association.
//
// And one shape every backend gets wrong in a different way, refused instead:
// a WHOLE value object as a query operand (`this.ref == r`).

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { generateSystemFilesPyRoles as generateSystemFiles } from "../_helpers/generate.js";
import { parseString } from "../_helpers/index.js";
import { withPlurals } from "../_helpers/plurals.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const src = (platform: string) => `
system X {
  subdomain S { context C has handlers {
    aggregate Pokemon has crud { name: string }
    aggregate Trainer has crud { name: string  party: Pokemon id[] }
    aggregate Product has crud { price: money  name: string }
    criterion CheaperThan(limit: money, offset: int) of Product = this.price < limit
    criterion HasPoke(p: Pokemon id) of Trainer = this.party.contains(p)
    criterion NamedWith(p: Pokemon id, n: string) of Trainer = this.party.contains(p) and this.name == n
    query Cheap { limit: money  offset: int }
    queryHandler Cheap(q: Cheap): Product[] { let r = Product.all(CheaperThan(q.limit, q.offset)) return r }
    query Owners { p: Pokemon id }
    queryHandler Owners(q: Owners): Trainer[] { let x = Trainer.all(HasPoke(q.p)) return x }
    query OwnersNamed { p: Pokemon id  n: string }
    queryHandler OwnersNamed(q: OwnersNamed): Trainer[] { let x = Trainer.all(NamedWith(q.p, q.n)) return x }
  } }
  storage p { type: postgres }
  resource r { for: C, kind: state, use: p }
  deployable api { platform: ${platformSource(platform)}, contexts: [C], dataSources: [r], port: 3000, serves: none }
}
`;

async function file(platform: string, suffix: string): Promise<string> {
  const files = await generateSystemFiles(withPlurals(src(platform)));
  const key = [...files.keys()].find((k) => k.endsWith(suffix));
  expect(key, `${suffix} not emitted`).toBeDefined();
  return files.get(key!)!;
}

describe(".NET EF — reference-collection membership in a criterion read", () => {
  const repo = () => file("dotnet", "Infrastructure/Repositories/TrainerRepository.cs");

  it("a membership composed with a column test keeps both, in the repository", async () => {
    expect(await repo()).toContain(
      ".Where(x => _db.TrainerParty.Any(link => link.TrainerId == x.Id && link.PokemonId == p) && x.Name == n).WithSpecification(new TrainersNamedWithSpec())",
    );
  });
});

describe("a whole value object as a criterion operand is refused", () => {
  const model = (body: string) => `
system X {
  subdomain S { context C has handlers {
    valueObject RefId { code: string }
    aggregate Order is optimisticallyConcurrent, has crud { ref: RefId  alt: RefId? }
    criterion Q(r: RefId, c: string) of Order = ${body}
    query H { r: RefId  c: string }
    queryHandler H(q: H): Order[] { let x = Order.all(Q(q.r, q.c)) return x }
  } }
  storage p { type: postgres }
  resource s { for: C, kind: state, use: p }
  deployable api { platform: node, contexts: [C], dataSources: [s], port: 3000, serves: none
}
}`;
  async function errors(body: string) {
    const { model: m } = await parseString(withPlurals(model(body)), { validate: false });
    return validateLoomModel(enrichLoomModel(lowerModel(m))).filter((d) => d.severity === "error");
  }

  it("`this.ref == r` names the value object and the leaf rewrite", async () => {
    const errs = await errors("this.ref == r");
    expect(errs.map((d) => d.code)).toContain("loom.retrieval-where-not-queryable");
    expect(errs.map((d) => d.message).join("\n")).toContain(
      "whole value object 'this.ref' (RefId) — a value object is stored as its fields",
    );
  });

  it("an optional value object compared with null is refused too", async () => {
    const errs = await errors("this.alt == null");
    expect(errs.map((d) => d.message).join("\n")).toContain(
      "whole value object 'this.alt' (RefId)",
    );
  });

  it("a value-object LEAF stays queryable", async () => {
    expect(await errors("this.ref.code == c")).toEqual([]);
  });
});

describe("a whole value object nested in a value object as a criterion operand is refused", () => {
  const model = (body: string) => `
system X {
  subdomain S { context C has handlers {
    valueObject Inner { code: string }
    valueObject Meta { inner: Inner  alt: Inner?  label: string }
    aggregate Req is optimisticallyConcurrent, has crud { meta: Meta }
    criterion Q(i: Inner, c: string) of Req = ${body}
    query H { i: Inner  c: string }
    queryHandler H(q: H): Req[] { let x = Req.all(Q(q.i, q.c)) return x }
  } }
  storage p { type: postgres }
  resource s { for: C, kind: state, use: p }
  deployable api { platform: node, contexts: [C], dataSources: [s], port: 3000, serves: none
}
}`;
  async function errors(body: string) {
    const { model: m } = await parseString(withPlurals(model(body)), { validate: false });
    return validateLoomModel(enrichLoomModel(lowerModel(m))).filter((d) => d.severity === "error");
  }

  it("`this.meta.inner == i` names the nested value object", async () => {
    const errs = await errors("this.meta.inner == i");
    expect(errs.map((d) => d.code)).toContain("loom.retrieval-where-not-queryable");
    expect(errs.map((d) => d.message).join("\n")).toContain(
      "whole value object 'this.meta.inner' (Inner) nested in a value object",
    );
  });

  it("an optional nested value object compared with null is refused too", async () => {
    const errs = await errors("this.meta.alt == null");
    expect(errs.map((d) => d.message).join("\n")).toContain(
      "whole value object 'this.meta.alt' (Inner) nested in a value object",
    );
  });

  it("a scalar leaf of the outer value object stays queryable", async () => {
    expect(await errors("this.meta.label == c")).toEqual([]);
  });
});
