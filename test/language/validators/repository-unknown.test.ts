import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { parseString } from "../../_helpers/parse.js";
import { platformSource } from "../../fixtures/corpus/backends.js";

// A repository verb (`get` / `find` / `getBy` / `findBy` / `all` / `remove`)
// on a name that is no repository.  The read is typed as a read — never as the
// collection quantifier `all(pred)` an unknown receiver falls back to — and
// `loom.repository-unknown` names the cause.  A context `test` reads by
// aggregate name, so there `Note.all()` is the `Note[]` list read.

const model = (body: string, extra = "") => `
system S {
  subdomain Sd { context C {
    aggregate Pokemon has crud { name: string }
    aggregate Trainer has crud { name: string  party: Pokemon id[] }
    ${extra}
    criterion HasPoke(p: Pokemon id) of Trainer = this.party.contains(p)
    ${body}
  } }
}`;

async function errors(src: string): Promise<{ code: string; message: string }[]> {
  const { diagnostics } = await parseString(src);
  return diagnostics
    .filter((d) => d.severity === 1)
    .map((d) => ({ code: String(d.code), message: String(d.message) }));
}

describe("loom.repository-unknown", () => {
  it("names an undeclared aggregate and the aggregates the context reads", async () => {
    const errs = await errors(
      model(
        `query Owners { p: Pokemon id }  queryHandler Owners(q: Owners): Trainer[] { let x = Trainerz.all(HasPoke(q.p))  return x }`,
      ),
    );
    expect(errs.map((e) => e.code)).toEqual(["loom.repository-unknown"]);
    expect(errs[0]!.message).toContain("no aggregate named 'Trainerz' is declared in context 'C'");
    expect(errs[0]!.message).toContain("'Pokemon', 'Trainer'");
    // Not the misleading quantifier typing.
    expect(errs[0]!.message).not.toContain("bool");
  });

  it("reports `get` on an undeclared name too", async () => {
    const errs = await errors(
      model(
        `query One { t: Trainer id }  queryHandler One(q: One): Trainer { let x = Trainerz.get(q.t)  return x }`,
      ),
    );
    expect(errs.map((e) => e.code)).toEqual(["loom.repository-unknown"]);
  });

  it("stays silent on a read through the aggregate's own name", async () => {
    const errs = await errors(
      model(
        `query Owners { p: Pokemon id }  queryHandler Owners(q: Owners): Trainer[] { let x = Trainer.all(HasPoke(q.p))  return x }`,
      ),
    );
    expect(errs).toEqual([]);
  });

  it("leaves a collection quantifier on a value alone", async () => {
    const errs = await errors(
      model(
        `query Any { t: Trainer id  p: Pokemon id }  queryHandler Any(request: Any): bool { let x = Trainer.get(request.t)  return x.party.all(q => q == request.p) }`,
      ),
    );
    expect(errs).toEqual([]);
  });
});

const testModel = (body: string) => `
system P {
  subdomain S {
    context C has handlers {
      aggregate Note has crud { text: string }
      criterion Long of Note = this.text == "long"
      test "notes" {
        ${body}
      }
    }
  }
  api A has routes(of: S)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: PLATFORM  contexts: [C]  dataSources: [st]  serves: A  port: 4000 }
}`;

describe("`Agg.all()` in a context test is the list read", () => {
  const body = `let seen = Note.all()
        expect(seen.count).toBe(0)`;

  it("types as the aggregate list, not the quantifier's bool", async () => {
    expect(await errors(testModel(body).replace("PLATFORM", "node"))).toEqual([]);
  });

  it("refuses an argument: the test read is the whole collection", async () => {
    const errs = await errors(
      testModel(`let seen = Note.all(Long)
        expect(seen.count).toBe(0)`).replace("PLATFORM", "node"),
    );
    expect(errs.map((e) => e.code)).toEqual(["loom.repo-all-arg"]);
    expect(errs[0]!.message).toContain("in a context 'test' reads the whole collection");
  });

  const read: Record<string, [string, string]> = {
    node: [
      "test/c.integration.test.ts",
      // One unlimited page: a size any test could exceed would truncate the read.
      `const seen = (await repos.note.all(1, Number.MAX_SAFE_INTEGER, "id", "asc")).items;`,
    ],
    python: [
      "tests/test_c_integration.py",
      `seen = (await note_repo.all(1, 1000, "id", "asc")).items`,
    ],
    dotnet: [
      "CIntegrationTests.cs",
      `var seen = (await noteRepo.AllAsync(1, 1000, "id", "asc")).Items;`,
    ],
    java: ["CIntegrationTests.java", "var seen = noteRepository.findAll();"],
    elixir: ["test/c_integration_test.exs", "{:ok, %{items: seen}} = D.C.list_notes()"],
  };
  for (const [platform, [suffix, line]] of Object.entries(read)) {
    it(`${platform}: emits the repository's list read`, async () => {
      const files = await generateSystemFiles(
        testModel(body).replace("PLATFORM", platformSource(platform)),
      );
      const hit = [...files.entries()].find(([p]) => p.endsWith(suffix));
      expect(hit, `an emitted file ending in ${suffix}`).toBeDefined();
      expect(hit![1]).toContain(line);
    });
  }
});

// A call on an aggregate's name by a member it does not answer has nothing to
// resolve against in any body, so one AST check speaks for all of them.
describe("loom.repo-unknown-call", () => {
  const bodies: [string, (c: string) => string][] = [
    [
      "commandHandler let",
      (c) => `command H { t: Trainer id }  commandHandler H(cmd: H) { let a = ${c}(cmd.t) }`,
    ],
    [
      "commandHandler statement",
      (c) => `command H { t: Trainer id }  commandHandler H(cmd: H) { ${c}(cmd.t) }`,
    ],
    [
      "queryHandler nested",
      (c) => `query H { t: Trainer id }  queryHandler H(q: H): string { return ${c}(q.t).name }`,
    ],
    [
      "lambda",
      (c) =>
        `query H { ts: Trainer id[] }  queryHandler H(q: H): string[] { let n = q.ts.map(t => ${c}(t).name)  return n }`,
    ],
    [
      "match arm",
      (c) =>
        `query H { t: Trainer id  x: bool }  queryHandler H(q: H): string { return match { q.x => ${c}(q.t).name, else => "" } }`,
    ],
    ["workflow create", (c) => `workflow W { create(t: Trainer id) { let a = ${c}(t) } }`],
    [
      "workflow on",
      (c) =>
        `event Ev { trainer: Trainer id }  channel F { carries: Ev  delivery: queue  retention: work }
         workflow W { on(e: Ev) { let a = ${c}(e.trainer) } }`,
    ],
    [
      "domain service",
      (c) =>
        `domainService S { operation f(t: Trainer id): string { let a = ${c}(t)  return a.name } }`,
    ],
    ["criterion", (c) => `criterion K(t: Trainer id) of Pokemon = name == ${c}(t).name`],
    [
      "aggregate operation",
      (c) => `aggregate Gym { name: string  operation op(t: Trainer id) { let a = ${c}(t) } }`,
    ],
    [
      "aggregate function",
      (c) => `aggregate Gym { name: string  function f(t: Trainer id): string = ${c}(t).name }`,
    ],
    [
      "unit test",
      (c) => `aggregate Gym { name: string  test "t" { let a = ${c}("x")  expect(1).toBe(1) } }`,
    ],
    ["context test", (c) => `test "t" { let a = ${c}("x")  expect(1).toBe(1) }`],
  ];

  it.each(bodies)("names the aggregate and what it answers in a %s", async (where, body) => {
    const hit = (await errors(model(body("Trainer.getById")))).filter(
      (e) => e.code === "loom.repo-unknown-call",
    );
    expect(hit).toHaveLength(1);
    expect(hit[0]!.message).toContain("aggregate 'Trainer' has no 'getById'");
    // A unit test reads no repository, so it is offered the factory alone.
    expect(hit[0]!.message).toContain(where === "unit test" ? "'create(…)' here" : "'get'");
  });

  it("suggests the verb a generated method name stands for", async () => {
    const [e] = await errors(
      model(
        `command H { t: Trainer id }  commandHandler H(cmd: H) { let a = Trainer.getById(cmd.t) }`,
      ),
    );
    expect(e!.message).toContain("Write 'Trainer.get(…)'");
  });

  it.each([
    ["its declared plural", "Trainers", "language L { term Trainer { plural: Trainers } }"],
    ["the undeclared default", "TrainerRepository", ""],
  ])("speaks for the repository's own name (%s) where no other check does", async (_, repo, lang) => {
    const errs = await errors(
      `${lang}\n${model(`command H { t: Trainer id }  commandHandler H(cmd: H) { ${repo}.bogus(cmd.t) }`)}`,
    );
    expect(errs.map((e) => e.code)).toEqual(["loom.repo-unknown-call"]);
    expect(errs[0]!.message).toContain("On 'Trainer' you can call 'create(…)' or read with 'get'");
  });

  it("lists only the test vocabulary in a context test", async () => {
    const [e] = await errors(model(`test "t" { Trainer.history("x") }`));
    expect(e!.code).toBe("loom.repo-unknown-call");
    expect(e!.message).toContain("read with 'get', 'find', 'all'.");
  });

  it("says where a foreign aggregate lives", async () => {
    const src = model(
      `command H { t: Trainer id }  commandHandler H(cmd: H) { let a = Far.getById(cmd.t) }`,
    ).replace(/\} \}\n\}$/, "} context E { aggregate Far has crud { name: string } } }\n}");
    const hit = (await errors(src)).filter((e) => e.code === "loom.repo-unknown-call");
    expect(hit[0]!.message).toContain("an aggregate of context 'E'");
  });

  it("stays silent on the reads, the factory and an event-sourced named create", async () => {
    const errs = await errors(
      model(`aggregate Ledger persistedAs eventLog {
          owner: string
          create open(owner: string) { emit Opened { ledger: id, owner: owner } }
          apply(e: Opened) { owner := e.owner }
        }
        event Opened { ledger: Ledger id  owner: string }
        command H { t: Trainer id }
        commandHandler H(cmd: H) {
          let a = Trainer.get(cmd.t)
          let b = Trainer.find(cmd.t)
          let l = Ledger.open("x")
          precondition a.name != "" and b != null
        }
        test "t" { let n = Trainer.create(name: "a")  let r = Trainer.get(n.id)  expect(r.name).toBe("a") }`),
    );
    expect(errs.filter((e) => e.code === "loom.repo-unknown-call")).toEqual([]);
  });

  it("leaves a local of the same name alone", async () => {
    const errs = await errors(
      model(
        `query H { ts: Trainer id[] }  queryHandler H(q: H): bool[] { let n = q.ts.map(Trainer => Trainer.bogus())  return n }`,
      ),
    );
    expect(errs.filter((e) => e.code === "loom.repo-unknown-call")).toEqual([]);
  });
});
