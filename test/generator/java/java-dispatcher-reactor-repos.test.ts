// `<Ctx>EventListener` must declare + inject every repository the REACTOR bodies
// it renders actually call.
//
// It sized its injected repository set with `reposUsed(wf, ctx)`, which walks
// `wf.statements` — the PRIMARY-CREATE FACADE.  A reactor-only workflow has an
// empty facade, so a body that reads `Follows` and saves a `Note` compiled to:
//
//   var fs = followRepository.runFindAllByFollowersOf(e.author());   // undeclared
//   for (var f : fs) { var n = Note.create(...); noteRepository.save(n); }  // undeclared
//
//   CommunityEventListener.java:40: error: cannot find symbol
//     symbol: variable followRepository   location: class CommunityEventListener
//   CommunityEventListener.java:43: error: cannot find symbol
//     symbol: variable noteRepository     location: class CommunityEventListener
//
// — verified against a real `gradle testClasses bootJar` (gradle:9-jdk25), which
// now BUILDS SUCCESSFUL on the same model.
//
// The fix is `reactorReposUsed`: the same derivation, over the bodies this class
// ACTUALLY renders (every `on` reactor, every `create` starter, every named
// `handle`) plus their saves — and riding `walkWorkflowStmtsDeep`, so an
// `if-let` branch's binds and `savesInThen`/`savesInElse` count too (the
// hand-rolled recursion it replaces descended into `for-each` bodies only).
import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";
import { withPlurals } from "../../_helpers/plurals.js";

const FANOUT = `system S { subdomain D { context Community has handlers {
  aggregate Member is optimisticallyConcurrent { handle: string  derived display: string = handle }
  aggregate Post is optimisticallyConcurrent { author: Member id  title: string  derived display: string = title }
  aggregate Follow is optimisticallyConcurrent { follower: Member id  followee: Member id  derived display: string = "f" }
  aggregate Note is optimisticallyConcurrent { member: Member id  post: Post id  derived display: string = "n" }
  criterion FollowersOf(who: Member id) of Follow = followee == who
  event PostPublished { post: Post id, author: Member id }
  channel Feed { carries: PostPublished  retention: ephemeral }
  command CreateNote { member: Member id  post: Post id }
  commandHandler CreateNote(cmd: CreateNote): Note id {
    let o = Note.create(member: cmd.member, post: cmd.post)
    return o.id
  }

  workflow FanOut {
    postId: Post id
    // A starter is REQUIRED: a reactor-only workflow never has an instance to
    // route to, so every inbound event logs event_unrouted and returns
    // (refused by loom.reactor-without-starter, M-T5.34 / audit #2864 G2).
    // This command create names the correlation field, so it is addressable.
    create(postId: Post id) { }
    on(e: PostPublished) by e.post {
      let fs = Follow.all(FollowersOf(e.author), page: { offset: 0, limit: 100 })
      for f in fs {
        send CreateNote { member: f.follower, post: e.post }
      }
    }
  }
} } api A has routes(of: D) storage pg { type: postgres }
  resource st { for: Community, kind: state, use: pg }
  deployable api { platform: java contexts: [Community] serves: A dataSources: [st] port: 8080 } }`;

async function dispatcher(src: string): Promise<string> {
  const files = await generateSystemFiles(withPlurals(src));
  const hit = [...files.entries()].find(([k]) => k.endsWith("EventListener.java"));
  expect(hit, "dispatcher not emitted").toBeDefined();
  return hit![1];
}

describe("java dispatcher injects the repositories its reactor bodies use", () => {
  it("every repository field the body references is declared (the javac gate, structurally)", async () => {
    const d = await dispatcher(FANOUT);
    // Collect `<x>Repository.<method>(` receivers used anywhere in the class,
    // then require each to have a matching `private final … <x>Repository;`.
    const used = new Set(
      [...d.matchAll(/\b([a-z][A-Za-z0-9]*Repository)\.\w+\(/g)].map((m) => m[1] as string),
    );
    expect(used.size, "the fixture must actually call repositories").toBeGreaterThan(0);
    const undeclared = [...used].filter(
      (name) => !new RegExp(`private final \\w+ ${name};`).test(d),
    );
    expect(undeclared, `dispatcher references undeclared repository field(s)`).toEqual([]);
  });

  it("covers an event-triggered `create` STARTER body too, not just `on` reactors", async () => {
    // The dispatcher renders both body kinds, so both must feed the injection
    // set.  The fixture keeps a COMMAND create alongside the event starter on
    // purpose: `wf.statements` then resolves to the command body (`creates
    // .find(c => c.name === null && c.triggerKind === "command")`), leaving the
    // starter's body just as invisible to the facade as a reactor's.  With the
    // starter ALONE the facade falls back to `creates[0]` — which is the
    // starter — and the bug does not reproduce.
    //
    // That unnamed command create now lives in FANOUT itself (it is the starter
    // `loom.reactor-without-starter` requires), so the event starter added here
    // is NAMED — two unnamed creates would be
    // `loom.canonical-create-duplicate-workflow`.  The facade still resolves to
    // the unnamed command body, so the shape under test is unchanged.
    const d = await dispatcher(
      FANOUT.replace(
        "on(e: PostPublished) by e.post {",
        "create bootstrap(p: Post id) { let sp = Posts.get(p) }\n    create onPublish(e: PostPublished) by e.post {",
      ),
    );
    expect(d).toContain("private final FollowRepository followRepository;");
    const used = new Set(
      [...d.matchAll(/\b([a-z][A-Za-z0-9]*Repository)\.\w+\(/g)].map((m) => m[1] as string),
    );
    expect([...used].filter((name) => !new RegExp(`private final \\w+ ${name};`).test(d))).toEqual(
      [],
    );
  });
});
