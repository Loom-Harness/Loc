// A hand-written handler gets its repositories with every find across tenants marked
// (`widenedFirst`), so that one called after a write throws.  Which finds those are is
// read off the IR; this holds the list against the finds the repository really has, which
// no booted case would miss.
import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";

const source = (platform: string) => `system S {
  user { id: string  tenantId: Org id }
  auth { provider: keycloak  enforcement: opt }
  subdomain D {
    tenancy using Org
    context Dir has handlers { aggregate Org { name: string  create(name: string) requires false { name := name } } }
    context C has handlers, multitenancy {
      aggregate Job { code: string  size: int  unique (code)  create(code: string, size: int) { code := code  size := size } }
      aggregate Paper { code: string  create(code: string) { code := code } }
      aggregate Note { text: string  create(text: string) { text := text } }
      criterion ByCode(c: string) of Job = this.code == c
      criterion ByPaper(c: string) of Paper = this.code == c
      command Look { c: string }
      commandHandler Look(cmd: Look): int {
        let a = Job.all(ByCode(cmd.c), page: { offset: 0, limit: 10 }) ignoring tenantOwned
        let b = Job.all(ByCode(cmd.c), page: { offset: 0, limit: 10 }) ignoring *
        let c = Job.find(ByCode(cmd.c)) ignoring tenantOwned
        let d = Job.findBy(code: cmd.c) ignoring tenantOwned
        let f = Job.all(ByCode(cmd.c), page: { offset: 0, limit: 10 })
        return a.count + b.count + f.count
      }
      command LookPaper { c: string }
      commandHandler LookPaper(cmd: LookPaper): int {
        let e = Paper.all(ByPaper(cmd.c), page: { offset: 0, limit: 10 }) ignoring tenantOwned
        return e.count
      }
      command Touch { c: string }
      commandHandler Touch(cmd: Touch): int extern;
    }
  }
  api A has routes(of: D) { route POST "/look" send C.Look  route POST "/paper" send C.LookPaper  route POST "/touch" send C.Touch }
  storage pg { type: postgres }
  resource o { for: Dir, kind: state, use: pg }
  resource s { for: C, kind: state, use: pg, shape: { Paper: document } }
  deployable d { platform: ${platform} contexts: [Dir, C] dataSources: [o, s] serves: A port: 4000 auth: required tenant: user.tenantId }
}`;

describe.each([
  "node",
  "node { persistence: mikroorm }",
])("finds across tenants on %s", (platform) => {
  it("are all marked for a hand-written handler", async () => {
    const files = await generateSystemFiles(source(platform));
    const file = (name: string) => files.get(`d/c/${name}.ts`)!;
    const wide = (aggregate: string): string[] => {
      const [, port] = file("repository-ports").split(
        `export interface ${aggregate}RepositoryPort {`,
      );
      return [...port!.split("\n}")[0]!.matchAll(/^ {2}(\w*Ignoring\w*)\(/gm)].map((m) => m[1]!);
    };
    const [, touch] = file("dispatch").split("export async function dispatchTouch");
    const marked = (aggregate: string): string[] => {
      const call = `widenedFirst(work, new ${aggregate}Repository(work), `;
      const at = touch!.indexOf(call);
      if (at < 0) return [];
      const list = touch!.slice(at + call.length);
      return JSON.parse(list.slice(0, list.indexOf("]") + 1));
    };
    expect(wide("Job")).toHaveLength(4);
    expect(wide("Paper")).toHaveLength(1);
    expect(marked("Job").sort()).toEqual(wide("Job").sort());
    expect(marked("Paper")).toEqual(wide("Paper"));
    // A repository without one is handed over as it is.
    expect(marked("Note")).toEqual([]);
  });
});
