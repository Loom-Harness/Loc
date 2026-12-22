// `loom.repository-name-taken` — an aggregate is read through its plural, so a
// context member holding that name would leave it with no repository, handlers
// or routes.

import { AstUtils } from "langium";
import { describe, expect, it } from "vitest";
import { isCommandHandler, isRepository } from "../../../src/language/generated/ast.js";
import { type ParseResult, parseString } from "../../_helpers/parse.js";

const model = (members: string, language = ""): string => `
  ${language}
  system S {
    subdomain D { context C has handlers {
      event Made { p: Proposal id }
      aggregate Proposal has crud { name: string  operation go() { emit Made { p: id } } }
      ${members}
    } }
    api A has routes(of: D)
    storage pg { type: postgres }
    resource st { for: C, kind: state, use: pg }
    deployable d { platform: node, contexts: [C], dataSources: [st], serves: A, port: 4000 }
  }
`;

const taken = ({ diagnostics }: ParseResult): string[] =>
  diagnostics.filter((d) => d.code === "loom.repository-name-taken").map((d) => d.message);

describe("loom.repository-name-taken", () => {
  it.each([
    ["channel", "channel Proposals { carries: Made delivery: queue retention: work }"],
    ["event", "event Proposals { n: int }"],
    ["value object", "valueObject Proposals { n: int }"],
    ["enum", "enum Proposals { a, b }"],
    ["command", "command Proposals { n: int }"],
    ["workflow", "workflow Proposals { create(n: int) { let x = n } }"],
    ["projection", "projection Proposals { n: int  from Proposal as p  select n = count() }"],
    ["criterion", 'criterion Proposals of Proposal = name == "a"'],
    ["domainService", "domainService Proposals { operation one(): int { return 1 } }"],
  ])("names the %s holding the plural", async (kind, decl) => {
    const [error, ...rest] = taken(await parseString(model(decl)));
    expect(rest).toEqual([]);
    expect(error).toContain(`The ${kind} 'Proposals' takes the name 'Proposals'`);
    expect(error).toContain("aggregate 'Proposal' of context 'C'");
  });

  it("names the aggregate whose repository holds another's plural", async () => {
    const result = await parseString(`system S { subdomain D { context C {
      aggregate Box { n: int }
      aggregate Boxe { n: int }
    } } }`);
    expect(taken(result)).toHaveLength(1);
    expect(taken(result)[0]).toContain("The repository of aggregate 'Box' takes the name 'Boxes'");
  });

  it("names a declared plural that is the aggregate's own name", async () => {
    const result = await parseString(
      model("", "language L { term Proposal { plural: Proposal } }"),
    );
    expect(taken(result)).toHaveLength(1);
    expect(taken(result)[0]).toContain("Declare a different `plural:`");
  });

  it("accepts a member under any other name", async () => {
    const { errors } = await parseString(
      model("channel Proposed { carries: Made delivery: queue retention: work }"),
    );
    expect(errors).toEqual([]);
  });

  it("a test titled like the plural takes no name", async () => {
    const { model: ast, errors } = await parseString(
      model('test "Proposals" for Proposal { expect(true).toBe(true) }'),
    );
    expect(errors).toEqual([]);
    const nodes = AstUtils.streamAllContents(ast).toArray();
    expect(nodes.filter(isRepository).map((r) => r.name)).toContain("Proposals");
    expect(nodes.filter(isCommandHandler).map((h) => h.name)).toContain("GoProposal");
  });
});
