// The rules and functions of an abstract base are members of every concrete
// below it, and its scaffolded pages show what its response carries.  The
// booted half is the `inheritance-base-members` corpus fixture.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/generate.js";
import { buildLoomModel } from "../_helpers/ir.js";

const MODEL = `
system S {
  subdomain D { context C has handlers {
    abstract aggregate Party is optimisticallyConcurrent {
      code: string check short: code.length < 9
      function mark(): string = code
      function loud(): string = mark() + "!"
    }
    abstract aggregate Person extends Party is optimisticallyConcurrent {
      name: string
      invariant longEnough: name.length > 3
      derived display: string = name
      function mark(): string = name
    }
    aggregate Driver extends Person is optimisticallyConcurrent, has crud {
      license: string
      invariant longEnough: license.length > 1
      derived tag: string = loud()
    }
    aggregate Truck is optimisticallyConcurrent, has crud { plate: string }
  } }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  ui W has pages(of: [A]), home {
    page Hand { route: "/hand" body: Text { label(Driver.name) } }
  }
  deployable api { platform: node contexts: [C] resources: [st] serves: A port: 3000 }
  deployable web { platform: web targets: api ui: W { A: api } design: shadcn port: 3001 }
}
language Domain { term Driver { plural: Drivers } term Truck { plural: Trucks } }`;

const aggregate = async (name: string) => {
  const loom = await buildLoomModel(MODEL);
  return loom.systems[0]!.subdomains[0]!.contexts[0]!.aggregates.find((a) => a.name === name)!;
};

describe("what a concrete inherits beside fields and getters", () => {
  it("holds every rule of the chain, root-most first, two of one name included", async () => {
    const { invariants } = await aggregate("Driver");
    expect(invariants.map((i) => i.source)).toEqual([
      "code check code.length < 9",
      "name.length > 3",
      "license.length > 1",
    ]);
  });

  it("holds each function once, the nearest declaration of a name", async () => {
    const { functions } = await aggregate("Driver");
    expect(functions.map((f) => f.name).sort()).toEqual(["loud", "mark"]);
    const mark = functions.find((f) => f.name === "mark")!;
    expect("expr" in mark.body && mark.body.expr).toMatchObject({ kind: "ref", name: "name" });
  });

  it("calls an inherited function as its own", async () => {
    const tag = (await aggregate("Driver")).derived.find((d) => d.name === "tag")!;
    expect(tag.expr).toMatchObject({ kind: "call", callKind: "function", name: "loud" });
  });

  it("adds nothing to an aggregate that extends none", async () => {
    const truck = await aggregate("Truck");
    expect([truck.invariants.length, truck.functions.length]).toEqual([0, 0]);
  });
});

describe("the scaffolded pages of a concrete", () => {
  const page = async (kind: string): Promise<string> => {
    const files = await generateSystemFiles(MODEL);
    const at = [...files.keys()].find((f) => f.endsWith(`pages/drivers/${kind}.tsx`));
    return files.get(at!)!;
  };

  it("list labels the row by the inherited display and shows inherited fields", async () => {
    const list = await page("list");
    expect(list).toContain("{row.display}");
    expect(list).toContain("{row.code}");
    // `display` shows `name`, so it needs no column of its own.
    expect(list).not.toContain("{row.name}");
  });

  it("detail shows every inherited field and getter", async () => {
    const detail = await page("detail");
    for (const f of ["code", "name", "license", "tag"]) {
      expect(detail).toContain(`drivers-detail-${f}"`);
    }
    // The inherited `display` heads the page.
    expect(detail).toMatch(/<h1 [^>]*>\{driver\.data\.display\}<\/h1>/);
  });
});

// A ui over several contexts has no context of its own to look a base up in.
describe("a ui over two contexts, each with a base", () => {
  it("reads each concrete's inherited members", async () => {
    const context = (ctx: string, base: string, field: string, concrete: string) => `
    context ${ctx} has handlers {
      abstract aggregate ${base} { ${field}: string  derived display: string = ${field} }
      aggregate ${concrete} extends ${base} has crud { note: string }
    }`;
    const model = await buildLoomModel(`
system S {
  subdomain D {${context("One", "Mailed", "email", "Person")}${context("Two", "Called", "phone", "Company")}
  }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource s1 { for: One, kind: state, use: pg }
  resource s2 { for: Two, kind: state, use: pg }
  ui W has pages(of: [A]), home { }
  deployable api { platform: node contexts: [One, Two] resources: [s1, s2] serves: A port: 3000 }
  deployable web { platform: web targets: api ui: W { A: api } design: shadcn port: 3001 }
}
language Domain { term Person { plural: Persons } term Company { plural: Companies } }`);
    expect(model.loweringViolations).toEqual([]);
  });
});
