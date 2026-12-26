// A ui renders in one framework, and a `function` reads no `currentUser`.
import { describe, expect, it } from "vitest";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { validate } from "../_helpers/versioned.js";

const raised = async (source: string, code: string): Promise<string[]> =>
  (await validate(source)).diagnostics.filter((d) => d.code === code).map((d) => d.message);

const FRAMEWORKS = "loom.ui-several-frameworks";
const system = (ui: string, web: string): string =>
  bindUiApis(`system S {
  subdomain D { context C has handlers { aggregate Task has crud { title: string } } }
  api A has routes(of: D)
  ${ui}
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: A port: 3000 }
  ${web}
}`);
const page = `page Home { route: "/" body: Text { "Hi" } }`;
const web = (name: string, platform: string, design: string, ui: string, port: number): string =>
  `deployable ${name} { platform: ${platform} design: ${design} targets: api ui: ${ui} port: ${port} }`;

describe("the framework of a ui", () => {
  it("is one: a second framework names both deployables", async () => {
    const got = await raised(
      system(
        `ui W { ${page} }`,
        web("one", "web", "shadcn", "W", 3001) + web("two", "feliz", "corporate", "W", 3002),
      ),
      FRAMEWORKS,
    );
    expect(got).toHaveLength(1);
    expect(got[0]).toMatch(/'W' is mounted by 'one' as react and by 'two' as feliz/);
  });

  it("may be mounted twice in the same framework", async () => {
    const twice = web("one", "web", "shadcn", "W", 3001) + web("two", "web", "shadcn", "W", 3002);
    expect(await raised(system(`ui W { ${page} }`, twice), FRAMEWORKS)).toEqual([]);
  });

  it("may differ between two uis", async () => {
    const uis = `ui W { ${page} } ui V { ${page} }`;
    const hosts =
      web("one", "web", "shadcn", "W", 3001) + web("two", "feliz", "corporate", "V", 3002);
    expect(await raised(system(uis, hosts), FRAMEWORKS)).toEqual([]);
  });
});

describe("currentUser in a function", () => {
  const CODE = "loom.currentuser-not-in-request-scope";
  const model = (
    root: string,
    inside: string,
    user = "user { id: string  role: string }",
  ): string =>
    bindUiApis(`${root}
system S {
  ${user}
  subdomain D { context C has handlers {
    aggregate Task has crud { title: string  owner: string  operation go() requires owner == currentUser.id { title := "x" } }
    ${inside}
  } }
}`);

  it("is refused at file level, naming a policy and a parameter as the ways to write it", async () => {
    const got = await raised(
      model(`function mine(o: string): bool = o == currentUser.id`, ""),
      CODE,
    );
    expect(got).toHaveLength(1);
    expect(got[0]).toMatch(/function 'mine'/);
    expect(got[0]).toMatch(/policy mine\(…\)/);
    expect(got[0]).toMatch(/pass the value in as a parameter/);
  });

  it("is refused in a workflow's function", async () => {
    const wf = `workflow W { create(t: string) { let x = mine(t)  Task.create(title: x, owner: x) } function mine(o: string): string = currentUser.id }`;
    expect(await raised(model("", wf), CODE)).toHaveLength(1);
  });

  it("is accepted as an argument, and in a named policy", async () => {
    const root = `function same(a: string, b: string): bool = a == b`;
    const inside = `policy Mine(o: string): bool = same(o, currentUser.id)`;
    expect(await raised(model(root, inside), CODE)).toEqual([]);
  });
});
