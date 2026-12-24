// ---------------------------------------------------------------------------
// `loom.ui-aggregate-unserved` — a ui page reading an aggregate its frontend's
// `targets:` backend does not serve (eval-closure item #18 / G8-02).
//
// Two node backends: `api` serves Notes, `tasksApi` serves Tasks.  The ui
// scaffolds BOTH subdomains, but the frontend `web` targets only `api`.  Before
// the gate this parsed with 0 errors and then:
//   - no api handle   → `generate` failed with 12× `loom.method-call-
//     unresolved-receiver` on `web/src/pages/tasks/*.tsx` (Task.all resolves
//     model-wide at F2, but the walker binds only the target's aggregates);
//   - one handle bound → the scaffold routed `Notes.Task.all` through it,
//     `generate` exited 0 and `pages/tasks/list.tsx` imported `../../api/task`,
//     a module never written (TS2307).
// ---------------------------------------------------------------------------

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { parseString } from "../_helpers/parse.js";
import { designClauseFor } from "../fixtures/corpus/backends.js";

const CODE = "loom.ui-aggregate-unserved";

const selfHosted = (frontend?: string): frontend is string =>
  frontend === "feliz" || frontend === "flutter";

const system = (opts: {
  scaffold: string;
  uiMembers?: string;
  binding?: string;
  apiContexts?: string;
  apiServes?: string;
  apiDataSources?: string;
  /** A web framework (react by default), or `feliz` / `flutter`. */
  frontend?: string;
}) =>
  bindUiApis(`
system S {
  subdomain Notes {
    context NotesCtx has handlers {
      aggregate Note has crud { title: string }
    }
  }
  subdomain Tasks {
    context TasksCtx has handlers {
      aggregate Task has crud { name: string }
    }
  }
  api NotesApi has routes(of: Notes)
  api TasksApi has routes(of: Tasks)
  storage db { type: postgres }
  resource notesState { for: NotesCtx, kind: state, use: db }
  resource tasksState { for: TasksCtx, kind: state, use: db }
  deployable api {
    platform: node
    contexts: ${opts.apiContexts ?? "[NotesCtx]"}
    dataSources: ${opts.apiDataSources ?? "[notesState]"}
    serves: ${opts.apiServes ?? "NotesApi"}
    port: 3000
  }
  deployable tasksApi {
    platform: node
    contexts: [TasksCtx]
    dataSources: [tasksState]
    serves: TasksApi
    port: 3002
  }
  ui Web ${opts.scaffold} {
    ${selfHosted(opts.frontend) ? "" : `framework: ${opts.frontend ?? "react"}`}
    ${opts.uiMembers ?? ""}
  }
  deployable web {
    platform: ${selfHosted(opts.frontend) ? opts.frontend : "web"}${designClauseFor(opts.frontend ?? "react")}
    targets: api
    ui: Web${opts.binding ?? ""}
    port: 3001
  }
}
language Domain { term Note { plural: Notes } term Task { plural: Tasks } }
`);

async function diags(src: string) {
  const { model, errors } = await parseString(src);
  if (errors.length) throw new Error(`unexpected parse errors:\n${errors.join("\n")}`);
  return validateLoomModel(enrichLoomModel(lowerModel(model)));
}

const hits = async (src: string) => (await diags(src)).filter((d) => d.code === CODE);

describe(CODE, () => {
  it("fires for a scaffolded subdomain the targets: backend does not serve (no api handle)", async () => {
    const found = await hits(
      system({ scaffold: "has scaffold(subdomains: [Notes, Tasks], api: [NotesApi])" }),
    );
    // Once per unserved context — not once per page.
    expect(found).toHaveLength(1);
    const [d] = found;
    expect(d.severity).toBe("error");
    expect(d.source).toBe("web/Web");
    // Names the ui, the subdomain, the context, the targets: deployable, the
    // pages, and the fixes.
    expect(d.message).toContain("ui 'Web'");
    expect(d.message).toContain("subdomain 'Tasks'");
    expect(d.message).toContain("context 'TasksCtx'");
    expect(d.message).toContain("frontend deployable 'web'");
    expect(d.message).toContain("against 'api' (its 'targets:')");
    expect(d.message).toContain("page List (/tasks)");
    expect(d.message).toContain("scaffold(subdomains: …)");
    expect(d.message).not.toContain("NoteCtx'");
  });

  it("fires when the scaffold routes the unserved aggregate through a bound handle", async () => {
    const found = await hits(
      system({
        scaffold: "has scaffold(subdomains: [Notes, Tasks], api: [NotesApi])",
        uiMembers: "api Notes: NotesApi",
        binding: " { Notes: api }",
      }),
    );
    expect(found).toHaveLength(1);
    expect(found[0].message).toContain("reads Task from subdomain 'Tasks'");
  });

  it("fires for a hand-written page reading an unserved aggregate", async () => {
    const found = await hits(
      system({
        scaffold: "",
        uiMembers: `page Board { route: "/board"
          body: Stack { CreateForm { of: Task } } }`,
      }),
    );
    expect(found).toHaveLength(1);
    expect(found[0].message).toContain("page Board (/board)");
  });

  it("fires on every frontend, not just a react web bundle", async () => {
    for (const frontend of ["react", "vue", "svelte", "angular", "feliz", "flutter"]) {
      const found = await hits(
        system({ scaffold: "has scaffold(subdomains: [Notes, Tasks], api: [NotesApi])", frontend }),
      );
      expect(
        found.map((d) => d.source),
        frontend,
      ).toEqual(["web/Web"]);
    }
  });

  it("stays silent when the scaffold selects only served subdomains", async () => {
    expect(
      await hits(system({ scaffold: "has scaffold(subdomains: [Notes], api: [NotesApi])" })),
    ).toEqual([]);
  });

  it("stays silent when the targets: backend serves every scaffolded subdomain", async () => {
    expect(
      await hits(
        system({
          scaffold: "has scaffold(subdomains: [Notes, Tasks], api: [NotesApi])",
          apiContexts: "[NotesCtx, TasksCtx]",
          apiServes: "[NotesApi, TasksApi]",
          apiDataSources: "[notesState, tasksState]",
        }),
      ),
    ).toEqual([]);
  });

  it("does not match a local binding that shadows an aggregate name", async () => {
    // `Task` here is a lambda parameter, so it lowers to `refKind: "lambda"`.
    expect(
      await hits(
        system({
          scaffold: "",
          uiMembers: `page Board { route: "/board"
            body: QueryView {
              of: Note.all,
              loading: Skeleton { count: 1 },
              error: Alert { "err" },
              empty: Empty { "none" },
              data: Task => Text { Task.length }
            } }`,
        }),
      ),
    ).toEqual([]);
  });

  // Both contexts declare `Note` on their own backend, so the name is read
  // from whichever one the frontend targets, in either declaration order.
  it.each(["b1", "b2"])("accepts a name two backends declare, targeting %s", async (target) => {
    const source = `
system M {
  subdomain D2 { context C2 has handlers { aggregate Note has crud { body: string } } }
  subdomain D1 { context C1 has handlers { aggregate Note has crud { title: string } } }
  api X1 has routes(of: D1)
  api X2 has routes(of: D2)
  ui W { page P { route: "/" body: Stack { CreateForm { of: Note } } } }
  storage pg { type: postgres }
  resource s1 { for: C1, kind: state, use: pg }
  resource s2 { for: C2, kind: state, use: pg }
  deployable b1 { platform: node contexts: [C1] dataSources: [s1] serves: X1 port: 4000 }
  deployable b2 { platform: node contexts: [C2] dataSources: [s2] serves: X2 port: 4001 }
  deployable web { platform: web design: shadcn targets: ${target} ui: W port: 3000 }
}
language Domain { term Note { plural: Notes } }
`;
    expect(await hits(source)).toEqual([]);
  });
});

// A hosted context no served api covers mounts no route, so the client the
// frontend does have answers 404 on every call.
describe(`${CODE} — the target serves no covering api`, () => {
  const notes = "has scaffold(subdomains: [Notes], api: [NotesApi])";

  it("is an error for `serves: none`, naming the backend and the api to serve", async () => {
    const found = await hits(system({ scaffold: notes, apiServes: "none" }));
    expect(found.map((d) => [d.severity, d.source])).toEqual([["error", "web/Web"]]);
    expect(found[0]!.message).toContain("targets 'api'");
    expect(found[0]!.message).toContain("List 'NotesApi' in the 'serves:' of 'api'");
  });

  it("is an error when only another subdomain's api is served", async () => {
    const found = await hits(system({ scaffold: notes, apiServes: "TasksApi" }));
    expect(found.map((d) => d.message).join()).toContain("List 'NotesApi'");
  });

  it("is quiet for a ui that reads no aggregate", async () => {
    expect(await hits(system({ scaffold: "", apiServes: "none" }))).toEqual([]);
  });
});
